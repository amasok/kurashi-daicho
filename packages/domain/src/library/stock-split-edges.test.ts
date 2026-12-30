// 株式分割と併合の、境目と、壊しても気づきにくい所 (docs/assets.md の「株式分割・併合」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { quoteToCompare } from './asset.ts';
import { addLot, removeLot, setQuote } from './asset-record.ts';
import { addDays } from './calendar-date.ts';
import { heldLots } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { type Asset, MAX_STOCK_SPLITS, parseProduct, type Product, type Trade } from './product.ts';
import { comingSplits, countedSplits, isCarriedQuote, isInTokyo } from './stock-split.ts';
import {
  addStockSplit,
  markSplitBenefits,
  removeStockSplit,
  replaceStockSplit,
  type StockSplitInput,
  stockSplitIdOf,
  withShownPrice,
  withSplitDividends,
} from './stock-split-record.ts';
import { careIdOf, date, stock } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';

const NOW = Date.parse('2026-12-30T03:00:00Z');
const at = { today: date('2026-12-30'), now: NOW };
/** 効力が出る日。東京の株の数が変わるのは、2 営業日前の金曜日 */
const ON = date('2026-12-15');
const EX_DAY = date('2026-12-11');
const ID = stockSplitIdOf(ON);
const [A, B, C, D] = [1, 2, 3, 4].map(careIdOf) as [string, string, string, string];

function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  expect(parseProduct(JSON.stringify(changed)).status).toBe('editable');
  return changed;
}
const split = (product: Product, input: Partial<StockSplitInput> = {}): Product =>
  done(addStockSplit(product, { on: ON, from: 1, to: 5, ...input }, at));
function merged(base: Product | null, mine: Product, theirs: Product): Product {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(JSON.stringify(result));
  return done(result.product);
}
const quantities = (product: Product) =>
  Object.fromEntries(heldLots(product).map(({ id, quantity }) => [id, quantity]));

describe('数が変わる日', () => {
  it.each<[string, Asset, boolean]>([
    ['日本株', { type: 'stock-jp' }, true],
    ['数字の証券コードの、円の ETF', { type: 'etf', code: '1300' }, true],
    ['英字の混ざる証券コードの、円の ETF', { type: 'etf', code: '130A' }, true],
    ['証券コードのない、円の ETF', { type: 'etf' }, true],
    ['英字だけの証券コードの ETF', { type: 'etf', code: 'ZZZ' }, false],
    ['点の入った、英字だけの証券コードの ETF', { type: 'etf', code: 'ZZ.Z' }, false],
    ['ドル建ての ETF', { type: 'etf', code: '1300', currency: 'usd' }, false],
    ['海外株', { type: 'stock-foreign', code: '1300' }, false],
    ['投資信託', { type: 'fund' }, false],
  ])('%s が東京で取引するものか', (_, asset, expected) => {
    expect(isInTokyo(asset)).toBe(expected);
  });

  it('その前の日までに買った持ち分だけに当てる。その日に買ったものは、もう分割の後の数', () => {
    const bought = (asset: Asset, boughtOn: typeof ON) =>
      quantities(
        split({ ...stock, asset, lots: [{ id: A, quantity: 100, cost: 1000, boughtOn }] }),
      )[A];
    expect(bought({ type: 'stock-jp' }, addDays(EX_DAY, -1))).toBe(500);
    expect(bought({ type: 'stock-jp' }, EX_DAY)).toBe(100);
    expect(bought({ type: 'fund' }, addDays(ON, -1))).toBe(500);
    expect(bought({ type: 'fund' }, ON)).toBe(100);
  });

  it('前の値段は、間に分割があるときだけ、比べる日の単位に直す。前の日とも、同じ日とも比べられる', () => {
    const priced = (on: typeof ON): Product =>
      split({ ...stock, quotes: [{ on, price: 1000, checkedAt: 1 }] });
    const compared = (last: typeof ON, on: typeof ON) =>
      quoteToCompare(priced(last), on, at.today)?.price;
    const before = addDays(EX_DAY, -1);
    expect(compared(before, before)).toBe(1000);
    expect(compared(before, EX_DAY)).toBe(200);
    expect(compared(EX_DAY, EX_DAY)).toBe(1000);
    expect(compared(EX_DAY, at.today)).toBe(1000);
    expect(compared(EX_DAY, before)).toBe(5000);
  });
});

describe('分割の並びと数の上限', () => {
  const planned = (days: readonly number[]) =>
    days.map((day) => ({
      ...{ id: careIdOf(100 - day), on: addDays(date('2027-01-04'), day), from: 1, to: 2 },
    }));

  it('入れた順によらず、予定は日付の古い順、同じ日なら ID の順に見せる', () => {
    const [first, second, third] = planned([0, 40, 80]);
    if (!first || !second || !third) throw new Error('ない');
    const twin = { ...second, id: careIdOf(99) };
    for (const stockSplits of [
      [third, twin, first, second],
      [second, first, twin, third],
    ]) {
      expect(comingSplits({ stockSplits })).toEqual([first, second, twin, third]);
    }
    expect(comingSplits({ stockSplits: [{ ...first, done: true }, second] })).toEqual([second]);
  });

  it('入れた順によらず、記録にも日付の古い順に置く', () => {
    const [early, late] = [date('2026-03-02'), date('2026-09-01')];
    const product = split(split(stock, { on: late }), { on: early, to: 2 });
    expect(product.stockSplits?.map(({ on }) => on)).toEqual([early, late]);
  });

  it('計算に使うのは、古いほうから 10 個まで。11 個目は断る', () => {
    const days = Array.from({ length: MAX_STOCK_SPLITS + 1 }, (_, index) => index * 40);
    const all = planned(days);
    expect(countedSplits({ stockSplits: [...all].reverse() })).toEqual(all.slice(0, 10));
    const full = { ...stock, stockSplits: all.slice(0, 10) };
    expect(addStockSplit(full, { on: date('2026-09-01'), from: 1, to: 2 }, at)).toBe('too-many');
    done(
      addStockSplit(
        { ...stock, stockSplits: all.slice(0, 9) },
        { on: date('2026-09-01'), from: 1, to: 2 },
        at,
      ),
    );
  });

  it('同じ持ち分を 2 度渡すか、ない持ち分や、分割の後に買った持ち分を渡すと断る', () => {
    const add = (product: Product, ...ids: string[]) =>
      addStockSplit(product, { on: ON, from: 1, to: 5, lots: ids.map((id) => ({ id })) }, at);
    expect(add(stock, A, B, A)).toBe('invalid');
    expect(add(stock, A, D)).toBe('changed');
    const late = { ...stock, lots: [{ id: A, quantity: 1, boughtOn: ON }] };
    expect(add(late, A)).toBe('invalid');
    done(add(stock, B, A));
  });
});

describe('古い売買のまとめとの重なり', () => {
  const [first, last] = [date('2026-03-02'), date('2026-05-01')];
  const bought = (number: number, on: typeof ON, lotId = A): Trade => ({
    ...{ id: careIdOf(number), lotId, on, kind: 'buy', quantity: 10, price: 900 },
  });
  // 投資信託は、効力が出る日に数が変わる
  const folded = foldTrades(
    { ...stock, asset: { type: 'fund' }, trades: [bought(11, first), bought(12, last)] },
    0,
  );
  const add = (on: typeof ON, ...ids: string[]) =>
    addStockSplit(folded, { on, from: 1, to: 5, lots: ids.map((id) => ({ id })) }, at);

  it('まとめた期間の途中の分割だけを断る。最後の日は、その日の分が分割の後になるので途中', () => {
    for (const on of [addDays(first, 1), last]) expect(add(on, A, B)).toBe('in-folded');
    // その持ち分を外せば入れられる
    expect(quantities(done(add(last, B)))).toEqual({ [A]: 1020, [B]: 2500 });
    // 全部が分割の後
    expect(quantities(done(add(first, A, B)))).toEqual({ [A]: 5020, [B]: 2500 });
    // 全部が分割の前
    expect(quantities(done(add(addDays(last, 1), A, B)))).toEqual({ [A]: 5100, [B]: 2500 });
  });
});

describe('配当の予定', () => {
  const old = Date.parse('2026-01-05T00:00:00Z');
  const paying = (amount: number, checkedAt = old): Product => ({
    ...stock,
    dividends: [
      { id: careIdOf(51), amount, month: 6, checkedAt },
      { id: careIdOf(52), amount: 40, month: 12, checkedAt: NOW },
    ],
  });
  const amounts = ({ dividends = [] }: Product) => dividends.map(({ amount }) => amount);
  /** 1 つ目の予定だけが、まとめで `amount` に戻ったもの */
  const back = (product: Product, amount: number, checkedAt = old): Product => ({
    ...product,
    dividends: (product.dividends ?? []).map((each, index) =>
      index === 0 ? { ...each, amount, checkedAt } : each,
    ),
  });

  it('まとめで前の額に戻った予定だけを、分割の後の額に直し直す', () => {
    const after = split(paying(40));
    expect(amounts(after)).toEqual([8, 40]);
    expect(amounts(withSplitDividends(back(after, 40)))).toEqual([8, 40]);
    // 人が直した額と、もう後の額のもの
    expect(amounts(withSplitDividends(back(after, 41)))).toEqual([41, 40]);
    expect(amounts(withSplitDividends(after))).toEqual([8, 40]);
  });

  it('別の予定の、たまたま同じ額を取り違えない。分割を消せば、それぞれ元の額に戻る', () => {
    const before: Product = {
      ...stock,
      dividends: [
        { id: careIdOf(51), amount: 40, month: 6, checkedAt: old },
        { id: careIdOf(52), amount: 200, month: 12, checkedAt: old },
      ],
    };
    const after = split(before);
    expect(amounts(after)).toEqual([8, 40]);
    expect(amounts(withSplitDividends(after))).toEqual([8, 40]);
    expect(amounts(done(removeStockSplit(after, ID, at)))).toEqual([40, 200]);
  });

  it('数が変わる日 (日本の日付) から後に確かめた額は、もう後の額なので直さない', () => {
    const after = split(paying(40));
    const [last, first] = ['2026-12-10T14:59:59Z', '2026-12-10T15:00:00Z'].map(Date.parse);
    expect(amounts(withSplitDividends(back(after, 40, last)))).toEqual([8, 40]);
    expect(amounts(withSplitDividends(back(after, 40, first)))).toEqual([40, 40]);
    expect(amounts(split(paying(40, last)))).toEqual([8, 40]);
    expect(amounts(split(paying(40, first)))).toEqual([40, 40]);
  });

  it('続けて当てた分割は、どこまで戻っていても、最後の額にする。元と同じ額に戻る分割でも変えない', () => {
    const first = { on: date('2026-06-15') };
    const twice = split(split(paying(40), first), { to: 2 });
    expect(amounts(twice)).toEqual([4, 40]);
    for (const amount of [40, 8, 4]) {
      expect(amounts(withSplitDividends(back(twice, amount)))).toEqual([4, 40]);
    }
    const same = split(split(paying(40), first), { from: 5, to: 1 });
    expect(amounts(same)).toEqual([40, 40]);
    expect(amounts(withSplitDividends(same))).toEqual([40, 40]);
  });

  it('後の額が、前の分割を当てる前の額と同じでも、まとめるたびに動かない', () => {
    // 1 つ目の分割 (40 → 8) の後で、人が 200 に直してから、2 つ目を当てた (200 → 40)
    const once = split(paying(40), { on: date('2026-06-15') });
    const twice = split(back(once, 200));
    expect(amounts(twice)[0]).toBe(40);
    expect(amounts(withSplitDividends(twice))[0]).toBe(40);
    expect(amounts(withSplitDividends(back(twice, 200)))[0]).toBe(40);
  });

  it('片方が 2 回の分割を入れ、もう片方が直した配当の予定を選んでも、2 回分を直す', () => {
    const base = paying(40);
    const mine = split(split(base, { on: date('2026-06-15') }), { to: 2 });
    const theirs: Product = {
      ...base,
      dividends: (base.dividends ?? []).map((each, index) =>
        index === 0 ? { ...each, month: 7 } : each,
      ),
    };
    const result = mergeProducts(
      { base, mine, theirs },
      { [`dividend:${careIdOf(51)}`]: 'theirs' },
    );
    expect(result).toMatchObject({ status: 'merged' });
    expect(result.status === 'merged' && result.product.dividends).toMatchObject([
      { amount: 4, month: 7 },
      { amount: 40, month: 12 },
    ]);
  });
});

describe('前の版のための、値段の写し', () => {
  const quote = (on: string, price: number) => ({ on: date(on), price, checkedAt: 5 });
  const recorded = split({ ...stock, quotes: [] });
  const shownOf = (...quotes: Product['quotes'] & object) => ({ ...recorded, quotes });
  const copies = (product: Product) =>
    (product.quotes ?? []).filter(isCarriedQuote).map(({ on, price }) => [on, price]);

  it('いちばん新しい、分割の前の値段から、数が変わる日に 1 つ作る', () => {
    const shown = shownOf(quote('2026-12-01', 1000), quote('2026-12-10', 1500));
    expect(copies(withShownPrice(recorded, shown))).toEqual([[EX_DAY, 300]]);
    const reversed = shownOf(quote('2026-12-10', 1500), quote('2026-12-01', 1000));
    expect(copies(withShownPrice(recorded, reversed))).toEqual([[EX_DAY, 300]]);
  });

  it('分割の後の値段があるか、記録にもう同じ日の値段があれば、作らない', () => {
    const before = quote('2026-12-10', 1500);
    expect(withShownPrice(recorded, shownOf(before, quote(EX_DAY, 310)))).toBe(recorded);
    expect(withShownPrice(recorded, undefined)).toBe(recorded);
    for (const own of [before, quote(EX_DAY, 1e300)]) {
      const product = { ...recorded, quotes: [quote('2026-11-02', 900), own] };
      expect(withShownPrice(product, shownOf(before))).toBe(product);
    }
    const older = { ...recorded, quotes: [quote('2026-11-02', 900)] };
    expect(copies(withShownPrice(older, shownOf(before)))).toEqual([[EX_DAY, 300]]);
  });

  it('消した値段から作った写しは、残さない', () => {
    const priced = split({ ...stock, quotes: [quote('2026-12-10', 1500)] });
    expect(copies(priced)).toEqual([[EX_DAY, 300]]);
    const gone = { ...priced, quotes: priced.quotes?.filter(isCarriedQuote) ?? [] };
    const marked = { ...gone, quotesGone: [{ on: date('2026-12-10'), at: 6 }] };
    const renewed = (product: Product) =>
      done(setQuote(product, { ...quote('2026-11-02', 900), checkedAt: 1 }, NOW));
    expect(copies(renewed(marked))).toEqual([[EX_DAY, 180]]);
  });
});

describe('優待の条件を確かめた印', () => {
  const seen = done(markSplitBenefits(split(split(stock), { on: date('2026-06-15') }), NOW));
  const edited = (input: Partial<StockSplitInput>) =>
    done(replaceStockSplit(seen, ID, { on: ON, from: 1, to: 5, ...input }, at));
  const marks = (product: Product) =>
    product.stockSplits?.map(({ on, benefitsSeen = false }) => [on, benefitsSeen]);

  it('当てる持ち分だけを直したら残し、比率か日付を直したら、もう一度確かめてもらう', () => {
    const other = ['2026-06-15', true];
    expect(marks(edited({ lots: [{ id: A }] }))).toEqual([other, [ON, true]]);
    expect(marks(edited({ to: 3 }))).toEqual([other, [ON, false]]);
    expect(marks(edited({ from: 2 }))).toEqual([other, [ON, false]]);
    expect(marks(edited({ on: addDays(ON, 1) }))).toEqual([other, [addDays(ON, 1), false]]);
  });

  it('確かめていないものに、直しただけで印を付けない', () => {
    const plain = split(stock);
    const one = replaceStockSplit(plain, ID, { on: ON, from: 1, to: 5, lots: [{ id: A }] }, at);
    expect(marks(done(one))).toEqual([[ON, false]]);
  });

  it('何も変えなければ、渡された記録をそのまま返す', () => {
    expect(edited({})).toBe(seen);
  });
});

describe('2 台で同じ分割を当てる', () => {
  const withLot = (product: Product, id: string) =>
    done(addLot(product, { id, quantity: 10, cost: 100 }, NOW));

  it('お互いの知らない持ち分があれば、聞かずに合わせ、すべてに 1 回ずつ当てる', () => {
    const [mine, theirs] = [split(withLot(stock, C)), split(withLot(stock, D))];
    for (const base of [stock, split(stock)]) {
      for (const after of [merged(base, mine, theirs), merged(base, theirs, mine)]) {
        expect(quantities(after)).toEqual({ [A]: 5000, [B]: 2500, [C]: 50, [D]: 50 });
      }
    }
  });

  it('片方が優待を確かめ、もう片方が当てる持ち分を直しても、聞かずに両方を残す', () => {
    const base = split(stock);
    const mine = done(markSplitBenefits(base, NOW));
    const theirs = done(
      replaceStockSplit(base, ID, { on: ON, from: 1, to: 5, lots: [{ id: A }] }, at),
    );
    for (const after of [merged(base, mine, theirs), merged(base, theirs, mine)]) {
      expect(after.stockSplits).toMatchObject([{ benefitsSeen: true, lots: [{ id: A }] }]);
    }
  });

  it('片方だけが分割を直して製品を消したのなら、もう片方が直したとみなして聞かない', () => {
    const base = withLot(split(stock), C);
    const mine = done(replaceStockSplit(base, ID, { on: ON, from: 1, to: 5 }, at));
    const result = mergeProducts({ base, mine: { ...mine, deletedAt: 9 }, theirs: base });
    expect(result).toMatchObject({ status: 'merged', product: { deletedAt: 9 } });
  });

  it('エージェントが直した分割の「確かめていない」印を、まとめても残す', () => {
    const base = split(stock);
    const input = { on: ON, from: 1, to: 5, lots: [{ id: A }] };
    const changed = done(replaceStockSplit(base, ID, input, at));
    const mine = editedByAgent(base, changed, 'お手伝い', NOW);
    const theirs = { ...base, note: '別の直し' };
    for (const after of [merged(base, mine, theirs), merged(base, theirs, mine)]) {
      expect(uncheckedItems(after)).toEqual([`stockSplit:${ID}`]);
    }
  });

  it('持ち分を消しても、ほかの持ち分の数は変わらない', () => {
    expect(quantities(removeLot(split(stock), A, NOW))).toEqual({ [B]: 2500 });
  });
});
