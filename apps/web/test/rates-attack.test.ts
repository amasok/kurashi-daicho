// 端末のドル円の控えを、壊しにいく。サーバーと localStorage は偽物で、値は架空のもの
import type { CalendarDate } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import { createRates } from '../src/contexts/rates/index.ts';
import { ratesMemory } from '../src/contexts/rates/infrastructure/rates-memory.ts';

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;
const rate = (on: string, sen: number): UsdRate => ({ on: on as CalendarDate, sen });
const PAST = [rate('2026-12-28', 16_000), rate('2026-12-29', 16_100)];

function device(storage: Pick<Storage, 'getItem' | 'setItem'> | 'blocked') {
  const made = { now: NOW, calls: 0, server: [rate('2026-12-30', 16_200)] as readonly UsdRate[] };
  const browser =
    storage === 'blocked'
      ? {
          get localStorage(): Storage {
            throw new Error('SecurityError');
          },
        }
      : { localStorage: storage as Storage };
  const rates = createRates({
    load: () => {
      made.calls += 1;
      return Promise.resolve(made.server);
    },
    history: () => Promise.resolve(PAST),
    memory: ratesMemory(browser),
    now: () => made.now,
  });
  return { made, rates };
}

function stored(first?: string) {
  const values = new Map<string, string>(first === undefined ? [] : [['torisetsu-rates', first]]);
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe('localStorage が使えない', () => {
  it('触るだけで例外でも、refresh と all は例外にしない', async () => {
    const { rates } = device('blocked');
    await expect(rates.refresh()).resolves.toBeUndefined();
    expect(await rates.all()).toEqual(expect.arrayContaining(PAST));
  });

  it('いっぱいで書けなければ、前の控えのまま', async () => {
    const kept = JSON.stringify({ checkedAt: 0, usd: [['2026-12-30', 15_000]] });
    const { rates } = device({
      getItem: () => kept,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    let told = 0;
    rates.subscribe(() => (told += 1));
    await rates.refresh();
    expect(told).toBe(1);
    expect((await rates.all()).at(-1)).toEqual(rate('2026-12-30', 15_000));
  });
});

describe('壊れた控え', () => {
  it.each([
    'null',
    '[]',
    '"x"',
    '{"checkedAt":"1","usd":[]}',
    '{"checkedAt":1,"usd":{}}',
    '{"checkedAt":1,"usd":[["2026-12-30",1e9]]}',
    '{"checkedAt":1,"usd":[["2026-12-30",16000.5]]}',
    '{"checkedAt":1,"usd":[["<img>",16000]]}',
  ])('%s は、ないものとして扱い、受け取り直す', async (broken) => {
    const { made, rates } = device(stored(broken));
    expect(await rates.all()).toEqual(PAST);
    await rates.refresh();
    expect(made.calls).toBe(1);
    expect((await rates.all()).at(-1)).toEqual(rate('2026-12-30', 16_200));
  });

  it('受け取った時刻が、とても先でも、受け取り直す', async () => {
    const { made, rates } = device(stored('{"checkedAt":1e999,"usd":[]}'));
    await rates.refresh();
    expect(made.calls).toBe(1);
  });
});

describe('時計', () => {
  it('半日より大きく戻れば受け取り直す', async () => {
    const { made, rates } = device(stored());
    await rates.refresh();
    made.now -= 12 * HOUR - 1;
    await rates.refresh();
    expect(made.calls).toBe(1);
    made.now -= 1;
    await rates.refresh();
    expect(made.calls).toBe(2);
  });
});

describe('順不同と、大きな返事', () => {
  it('順が違っても、同じ日が 2 つあっても、日付の順で 1 つにする。サーバーの値を使う', async () => {
    const { made, rates } = device(stored());
    made.server = [
      rate('2027-01-02', 16_400),
      rate('2026-12-29', 17_000),
      rate('2027-01-01', 16_300),
    ];
    await rates.refresh();
    expect(await rates.all()).toEqual([
      rate('2026-12-28', 16_000),
      rate('2026-12-29', 17_000),
      rate('2027-01-01', 16_300),
      rate('2027-01-02', 16_400),
    ]);
  });

  it('何十年分でも、そのまま控える', async () => {
    const storage = stored();
    const { made, rates } = device(storage);
    made.server = Array.from({ length: 20_000 }, (_, n) => {
      const on = new Date(Date.UTC(2027, 0, 1 + n)).toISOString().slice(0, 10);
      return rate(on, 16_000);
    });
    await rates.refresh();
    expect(await rates.all()).toHaveLength(20_002);
  });
});
