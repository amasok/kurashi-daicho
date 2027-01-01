// メールの送り方 (Resend と Cloudflare Email Sending) を選ぶ。どちらでも、届く中身と応答は同じ
import { parseEmailAddress } from '@torisetsu/domain/identity';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readMailProvider } from '../src/app/settings.ts';
import { cloudflareMailer, resendMailer } from '../src/contexts/identity/infrastructure/mailer.ts';
import {
  addPasskey,
  ALLOWED,
  Browser,
  captureMail,
  count,
  register,
  Server,
} from './support/client.ts';
import { runDaily } from './support/reset.ts';

const SENDER = 'torisetsu@example.com';
const APP_URL = 'https://torisetsu.example/';
const DEPLOYED = { APP_ENV: 'production', EMAIL_SENDER: SENDER };
const to = parseEmailAddress(ALLOWED) ?? expect.fail('アドレスが読めない');

interface Message {
  from: string;
  to: string[];
  subject: string;
  text: string;
}

/** Cloudflare の binding の代わり。送ったことにしたメールを取っておく */
function fakeBinding(respond: () => Promise<unknown> = () => Promise.resolve({ messageId: 'm' })) {
  const sent: Message[] = [];
  const send = vi.fn((message: Message) => {
    sent.push(message);
    return respond();
  });
  return { sent, send, binding: { send } as unknown as SendEmail };
}

let logged: () => unknown[][];
beforeEach(() => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );
  logged = () => spies.flatMap((spy) => spy.mock.calls);
});

describe('送り方を選ぶ', () => {
  const read = (EMAIL_PROVIDER?: string) =>
    readMailProvider({ ...env, EMAIL_PROVIDER } as unknown as Env);

  it('なければ Resend', () => {
    expect(read()).toBe('resend');
    expect(read('resend')).toBe('resend');
    expect(read('cloudflare')).toBe('cloudflare');
  });

  it.each(['', 'Resend', 'cloudflare ', 'sendgrid'])(
    '知らない値 %j では、どちらでも送らず、値を出さずに失敗する',
    async (EMAIL_PROVIDER) => {
      expect(() => read(EMAIL_PROVIDER)).toThrow(/^invalid setting: EMAIL_PROVIDER$/);

      const resend = captureMail();
      const { send, binding } = fakeBinding();
      const settings = { ...DEPLOYED, EMAIL_PROVIDER, EMAIL: binding, RESEND_API_KEY: 'test-key' };
      const browser = new Browser(new Server(settings));
      const response = await browser.post('/api/identity/email-codes', { email: ALLOWED });
      expect(response.status).toBe(500);
      expect([resend.length, send.mock.calls.length]).toEqual([0, 0]);
      expect(logged()).toEqual([['unhandled_error']]);
    },
  );

  it.each([undefined, 'resend'])('%j なら、binding があっても Resend だけで送る', async (value) => {
    const resend = captureMail();
    const { send, binding } = fakeBinding();
    const settings = { ...DEPLOYED, EMAIL_PROVIDER: value, EMAIL: binding, RESEND_API_KEY: 'k' };
    await new Browser(new Server(settings)).requestCode(ALLOWED);
    expect(resend.map(({ url }) => url)).toEqual(['https://api.resend.com/emails']);
    expect(send).not.toHaveBeenCalled();
  });

  it('cloudflare なら、Resend の鍵があっても binding だけで送り、コードで入れる', async () => {
    const resend = captureMail();
    const { sent, binding } = fakeBinding();
    const settings = { ...DEPLOYED, EMAIL_PROVIDER: 'cloudflare', EMAIL: binding };
    const browser = new Browser(new Server({ ...settings, RESEND_API_KEY: 'k' }));
    const requestId = await browser.requestCode(ALLOWED);
    expect(resend).toEqual([]);
    expect(sent).toMatchObject([{ from: SENDER, to: [ALLOWED] }]);
    const code = /[0-9]{6}/.exec(sent[0]?.text ?? '')?.[0] ?? '';
    expect((await browser.verify(requestId, code)).status).toBe(200);
  });

  it('手元では、cloudflare を選んでも、自分の端末の受け皿に送る', async () => {
    const local = captureMail();
    const { send, binding } = fakeBinding();
    const server = new Server({ EMAIL_PROVIDER: 'cloudflare', EMAIL: binding });
    await new Browser(server).requestCode(ALLOWED);
    expect(local.map(({ url }) => url)).toEqual(['http://127.0.0.1:8791/emails']);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('届く中身', () => {
  const notice = {
    id: 'notice-1',
    accountId: 'account-1',
    createdAt: Date.UTC(2026, 11, 26, 3, 0, 0),
    expiresAt: Date.UTC(2027, 0, 2, 3, 0, 0),
  };

  it('差出人・宛先・件名・本文は、どちらの送り方でも同じ', async () => {
    const resend = captureMail();
    const { sent, binding } = fakeBinding();
    const shared = { sender: SENDER, appUrl: APP_URL };
    for (const mailer of [
      resendMailer({ ...shared, apiKey: 'test-key' }),
      cloudflareMailer({ ...shared, binding }),
    ]) {
      await mailer.sendCode(to, '123456', 'login');
      await mailer.sendCode(to, '123456', 'email-change');
      for (const kind of ['passkey-added', 'withdrawn', 'waitlist-approved'] as const)
        await mailer.sendNotice(to, { ...notice, kind });
    }
    expect(sent).toHaveLength(5);
    expect(sent).toEqual(resend.map(({ body }) => body));
    expect(sent[0]).toMatchObject({
      from: SENDER,
      to: [ALLOWED],
      subject: 'くらし台帳の確認コード',
    });
    expect(sent[0]?.text).toContain('確認コード: 123456');
    expect(sent[4]?.text).toContain(APP_URL);
  });
});

describe('Cloudflare で送れないとき', () => {
  /** Cloudflare のエラーは、文に宛先が入りうる */
  const refusal = (code: string) => Object.assign(new Error(`${code}: ${ALLOWED}`), { code });

  it.each([
    ['binding がない', {}],
    ['差出人がない', { EMAIL: fakeBinding().binding, EMAIL_SENDER: undefined }],
  ])('%sなら、Resend にも送らずに失敗する', async (_name, overrides) => {
    const resend = captureMail();
    const settings = { ...DEPLOYED, EMAIL_PROVIDER: 'cloudflare', RESEND_API_KEY: 'k' };
    await new Browser(new Server({ ...settings, ...overrides })).requestCode(ALLOWED);
    expect(resend).toEqual([]);
    expect(logged()).toEqual([['mail_failed']]);
  });

  it.each([
    ['宛先が確認されていない', () => Promise.reject(refusal('E_RECIPIENT_PLAN_RESTRICTED'))],
    ['1 日の上限', () => Promise.reject(refusal('E_DAILY_LIMIT_EXCEEDED'))],
    [
      '引数の形が違う',
      () => {
        throw new TypeError(`bad recipient ${ALLOWED}`);
      },
    ],
  ])('%s: 応答は同じで、決まった文だけをログに出し、送り直さない', async (_name, respond) => {
    const { send, binding } = fakeBinding(respond);
    const settings = { ...DEPLOYED, EMAIL_PROVIDER: 'cloudflare', EMAIL: binding };
    const browser = new Browser(new Server(settings));
    const response = await browser.post('/api/identity/email-codes', { email: ALLOWED });
    expect(response.status).toBe(202);
    expect(Object.keys(await response.json<object>())).toEqual(['requestId']);
    expect(logged()).toEqual([['mail_failed']]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('投げるエラーに、宛先も元のエラーも入れない', async () => {
    const { binding } = fakeBinding(() => Promise.reject(refusal('E_RECIPIENT_PLAN_RESTRICTED')));
    const mailer = cloudflareMailer({ binding, sender: SENDER, appUrl: APP_URL });
    const error = await mailer.sendCode(to, '123456', 'login').catch((reason: unknown) => reason);
    expect(error).toEqual(new Error('mailer refused'));
    expect(error).not.toHaveProperty('cause');
  });

  it('送れなかった知らせは残り、次の日に送り直す', async () => {
    let works = true;
    const { sent, binding } = fakeBinding(() =>
      works ? Promise.resolve({ messageId: 'm' }) : Promise.reject(refusal('E_DELIVERY_FAILED')),
    );
    const local = captureMail();
    const server = new Server();
    const { browser, account } = await register(server, local);
    Object.assign(server.env, { ...DEPLOYED, EMAIL_PROVIDER: 'cloudflare', EMAIL: binding });

    works = false;
    await addPasskey(browser, account);
    expect([sent.length, await count('notices')]).toEqual([1, 1]);

    works = true;
    server.time += 24 * 60 * 60_000;
    await runDaily(server);
    expect([sent.length, await count('notices')]).toEqual([2, 0]);
    expect(sent[1]).toEqual(sent[0]);
  });
});
