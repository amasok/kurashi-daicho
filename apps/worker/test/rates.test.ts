// ドル円を 1 日 1 回取り、まとめて返す (docs/assets.md の「種類の分け直しとドル建て」)。値は架空のもの
import { env } from 'cloudflare:workers';
import { ratesResponseSchema } from '@torisetsu/contract/rates';
import type { CalendarDate } from '@torisetsu/domain/library';
import { describe, expect, it, vi } from 'vitest';
import { runDailyCleanUp } from '../src/app/daily.ts';
import { readDailyRate, takeDailyRate } from '../src/contexts/rates/application/daily-rate.ts';
import { ecbRates } from '../src/contexts/rates/infrastructure/ecb.ts';
import { rateStore } from '../src/contexts/rates/infrastructure/rate-store.ts';
import { Browser, captureMail, count, expectError, register, Server } from './support/client.ts';
import { meteredD1 } from './support/metered.ts';

const URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const NOW = Date.parse('2026-12-30T18:23:00Z');
const SEED = { on: '2026-12-29', sen: 16_279 };

const cube = (currency: string, rate: string) =>
  `\t\t\t<Cube currency='${currency}' rate='${rate}'/>\n`;
const xml = (day = '2026-12-30', rates = cube('USD', '1.0500') + cube('JPY', '168.00')) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
\t<gesmes:subject>Reference rates</gesmes:subject>
\t<Cube>
\t\t<Cube time='${day}'>
${rates}${cube('CZK', '24.544')}\t\t</Cube>
\t</Cube>
</gesmes:Envelope>`;

/** 外の返事を決める */
const answer = (respond: (init?: RequestInit) => Response | Promise<Response>) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => respond(init));
const take = (now = NOW) => takeDailyRate(ecbRates(), rateStore(env.DB), now);
const stored = () => rateStore(env.DB).list();

describe('返事を読む', () => {
  it('その日の、1 ドルの円を計算する', () => {
    expect(readDailyRate(xml())).toEqual({ on: '2026-12-30', sen: 16_000 });
    expect(readDailyRate(xml().replaceAll("'", '"'))).toEqual({ on: '2026-12-30', sen: 16_000 });
  });

  it.each([
    ['空', ''],
    ['ほかのページ', '<!doctype html><title>Not found</title>'],
    ['ない日付', xml('2026-02-30')],
    ['ドルがない', xml(undefined, cube('JPY', '168'))],
    ['円がない', xml(undefined, cube('USD', '1.05'))],
    ['ドルが 2 つ', xml(undefined, cube('USD', '1.05') + cube('USD', '1.2') + cube('JPY', '168'))],
    ['日が 2 つ', `${xml()}${xml('2026-12-29')}`],
    ['負の数', xml(undefined, cube('USD', '-1.05') + cube('JPY', '168'))],
    ['指数', xml(undefined, cube('USD', '1e0') + cube('JPY', '168'))],
    ['0', xml(undefined, cube('USD', '0') + cube('JPY', '168'))],
    ['桁が違う', xml(undefined, cube('USD', '1.05') + cube('JPY', '1.68'))],
    ['参照', xml(undefined, cube('USD', '&usd;') + cube('JPY', '168'))],
    ['日の外にある', xml(undefined, '') + cube('USD', '1.05') + cube('JPY', '168')],
  ])('%s なら使わない', (_, text) => {
    expect(readDailyRate(text)).toBeUndefined();
  });
});

describe('取りに行く', () => {
  it('決まった URL だけを、転送を追わずに読み、1 行だけ書く', async () => {
    const fetched = answer(() => new Response(xml()));
    const { DB, written } = meteredD1(env.DB);
    expect(await takeDailyRate(ecbRates(), rateStore(DB), NOW)).toBe('taken');
    expect(written()).toBe(1);
    expect(fetched.mock.calls).toEqual([[URL, expect.objectContaining({ redirect: 'manual' })]]);
    expect(await stored()).toEqual([SEED, { on: '2026-12-30', sen: 16_000 }]);
    // 休みの日や、同じ日にもう一度呼ばれたとき
    expect(await takeDailyRate(ecbRates(), rateStore(DB), NOW + 1)).toBe('unchanged');
    expect(written()).toBe(1);
  });

  it.each([
    ['前の日のもの', () => new Response(xml('2026-12-28'))],
    ['先の日付', () => new Response(xml('2026-12-31'))],
    ['離れすぎた値', () => new Response(xml(undefined, cube('USD', '1.05') + cube('JPY', '210')))],
    [
      '転送',
      () => new Response(xml(), { status: 302, headers: { Location: 'https://example.com' } }),
    ],
    ['失敗', () => new Response(xml(), { status: 503 })],
    ['中身がない', () => new Response(null)],
    ['大きすぎる', () => new Response(xml() + ' '.repeat(16 * 1024))],
    ['文字にならない', () => new Response(new Uint8Array([0xff, 0xfe, 0xff]))],
    ['つながらない', () => Promise.reject(new TypeError('network'))],
  ])('%s なら、何も書かずに断る', async (_, respond) => {
    answer(respond);
    expect(await take()).toBe('refused');
    expect(await stored()).toEqual([SEED]);
  });

  it('終わらない返事は、上限まで読んだら切る', async () => {
    let [sent, canceled] = [0, false];
    answer(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              sent += 1;
              controller.enqueue(new Uint8Array(4096).fill(0x20));
            },
            cancel() {
              canceled = true;
            },
          }),
        ),
    );
    expect(await take()).toBe('refused');
    expect(canceled).toBe(true);
    expect(sent).toBeLessThan(10);
  });

  it('だめだった日の次の日に、また採る', async () => {
    answer(() => new Response('', { status: 500 }));
    expect(await take()).toBe('refused');
    answer(() => new Response(xml('2026-12-31')));
    expect(await take(NOW + 86_400_000)).toBe('taken');
    expect((await stored()).map(({ on }) => on)).toEqual(['2026-12-29', '2026-12-31']);
  });
});

describe('1 日 1 回の片付け', () => {
  const expired = "INSERT INTO challenges VALUES ('expired', 'device-status', NULL, 1000)";

  it('取れなくても、ほかの片付けは済み、中身のない 1 行だけをログに出す', async () => {
    await env.DB.prepare(expired).run();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer(() => new Response('secret', { status: 500 }));
    await runDailyCleanUp(env, NOW);
    expect(await count('challenges')).toBe(0);
    expect(logged.mock.calls).toEqual([['rate_refused']]);
  });

  it('D1 を戻す間 (LIBRARY_ENABLED が切) は、取りに行かず、書かない', async () => {
    const fetched = answer(() => new Response(xml()));
    await runDailyCleanUp({ ...env, LIBRARY_ENABLED: 'false' }, NOW);
    expect(fetched).not.toHaveBeenCalled();
    expect(await stored()).toEqual([SEED]);
    await runDailyCleanUp(env, NOW);
    expect(await stored()).toHaveLength(2);
  });
});

describe('GET /api/rates', () => {
  it('ログインした人に、いつも全部を返す。日付を渡しても、変わらない', async () => {
    const { browser } = await register(new Server(), captureMail());
    await rateStore(env.DB).add({ on: '2026-12-30' as CalendarDate, sen: 16_000 });
    for (const path of ['/api/rates', '/api/rates?on=2026-12-30']) {
      const response = await browser.get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toContain('no-store');
      expect(ratesResponseSchema.parse(await response.json())).toEqual({
        usd: [
          ['2026-12-29', 16_279],
          ['2026-12-30', 16_000],
        ],
      });
    }
  });

  it('ログインしていなければ断り、機能が切なら、ないのと同じにする', async () => {
    await expectError(await new Browser(new Server()).get('/api/rates'), 401, 'unauthenticated');
    const off = new Browser(new Server({ LIBRARY_ENABLED: 'false' }));
    await expectError(await off.get('/api/rates'), 404, 'not_found');
  });
});
