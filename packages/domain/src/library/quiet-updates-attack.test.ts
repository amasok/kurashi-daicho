// 「確かめてもらうもの」の印を壊しにいく (docs/assets.md)。製品は架空のもの
import { describe, expect, it } from 'vitest';
import { itemsToCheck } from './agent-before.ts';
import {
  editedByAgent,
  losesChecked,
  markItemChecked,
  markSeen,
  uncheckedItems,
} from './agent-mark.ts';
import type { CalendarDate } from './calendar-date.ts';
import { itemValue } from './items.ts';
import { mergeProducts } from './merge.ts';
import { paidDividendId } from './paid-dividend.ts';
import { newPriceSheet, readPriceSheet, withSheetPrices, withSheets } from './price-sheet.ts';
import type { AgentMark, Product } from './product.ts';
import { product } from './test-support.ts';

const NAME = '架空のお手伝いさん';
const day = (on: string) => on as CalendarDate;
const ON = day('2026-12-25');
const [KEY, ASK] = [`quote:${ON}`, `ask:quote:${ON}`];
const [BKEY, BASK] = [`balance:${ON}`, `ask:balance:${ON}`];

const mark = (unchecked: string[], at = 10): AgentMark => ({
  ...{ name: NAME, at, action: 'edited', unchecked },
});
const stock = (price: number, unchecked: string[] = [], checkedAt = 1): Product => ({
  ...product,
  ...{ kind: 'asset', asset: { type: 'stock-jp' }, documents: [] },
  quotes: [{ on: ON, price, checkedAt }],
  agent: mark(unchecked),
});
const cash = (amount: number, unchecked: string[] = [], checkedAt = 1): Product => ({
  ...product,
  ...{ kind: 'asset', asset: { type: 'cash' }, documents: [] },
  balances: [{ on: ON, amount, checkedAt }],
  agent: mark(unchecked),
});

/** 確かめるものに出るのは、いつもの印と組のときだけ */
const askedPairs = (items: readonly string[]) => items.filter((key) => key.startsWith('ask:'));

describe.each([
  ['値段', stock, KEY, ASK],
  ['残高', cash, BKEY, BASK],
])('2 台のまとめ (%s)', (_label, make, key, ask) => {
  const base = make(100, [key, ask]);
  const later = (from: Product, more: Partial<Product> = {}) => ({ ...from, ...more });
  const sides: Readonly<Record<string, Product>> = {
    nothing: base,
    confirmed: markSeen(later(base, { editedAt: 20 })),
    fixed: markItemChecked(make(300, [key, ask], 20), key),
    // 前の版の画面は `ask:` を知らないので、いつもの印だけを外す
    oldFixed: make(300, [ask], 20),
    oldConfirmed: make(100, [], 20),
    agentAgain: editedByAgent(base, make(400, [key, ask], 30), NAME, 30),
  };
  const cases = Object.keys(sides).flatMap((mine) =>
    Object.keys(sides).map((theirs) => [mine, theirs] as const),
  );

  it.each(cases)('%s と %s をまとめても、落ちず、印の名前は重ならない', (mine, theirs) => {
    const merged = mergeProducts({
      base,
      mine: sides[mine] as Product,
      theirs: sides[theirs] as Product,
    });
    if (merged.status !== 'merged') return;
    const marks = uncheckedItems(merged.product);
    expect(new Set(marks).size).toBe(marks.length);
    for (const found of itemsToCheck(merged.product)) {
      expect(marks).toContain(found);
      expect(marks).toContain(found.replace('ask:', ''));
    }
  });

  it('片方が確かめ、片方が何もしなければ、頼む印は残らない', () => {
    const merged = mergeProducts({ base, mine: sides.confirmed as Product, theirs: base });
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(askedPairs(uncheckedItems(merged.product))).toEqual([]);
  });

  it('片方が確かめ、エージェントが書き直していれば、もう一度頼む', () => {
    const merged = mergeProducts({
      base,
      mine: sides.confirmed as Product,
      theirs: sides.agentAgain as Product,
    });
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(itemsToCheck(merged.product)).toEqual([ask]);
  });
});

describe('間引き', () => {
  const dates = Array.from({ length: 40 }, (_, index) =>
    day(new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10)),
  );
  const full = (unchecked: string[], on = dates): Product => ({
    ...stock(1, unchecked),
    quotes: on.map((each) => ({ on: each, price: 1, checkedAt: 1 })),
  });
  const oldest = dates[0] ?? ON;
  const marks = [`quote:${oldest}`, `ask:quote:${oldest}`];

  it('書いて外れた値段は、頼む印も一緒に外れる', () => {
    const before = full(marks);
    const next = day('2026-02-20');
    const after = {
      ...before,
      quotes: [...(before.quotes ?? []).slice(1), { on: next, price: 1, checkedAt: 2 }],
    };
    const left = uncheckedItems(editedByAgent(before, after, NAME, 20));
    expect(left.filter((key) => key.endsWith(oldest))).toEqual([]);
  });

  it('まとめて外れた値段は、頼む印も一緒に外れる', () => {
    const base = full(marks);
    const theirs = full(marks, [...dates.slice(1), day('2026-02-20')]);
    const mine = full(marks, [...dates, day('2026-02-21')]);
    const merged = mergeProducts({ base, mine, theirs });
    if (merged.status !== 'merged') throw new Error(merged.status);
    const kept = new Set((merged.product.quotes ?? []).map(({ on }) => `quote:${on}`));
    for (const key of askedPairs(uncheckedItems(merged.product))) {
      expect(kept).toContain(key.slice('ask:'.length));
    }
  });
});

describe('値段の記録の 4 つ目', () => {
  const ID = 'a';
  const at = Date.parse(ON) - 9 * 3_600_000;
  const put = (price: number, checkedAt: number, asks: boolean, on = ON, from = EMPTY) =>
    withSheetPrices(
      from,
      [{ id: ID, unit: 'jpy 1', quote: { on, price, checkedAt }, asks }],
      { name: NAME },
      checkedAt,
    ) ?? expect.fail('収まらない');
  const EMPTY = newPriceSheet(2026, 0);
  const plain: Product = {
    ...product,
    ...{ kind: 'asset', asset: { type: 'stock-jp' }, documents: [] },
  };
  const show = (own: Product, sheet = EMPTY) => withSheets(own, [ID], [sheet]);

  it('読み直しても残り、前からの 3 つの形も読める', () => {
    const sheet = put(5, at + 1000, true);
    const read = readPriceSheet(JSON.parse(JSON.stringify(sheet)));
    expect(read?.prices[ID]?.quotes[0]).toHaveLength(4);
    expect(itemsToCheck(show(plain, read))).toEqual([ASK]);
    expect(put(5, at + 1000, false).prices[ID]?.quotes[0]).toHaveLength(3);
  });

  it('後からの 3 つの値段に置き換われば、頼まない', () => {
    const sheet = put(6, at + 2000, false, ON, put(50, at + 1000, true));
    expect(itemsToCheck(show(plain, sheet))).toEqual([]);
  });

  it('人が後で入れ直した値段があれば、頼まない', () => {
    const own = { ...plain, quotes: [{ on: ON, price: 7, checkedAt: at + 5000 }] };
    expect(itemsToCheck(show(own, put(50, at + 1000, true)))).toEqual([]);
  });

  it('人が消した値段は、頼まない', () => {
    const own = { ...plain, quotesGone: [{ on: ON, at: at + 5000 }] };
    expect(itemsToCheck(show(own, put(50, at + 1000, true)))).toEqual([]);
  });

  it('2 つの記録で、後のほうが頼まなければ頼まない。順番が逆でも同じ', () => {
    const [asked, settled] = [put(50, at + 1000, true), put(6, at + 2000, false)];
    for (const sheets of [
      [asked, settled],
      [settled, asked],
    ]) {
      expect(itemsToCheck(withSheets(plain, [ID], sheets))).toEqual([]);
    }
  });

  it('多く入れて間引いても、残った値段の 4 つ目は残る', () => {
    let sheet = EMPTY;
    for (let index = 1; index <= 31; index += 1) {
      const on = day(`2026-12-${String(index).padStart(2, '0')}`);
      sheet = put(index, Date.parse(on), index === 31, on, sheet);
    }
    expect(itemsToCheck(show(plain, sheet))).toEqual(['ask:quote:2026-12-31']);
  });
});

describe('細工した印の名前', () => {
  const LONG = `ask:quote:${'9'.repeat(100_000)}`;
  const NAMES = [
    ...['ask:', 'ask:ask:quote:2026-12-25', 'ask:name', 'ask:quote:', 'ask:quote:きのう'],
    ...['ask:balance:2026-13-99', 'ask:round:x:2026-12', 'ask:plan:x', 'quote:', LONG],
    'quote:'.padEnd(100_000, 'ask:'),
  ];
  const marked = stock(1, NAMES);

  it('見分け、確かめ、まとめの、どれも落ちない', () => {
    expect(() => {
      for (const key of NAMES) itemValue(marked, key);
      itemsToCheck(marked);
      markSeen(marked);
      markItemChecked(marked, 'ask:ask:quote:2026-12-25');
      mergeProducts({ base: stock(1), mine: marked, theirs: stock(2, NAMES, 2) });
    }).not.toThrow();
  });

  it('組のない `ask:` は、頼まない', () => {
    expect(itemsToCheck(stock(1, ['ask:quote:2026-12-25', 'ask:balance:2026-12-25']))).toEqual([]);
  });

  it('確かめると、知らない形の名前は残らない', () => {
    expect(uncheckedItems(markSeen(marked)).filter((key) => key.startsWith('ask:'))).toEqual([]);
  });
});

describe('入った配当の押し出し', () => {
  const paid = { on: ON, amount: 45 };
  const routine = { id: paidDividendId(paid), ...paid };
  const log = (...records: object[]): Product =>
    ({ ...stock(1), dividendLog: records }) as unknown as Product;

  it('別の記録の ID を写しても、中身が違えば人のもの', () => {
    const forged = { ...routine, on: '2026-12-24' };
    expect(losesChecked(log(forged), log())).toBe(true);
  });

  it('人のものが 1 つでも外れれば、入れたままのものと一緒でも止める', () => {
    const own = { id: '000000000099', on: '2026-01-05', amount: 1 };
    expect(losesChecked(log(routine, own), log())).toBe(true);
    expect(losesChecked(log(routine, own), log(own))).toBe(false);
  });

  it('手取りが 0 円でも、人が足したものとみなす', () => {
    expect(losesChecked(log({ ...routine, received: 0 }), log())).toBe(true);
  });
});
