// だれでも書ける API の、アプリ全体の 1 日の上限。D1 の無料の枠を使い切らせない (docs/cost.md)
import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import worker from '../src/app/index.ts';
import {
  addPasskey,
  ALLOWED,
  Browser,
  captureMail,
  DENIED,
  dump,
  expectError,
  register,
  Server,
} from './support/client.ts';
import { meteredD1 } from './support/metered.ts';

const DAY = 24 * 60 * 60_000;
const CODES = '/api/identity/email-codes';
const CHALLENGES = [
  '/api/identity/device-status/challenges',
  '/api/identity/passkeys/login/challenges',
];

function setUp(limits: { codes?: number; challenges?: number }) {
  const { DB, written } = meteredD1(env.DB);
  const server = new Server({
    DB,
    ANONYMOUS_CODE_DAILY_LIMIT: String(limits.codes ?? 100),
    ANONYMOUS_CHALLENGE_DAILY_LIMIT: String(limits.challenges ?? 100),
  });
  return { sent: captureMail(), server, written };
}

/** 応答のすべて。許可の有無で変わってはいけない */
const shapeOf = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers],
  body: await response.text(),
});

describe('1 日の上限', () => {
  it('コードの申し込みは、達したら 1 行も書かず、許可の有無によらず同じ応答で断る', async () => {
    const { sent, server, written } = setUp({ codes: 2 });
    const known = new Browser(server);
    await known.requestCode(ALLOWED);
    await new Browser(server).requestCode(DENIED);
    const [rows, before, mails] = [written(), await dump(), sent.length];
    expect(rows).toBeGreaterThan(0);

    const refused = [];
    for (const email of [ALLOWED, DENIED, 'new@example.com']) {
      refused.push(await shapeOf(await new Browser(server).post(CODES, { email })));
      // 前の申し込みがあるブラウザの分も、消さない
      refused.push(await shapeOf(await known.copy().post(CODES, { email })));
    }
    expect(refused[0]).toMatchObject({ status: 429, body: '{"error":"daily_limit_reached"}' });
    for (const response of refused) expect(response).toEqual(refused[0]);
    expect([written(), await dump(), sent.length]).toEqual([rows, before, mails]);
  });

  it('使い捨ての値は、2 つの API を合わせて数え、達したら 1 行も書かない', async () => {
    const { server, written } = setUp({ challenges: 2 });
    for (const path of CHALLENGES) {
      expect((await new Browser(server).post(path)).status).toBe(200);
    }
    const [rows, before] = [written(), await dump()];
    for (const path of [...CHALLENGES, ...CHALLENGES]) {
      await expectError(await new Browser(server).post(path), 429, 'daily_limit_reached');
    }
    expect([written(), await dump()]).toEqual([rows, before]);
  });

  it('同時に送っても超えず、次の日 (UTC) にはまた受け付ける', async () => {
    const { server } = setUp({ codes: 3, challenges: 3 });
    const statuses = async (path: string, body: object, ok: number) => {
      const responses = await Promise.all(
        Array.from({ length: 8 }, () => new Browser(server).post(path, body)),
      );
      return responses.filter(({ status }) => status === ok).length;
    };
    for (let day = 0; day < 2; day++) {
      expect(await statuses(CODES, { email: DENIED }, 202)).toBe(3);
      expect(await statuses(CHALLENGES[0] ?? '', {}, 200)).toBe(3);
      server.time += DAY;
    }
  });

  it('片方が達しても、もう片方と、前に出したコードと、開いたセッションは使える', async () => {
    const { sent, server } = setUp({ codes: 2, challenges: 1 });
    const { browser, account } = await register(server, sent);
    const { authenticator } = await addPasskey(browser, account);
    const waiting = new Browser(server);
    const requestId = await waiting.requestCode(ALLOWED);
    await expectError(
      await new Browser(server).post(CODES, { email: ALLOWED }),
      429,
      'daily_limit_reached',
    );
    expect((await waiting.verify(requestId, sent.at(-1)?.code ?? '')).status).toBe(200);
    // セッションが要る使い捨ての値は、数に入れない
    await waiting.unlockChallenge();
    await browser.passkeyChallenge();
    const login = await new Browser(server).logInWithPasskey(
      authenticator,
      account.request.accountId,
    );
    expect(login.status).toBe(200);
    expect((await browser.get('/api/identity/security')).status).toBe(200);
  });

  it('形のおかしい申し込みは、数に入れない', async () => {
    const { server, written } = setUp({ codes: 1 });
    for (const body of [{}, { email: 'user' }]) {
      await expectError(await new Browser(server).post(CODES, body), 400, 'invalid_request');
    }
    expect(written()).toBe(0);
  });
});

// tools/deploy/config.test.ts は、この数に上限を掛けて、無料の枠の 1 割に収まることを確かめる。
// 増えたら、両方の数と docs/cost.md を直す
describe('1 回で書く行の数。1 日 1 回の片付けも含める', () => {
  /** R2 の見回りが、1 日に必ず書く行 (回数と位置)。要求の数では増えない */
  const AUDIT = 2;
  const cleanUp = (server: Server) =>
    worker.scheduled(
      createScheduledController({ scheduledTime: server.time + 40 * DAY, cron: '' }),
      server.env,
    );

  it('コードの申し込みと、5 回の間違いで 19 行まで。日をまたぐと 1 行増える', async () => {
    const { server, written } = setUp({});
    // 区切りごとの行がもうある、2 回目以降で数える
    await new Browser(server).requestCode('first@example.com');
    const start = written();
    const browser = new Browser(server);
    const requestId = await browser.requestCode(DENIED);
    for (let attempt = 0; attempt < 7; attempt++) await browser.verify(requestId, '000000');
    const asked = written() - start;
    await cleanUp(server);
    // 片付けでは 2 回分の行 (3 行ずつ) と、区切りごとの 3 行が消える
    expect([asked, written() - start - asked]).toEqual([16, 9 + AUDIT]);
  });

  it.each(CHALLENGES)('%s は 3 行まで', async (path) => {
    const { server, written } = setUp({});
    await new Browser(server).post(path);
    expect(written()).toBe(2);
    await cleanUp(server);
    expect(written()).toBe(4 + AUDIT);
  });
});
