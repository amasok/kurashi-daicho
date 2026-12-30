// ドル円の取り込みと返し方を、壊しにいく (docs/assets.md の「種類の分け直しとドル建て」)。値は架空のもの
import { env } from 'cloudflare:workers';
import type { CalendarDate } from '@torisetsu/domain/library';
import { describe, expect, it, vi } from 'vitest';
import { runDailyCleanUp } from '../src/app/daily.ts';
import { readDailyRate, takeDailyRate } from '../src/contexts/rates/application/daily-rate.ts';
import { ecbRates } from '../src/contexts/rates/infrastructure/ecb.ts';
import { rateStore } from '../src/contexts/rates/infrastructure/rate-store.ts';
import { Browser, captureMail, count, register, Server } from './support/client.ts';
import { meteredD1 } from './support/metered.ts';

const NOW = Date.parse('2026-12-30T18:23:00Z');
const SEED = { on: '2026-12-29', sen: 16_279 };
const DAY = 86_400_000;

/** 1 ユーロ 1 ドルにして、円の値がそのまま 1 ドルの円になる形 */
const xml = (day: string, jpy: string, usd = '1') =>
  `<?xml version="1.0"?><Cube><Cube time='${day}'>` +
  `<Cube currency='USD' rate='${usd}'/><Cube currency='JPY' rate='${jpy}'/></Cube></Cube>`;
const answer = (body: string, init?: ResponseInit) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response(body, init)));
const take = (now = NOW) => takeDailyRate(ecbRates(), rateStore(env.DB), now);
const stored = () => rateStore(env.DB).list();

describe('似た別物と、極端な返事', () => {
  const whole = xml('2026-12-30', '160');

  it('どこで途切れても使わない', () => {
    const end = whole.indexOf('</Cube>') + '</Cube>'.length;
    for (let cut = 0; cut < end; cut += 1) {
      expect([cut, readDailyRate(whole.slice(0, cut))]).toEqual([cut, undefined]);
    }
  });

  it.each([
    ['何日分も入る形', `${xml('2026-12-30', '160')}${xml('2026-12-30', '161')}`],
    ['整数が 5 桁', xml('2026-12-30', '10000')],
    ['小数が 7 桁', xml('2026-12-30', '160.0000001')],
    ['ドルが極端に小さい', xml('2026-12-30', '160', '0.000001')],
    ['円が 0', xml('2026-12-30', '0')],
    ['Infinity', xml('2026-12-30', 'Infinity')],
    ['全角の数字', xml('2026-12-30', '１６０')],
    ['うるう年でない 2 月 29 日', xml('2027-02-29', '160')],
    ['引用符が合わない', whole.replace("time='2026-12-30'", `time='2026-12-30"`)],
  ])('%s は使わない', (_, text) => {
    expect(readDailyRate(text)).toBeUndefined();
  });

  it('うるう日は使う', () => {
    expect(readDailyRate(xml('2028-02-29', '160'))).toEqual({ on: '2028-02-29', sen: 16_000 });
  });

  it.each([
    ['閉じない日の開きが並ぶ', "<Cube time='2026-12-30'>"],
    ['閉じない通貨の開きが並ぶ', "<Cube currency='USD' rate='1"],
    ['引用符だけが並ぶ', '<Cube time="'],
  ])('%s 16 KiB でも、時間がかかりすぎない', (_, piece) => {
    const text = piece.repeat(Math.ceil((16 * 1024) / piece.length)).slice(0, 16 * 1024);
    const from = Date.now();
    for (let n = 0; n < 5; n += 1) expect(readDailyRate(text)).toBeUndefined();
    expect(Date.now() - from).toBeLessThan(2000);
  });

  it('ちょうど 16 KiB は読み、1 バイト超えれば読まない', async () => {
    const body = xml('2026-12-30', '160');
    answer(body + ' '.repeat(16 * 1024 - body.length + 1));
    expect(await take()).toBe('refused');
    answer(body + ' '.repeat(16 * 1024 - body.length));
    expect(await take()).toBe('taken');
  });

  it.each([201, 204, 206, 301, 307, 308, 404, 429, 500])('%i は、何も書かない', async (status) => {
    answer(status === 204 ? '' : xml('2026-12-30', '160'), {
      status: status === 204 ? 200 : status,
    });
    expect(await take()).toBe('refused');
    expect(await stored()).toEqual([SEED]);
  });

  it('途中で切れた接続は、何も書かない', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      let sent = false;
      const response = new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent) controller.error(new TypeError('reset'));
            else controller.enqueue(new TextEncoder().encode(xml('2026-12-30', '160')));
            sent = true;
          },
        }),
      );
      return Promise.resolve(response);
    });
    expect(await take()).toBe('refused');
    expect(await stored()).toEqual([SEED]);
  });

  it('渡す設定は、本物の実行環境が受け付けるもので、時間切れの合図が付く', async () => {
    const fetched = answer('');
    await take();
    const [url, init] = fetched.mock.calls[0] ?? [];
    const request = new Request(url as string, init);
    expect([request.method, request.redirect]).toEqual(['GET', 'manual']);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('飛んだ値の境目', () => {
  // 前の値は 162.79 円。次の日は 10 % まで、間が空けば 1 日につき 1 % 足す
  it.each([
    ['次の日の上の端', '2026-12-30', '179.06', 'taken'],
    ['次の日の上の端の外', '2026-12-30', '179.07', 'refused'],
    ['次の日の下の端', '2026-12-30', '146.52', 'taken'],
    ['次の日の下の端の外', '2026-12-30', '146.51', 'refused'],
    ['3 日後は 12 % まで', '2027-01-01', '182.32', 'taken'],
    ['3 日後の 12 % の外', '2027-01-01', '182.33', 'refused'],
  ])('%s', async (_, day, jpy, expected) => {
    answer(xml(day, jpy));
    expect(await take(NOW + 3 * DAY)).toBe(expected);
  });
});

describe('同時に動く', () => {
  it('2 回が重なっても、1 日 1 行で、書く行は 1 行', async () => {
    answer(xml('2026-12-30', '160'));
    const { DB, written } = meteredD1(env.DB);
    const found = await Promise.all(
      [0, 1].map(() => takeDailyRate(ecbRates(), rateStore(DB), NOW)),
    );
    expect(found).toContain('taken');
    expect(written()).toBe(1);
    expect(await stored()).toEqual([SEED, { on: '2026-12-30', sen: 16_000 }]);
  });

  it('同じ日の違う値が後から来ても、前のまま', async () => {
    await rateStore(env.DB).add({ on: '2026-12-30' as CalendarDate, sen: 16_000 });
    await rateStore(env.DB).add({ on: '2026-12-30' as CalendarDate, sen: 17_000 });
    expect((await stored()).at(-1)).toEqual({ on: '2026-12-30', sen: 16_000 });
  });
});

describe('片付けを止めない', () => {
  it('レートの表が使えなくても、片付けは例外にせず、ほかは済む', async () => {
    await env.DB.prepare(
      "INSERT INTO challenges VALUES ('expired', 'device-status', NULL, 1000)",
    ).run();
    const DB = new Proxy(env.DB, {
      get(target, name) {
        if (name !== 'prepare') {
          const found = Reflect.get(target, name, target) as unknown;
          return typeof found === 'function' ? (found.bind(target) as unknown) : found;
        }
        return (query: string) => {
          if (query.includes('usd_rates')) throw new Error('secret');
          return target.prepare(query);
        };
      },
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer(xml('2026-12-30', '160'));
    await runDailyCleanUp({ ...env, DB }, NOW);
    expect(await count('challenges')).toBe(0);
    expect(JSON.stringify(logged.mock.calls)).not.toContain('secret');
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/rates の権限', () => {
  it('読むだけで、書く方法はなく、ほかの origin にも開かない', async () => {
    const { browser } = await register(new Server(), captureMail());
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const response = await browser.server.fetch('/api/rates', { method });
      expect(response.ok).toBe(false);
    }
    const response = await browser.get('/api/rates');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(await stored()).toEqual([SEED]);
  });

  it('Cookie がなく、Bearer だけでは読めない', async () => {
    const server = new Server();
    const response = await server.fetch('/api/rates', {
      headers: { Authorization: 'Bearer anything' },
    });
    expect(response.status).toBe(401);
    expect((await new Browser(server).get('/api/rates/')).ok).toBe(false);
  });
});
