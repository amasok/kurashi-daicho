// お金の並びと合計の境目。中身は架空のもの
import type { CalendarDate } from '@torisetsu/domain/library';
import { expect, it } from 'vitest';
import { type AmountsBrowser, watchHiddenAmounts } from '../src/app/hidden-amounts.ts';
import { listMoney, listProducts } from '../src/contexts/library/application/lists.ts';
import { hasMoney, type ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');

const entry = (
  id: string,
  prices: readonly (readonly [on: string, amount: number, every: number])[],
  payment: object = {},
  product: object = {},
): ProductEntry => ({
  ...{
    id,
    vaultId: 'mine',
    createdBy: null,
    version: 1,
    generation: 1,
    locked: null,
    waiting: null,
  },
  ...{ unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, name: id, warranties: [], documents: [], editedAt: 1 },
    payments: [{ id: 'p', name: '月額', ...payment }],
    history: prices.map(([on, amount, every], index) => ({
      ...{ id: `h${String(index)}`, on: day(on), paymentId: 'p', amount, every },
    })),
    ...product,
  },
});
const moneyOf = (...entries: ProductEntry[]) => listMoney(listProducts(entries, TODAY), TODAY);

it('これから始まる支払いは、メニューには数え、合計・並び・変化には出さない', () => {
  const future = entry('来月から', [
    ['2027-01-01', 500, 1],
    ['2027-02-01', 700, 1],
  ]);
  expect(hasMoney([future])).toBe(true);
  expect(moneyOf(future)).toEqual({
    monthly: 0,
    yearly: 0,
    paying: [],
    changes: [],
    unknown: 0,
    dollars: 0,
  });
});

it('止める日が先なら今日は入れ、今日が止める日なら外す。どちらもメニューには数える', () => {
  const until = (stoppedOn: string) => entry('回線', [['2026-01-01', 500, 1]], { stoppedOn });
  expect(moneyOf(until('2026-12-28')).monthly).toBe(500);
  expect(moneyOf(until('2026-12-27')).paying).toEqual([]);
  expect(hasMoney([until('2026-12-27')])).toBe(true);
});

it('周期が違っても月あたりが同じなら、名前の順。呼び名があれば呼び名で比べる', () => {
  const { paying } = moneyOf(
    entry('ん', [['2026-01-01', 12_000, 12]], {}, { nickname: 'あ' }),
    entry('い', [['2026-01-01', 1000, 1]]),
    entry('う', [['2026-01-01', 3000, 3]]),
  );
  expect(paying.map((row) => [row.entry.id, row.share])).toEqual([
    ['ん', 1],
    ['い', 1],
    ['う', 1],
  ]);
});

it('すべて 0 円でも、割合が数でなくならない', () => {
  const { monthly, yearly, paying } = moneyOf(
    entry('無料', [['2026-01-01', 0, 1]]),
    entry('無料の年', [['2026-01-01', 0, 1200]]),
  );
  expect([monthly, yearly, ...paying.map(({ share }) => share)]).toEqual([0, 0, 0, 0]);
});

it('支払いが多くても、途中で丸めない', () => {
  const many = Array.from({ length: 300 }, (_, index) =>
    entry(`記録${String(index)}`, [['2026-01-01', 100, 3]]),
  );
  const { monthly, yearly, paying } = moneyOf(...many);
  expect([monthly, yearly, paying.length]).toEqual([10_000, 120_000, 300]);
});

it('ほかのタブが控えを消したら、隠すのをやめ、開いたままの画面へ知らせる', () => {
  const values = new Map([['torisetsu-hide-amounts', '1']]);
  const tab = Object.assign(new EventTarget(), {
    localStorage: { getItem: (key: string) => values.get(key) ?? null },
  });
  const amounts = watchHiddenAmounts(tab as unknown as AmountsBrowser);
  let heard = 0;
  const stop = amounts.subscribe(() => {
    heard += 1;
  });
  values.clear();
  tab.dispatchEvent(new Event('storage'));
  tab.dispatchEvent(new Event('storage'));
  expect([amounts.state().hidden, heard]).toEqual([false, 1]);
  stop();
  values.set('torisetsu-hide-amounts', '1');
  tab.dispatchEvent(new Event('storage'));
  expect([amounts.state().hidden, heard]).toEqual([true, 1]);
});
