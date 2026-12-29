// 支払いの内訳。名前は架空のもの
import { describe, expect, it } from 'vitest';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { replaceEntry, without } from './entries.ts';
import { mergeProducts, type Side } from './merge.ts';
import { itemsRest, itemsTotal, paidEstimate, totalsOf } from './money.ts';
import {
  MAX_LIVE_RECORD_BYTES,
  MAX_PAYMENT_ITEM_NAME_LENGTH,
  MAX_PAYMENT_ITEMS,
  MAX_PRICE,
  parseProduct,
  type Payment,
  type PaymentItem,
  type Product,
} from './product.ts';
import { sealedBytes } from './record-input.ts';
import { matchesSearch, searchKeys } from './search.ts';
import { careIdOf, date, id, product } from './test-support.ts';

const TODAY = date('2026-12-27');
const swim: PaymentItem = { id: careIdOf(1), name: '水泳教室', amount: 6000 };
const plan: PaymentItem = { id: careIdOf(2), name: '追加プラン', amount: 2000 };
const payment: Payment = { id: id(51), name: '月額', items: [swim, plan] };
const club: Product = {
  ...product,
  kind: 'contract',
  payments: [payment],
  history: [{ id: id(61), on: date('2026-11-27'), paymentId: id(51), amount: 9000, every: 1 }],
};
const withItems = (items: readonly object[], fields: object = {}): Product => ({
  ...club,
  ...fields,
  payments: [{ ...payment, items: items as readonly PaymentItem[] }],
});

describe('読む', () => {
  it('知らない項目と、範囲の外の金額と、上限を超えた数も、そのまま読む', () => {
    const items = Array.from({ length: MAX_PAYMENT_ITEMS + 5 }, (_, index) => ({
      ...{ id: careIdOf(index), name: '長'.repeat(200), amount: -1.5, later: 1 },
    }));
    for (const read of [withItems(items), withItems([]), withItems([{ ...swim, id: id(1) }])]) {
      expect(parseProduct(JSON.stringify(read))).toEqual({ status: 'editable', product: read });
    }
  });

  it.each([
    ['名前がない', [{ id: careIdOf(1) }]],
    ['名前が空', [{ ...swim, name: ' ' }]],
    ['金額が文字列', [{ ...swim, amount: '1' }]],
    ['ID が重なる', [swim, swim]],
    ['ID が道筋になる', [{ ...swim, id: '../../../../x' }]],
  ])('%s 記録を断る', (_name, items) => {
    expect(parseProduct(JSON.stringify(withItems(items)))).toEqual({ status: 'invalid' });
  });
});

describe('金額', () => {
  it('合計にも、払った額の目安にも足さない', () => {
    expect(totalsOf([club], TODAY)).toEqual({ monthly: 9000, yearly: 108_000 });
    expect(paidEstimate(club, payment, TODAY)).toBe(18_000);
  });

  it('全部に金額があるときだけ合計し、いまの金額との差を出す', () => {
    expect(itemsTotal([swim, plan])).toBe(8000);
    expect(itemsRest([swim, plan], 9000)).toBe(1000);
    expect(itemsRest([swim, plan], 7000)).toBe(-1000);
    expect(itemsRest([swim, plan], 8000)).toBeUndefined();
    expect(itemsRest([{ ...swim, amount: 0 }], 500)).toBe(500);
    for (const items of [
      undefined,
      [],
      [swim, { id: careIdOf(2), name: '追加プラン' }],
      [swim, { ...plan, amount: -1 }],
      [swim, { ...plan, amount: MAX_PRICE + 1 }],
      [swim, { ...plan, amount: 0.5 }],
    ]) {
      expect(itemsTotal(items)).toBeUndefined();
      expect(itemsRest(items, 9000)).toBeUndefined();
    }
  });
});

it('内訳の名前でも探せる。金額では見つけない', () => {
  const keys = searchKeys(club);
  for (const word of ['水泳', '追加ぷらん']) expect(matchesSearch(keys, word)).toBe(true);
  expect(matchesSearch(keys, '6000')).toBe(false);
});

it('支払いを直すと、渡した内訳に替わり、渡さなければ消える', () => {
  const edited = replaceEntry(club, 'payment', { ...payment, items: [plan] }, 5);
  expect(edited.payments).toEqual([{ ...payment, items: [plan] }]);
  const cleared = replaceEntry(club, 'payment', { id: payment.id, name: '月額' }, 5);
  expect(cleared.payments).toEqual([{ id: payment.id, name: '月額' }]);
  expect(cleared.history).toEqual(club.history);
});

describe('同時に直したとき', () => {
  const merge = (mine: Product, theirs: Product, choices?: Record<string, Side>) =>
    mergeProducts({ base: club, mine, theirs: { ...theirs, editedAt: 3000 } }, choices);
  const added = { id: careIdOf(3), name: 'ロッカー' };

  it('片方だけが変えた内訳を残す', () => {
    const mine = withItems([swim, plan, added]);
    expect(merge(mine, { ...club, name: '相手' })).toMatchObject({
      status: 'merged',
      product: { name: '相手', payments: mine.payments },
    });
  });

  it('両方が変えていれば、支払いごとに選んでもらう', () => {
    const [mine, theirs] = [withItems([swim]), withItems([swim, plan, added])];
    const key = `payment:${payment.id}`;
    expect(merge(mine, theirs)).toMatchObject({ status: 'conflicted', conflicts: [{ key }] });
    expect(merge(mine, theirs, { [key]: 'mine' })).toMatchObject({
      product: { payments: mine.payments },
    });
  });

  it('内訳の中の、知らない項目が違えば、選ばせずに更新を促す', () => {
    const later = (value: number) => withItems([{ ...swim, later: value }]);
    expect(merge(later(1), later(2))).toEqual({ status: 'update-required' });
  });
});

describe('前の版', () => {
  function previous(from: Product) {
    const read = parsePrevious(JSON.stringify(from));
    if (read.status !== 'editable') throw new Error('v0.1.0 で読めない');
    return read.product as Product;
  }
  /** v0.1.0 の「支払いを直す」。`replaceEntry` が外すのは、この 2 つだけだった */
  const editedByPrevious = (from: Product, entry: Payment): Product => ({
    ...previous(from),
    payments: (previous(from).payments ?? []).map((found) =>
      found.id === entry.id ? { ...without(found, ['deadlineId', 'stoppedOn']), ...entry } : found,
    ),
  });

  it('v0.1.0 で支払いを直しても、内訳が残る', () => {
    const entry = { id: payment.id, name: '会費', stoppedOn: date('2027-01-31') };
    const edited = editedByPrevious(club, entry);
    expect(parseProduct(JSON.stringify(edited))).toEqual({
      status: 'editable',
      product: { ...club, payments: [{ ...payment, ...entry }] },
    });
  });
});

it('上限まで入れた内訳も、1 つの支払いなら、記録の大きさに収まる', () => {
  const items = Array.from({ length: MAX_PAYMENT_ITEMS }, (_, index) => ({
    ...{ id: careIdOf(index), name: '長'.repeat(MAX_PAYMENT_ITEM_NAME_LENGTH), amount: MAX_PRICE },
  }));
  const added = sealedBytes(withItems(items)) - sealedBytes(withItems([]));
  // docs/care.md の「大きさ」
  expect(added).toBeLessThanOrEqual(1800);
  expect(added * 10).toBeLessThan(MAX_LIVE_RECORD_BYTES);
});
