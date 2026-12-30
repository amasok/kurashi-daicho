// 端末で使うドル円 (docs/assets.md の「種類の分け直しとドル建て」)。サーバーは偽物
import type { CalendarDate } from '@torisetsu/domain/library';
import { latestRate, rateOn, type UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import { followRates } from '../src/app/follow-rates.ts';
import type { Identity } from '../src/contexts/identity/index.ts';
import { createRates } from '../src/contexts/rates/index.ts';
import { usdHistory } from '../src/contexts/rates/infrastructure/history.ts';
import { loadRates } from '../src/contexts/rates/infrastructure/rates-api.ts';
import { ratesMemory } from '../src/contexts/rates/infrastructure/rates-memory.ts';

const HOUR = 3_600_000;
const day = (text: string) => text as CalendarDate;
const rate = (on: string, sen: number): UsdRate => ({ on: day(on), sen });

/** 控えは、本物の部品で、偽の localStorage に置く */
function device() {
  const values = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  } as Storage;
  const made = {
    values,
    now: 1_800_000_000_000,
    calls: 0,
    reads: 0,
    historyFails: false,
    answer: (): unknown => ({ usd: [['2026-12-30', 16_000]] }),
  };
  const open = () =>
    createRates({
      load: loadRates({
        get: (path) => {
          expect(path).toBe('/api/rates');
          made.calls += 1;
          return Promise.resolve().then(() => made.answer());
        },
      }),
      history: () => {
        made.reads += 1;
        return made.historyFails
          ? Promise.reject(new Error('offline'))
          : Promise.resolve([rate('2026-12-28', 1), rate('2026-12-29', 2)]);
      },
      memory: ratesMemory({ localStorage }),
      now: () => made.now,
    });
  return { made, open };
}

describe('受け取る', () => {
  it('同時に呼んでも 1 回で、半日は受け取り直さない。開き直しても同じ', async () => {
    const { made, open } = device();
    const rates = open();
    let told = 0;
    rates.subscribe(() => (told += 1));
    await Promise.all([rates.refresh(), rates.refresh()]);
    made.now += 12 * HOUR - 1;
    await rates.refresh();
    await open().refresh();
    expect([made.calls, told]).toEqual([1, 1]);
    made.now += 1;
    await rates.refresh();
    expect([made.calls, told]).toEqual([2, 2]);
    // 過去の分は、使うまで読まない
    expect(made.reads).toBe(0);
  });

  it.each([
    ['つながらない', () => Promise.reject(new Error('unreachable'))],
    ['形が違う', () => ({ usd: [['2026-12-31', '16000']] })],
    ['範囲の外', () => ({ usd: [['2026-12-31', 1]] })],
    ['ない日付', () => ({ usd: [['2026-02-30', 16_000]] })],
  ])('%s なら、前の控えのまま、次に呼ばれたときに受け取り直す', async (_, answer) => {
    const { made, open } = device();
    const rates = open();
    await rates.refresh();
    made.now += 24 * HOUR;
    const good = made.answer;
    made.answer = answer;
    await rates.refresh();
    expect((await rates.all()).at(-1)).toEqual(rate('2026-12-30', 16_000));
    made.answer = good;
    await rates.refresh();
    expect(made.calls).toBe(3);
  });

  it('控えが壊れていれば、ないものとして扱う', async () => {
    const { made, open } = device();
    for (const broken of ['{', '1', '{"checkedAt":1}', '{"usd":[["2026-12-30",16000]]}']) {
      made.values.set('torisetsu-rates', broken);
      expect(await open().all()).toHaveLength(2);
    }
  });
});

describe('使う', () => {
  it('端末に控えられなくても、受け取った分は開いている間使え、何度も受け取り直さない', async () => {
    let calls = 0;
    const rates = createRates({
      load: () => ((calls += 1), Promise.resolve([rate('2026-12-30', 16_000)])),
      history: () => Promise.resolve([]),
      memory: { load: () => null, save: () => undefined },
      now: () => 1,
    });
    await rates.refresh();
    await rates.refresh();
    expect([calls, await rates.all()]).toEqual([1, [rate('2026-12-30', 16_000)]]);
  });

  it('過去の分に、受け取った分を足す。過去の分は 1 度だけ読む', async () => {
    const { made, open } = device();
    const rates = open();
    expect(await rates.all()).toEqual([rate('2026-12-28', 1), rate('2026-12-29', 2)]);
    await rates.refresh();
    expect((await rates.all()).map(({ on }) => on)).toEqual([
      ...['2026-12-28', '2026-12-29', '2026-12-30'],
    ]);
    expect(made.reads).toBe(1);
  });

  it('過去の分を読めなければ例外にし、次は読み直す', async () => {
    const { made, open } = device();
    const rates = open();
    made.historyFails = true;
    await expect(rates.all()).rejects.toThrow();
    made.historyFails = false;
    expect(await rates.all()).toHaveLength(2);
  });

  it('画面に付けた分から、買った日のレートが分かる', async () => {
    const past = await usdHistory();
    expect(rateOn(past, day('2024-01-01'))?.on).toBe('2023-12-29');
    expect(rateOn(past, day('1998-12-31'))).toBeUndefined();
    expect(latestRate(past, day('2011-10-31'))?.sen).toBeLessThan(8_000);
  });
});

it('開いていてつながっている間だけ受け取り、確かめ直すたびに呼ぶ', () => {
  let state: object = { view: { screen: 'entry' }, checks: 0 };
  let follow: () => void = () => undefined;
  let [calls, reads, cached] = [0, 0, true];
  followRates(
    {
      state: () => state,
      subscribe: (listener: () => void) => {
        follow = listener;
        return () => undefined;
      },
    } as unknown as Identity,
    {
      refresh: () => ((calls += 1), Promise.resolve()),
      all: () => ((reads += 1), Promise.reject(new Error('offline'))),
    },
    () => cached,
  );
  const move = (screen: string, connection: string, checks: number) => {
    state = { view: { screen, connection }, checks };
    follow();
    return calls;
  };
  expect(move('open', 'offline', 1)).toBe(0);
  expect(move('open', 'online', 1)).toBe(1);
  expect(move('open', 'online', 1)).toBe(1);
  expect(move('open', 'online', 2)).toBe(2);
  expect(move('unlock', 'online', 2)).toBe(2);
  expect(move('open', 'online', 2)).toBe(3);
  // 控えから返せない間は、ドル建てがあるかに関係なく、過去の分も読む
  expect(reads).toBe(0);
  cached = false;
  move('open', 'online', 3);
  expect(reads).toBe(1);
});
