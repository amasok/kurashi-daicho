// 前の内容に戻す (docs/assets.md の「前の内容に戻す」)。製品・会社・名前は架空のもの
import { describe, expect, it } from 'vitest';
import { changesToCheck } from './agent-before.ts';
import { addedByAgent, editedByAgent, markChecked, uncheckedItems } from './agent-mark.ts';
import { keysOfGroups, undoGroups, undone, undoPlan } from './agent-undo.ts';
import { splitLot } from './asset-record.ts';
import { heldLot } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { newPriceSheet, withSheetPrices, withSheets } from './price-sheet.ts';
import { type NewerProduct, parseProduct, type Product } from './product.ts';
import { addStockSplit, writtenDueSplits } from './stock-split-record.ts';
import {
  careIdOf,
  cash,
  date,
  document,
  everything,
  gold,
  id,
  mmf,
  product,
  stock,
  supply,
  without,
} from './test-support.ts';
import { addTrade } from './trade-record.ts';

const NAME = '架空の係';
const AT = 2_000_000_000_000;
const NOW = AT + 1000;
const plain: Product = { ...product, documents: [], note: '人のメモ' };
/** 手放していない、いろいろな項目のある車 */
const owned: Product = without(
  everything,
  'disposedOn',
  'disposal',
  'purchases',
  'stocks',
  'standard',
);
const write = (from: Product, change: Partial<Product>, at = AT): Product =>
  editedByAgent(from, { ...from, ...change }, NAME, at);
const undo = (from: Product, ...keys: string[]) => undone(from, from, keys, NOW);
const back = (from: Product, ...keys: string[]): Product => {
  const found = undo(from, ...keys);
  if (typeof found === 'string') throw new Error(found);
  return found;
};
const keysIn = (from: Product) =>
  undoGroups(from).map(({ changes }) => changes.map(({ key }) => key));
const all = (from: Product) => undoPlan(from, undoGroups(from), NOW);
/** 印を除いた中身 */
const bare = (from: Product) => without(from, 'agent', 'editedAt');
const done = <T>(found: T | string): T => {
  if (typeof found === 'string') throw new Error(found);
  return found;
};

describe('1 つずつ戻す', () => {
  it('変えた・足した・消した項目を、それぞれ前に戻し、その項目の印と前の内容だけを外す', () => {
    const edited = write(plain, { model: 'A', price: 100, warranties: [] });
    const one = back(edited, 'model');
    expect(one).toMatchObject({ model: 'HZ-100', price: 100, warranties: [], editedAt: NOW });
    expect(uncheckedItems(one)).toEqual([`warranty:${id(11)}`, 'price']);
    expect(changesToCheck(one).changes.map(({ key }) => key)).toEqual([
      `warranty:${id(11)}`,
      'price',
    ]);
    const two = back(one, 'price');
    expect(two).not.toHaveProperty('price');
    const three = back(two, `warranty:${id(11)}`);
    expect(bare(three)).toEqual(bare(plain));
    expect(uncheckedItems(three)).toEqual([]);
    expect(parseProduct(JSON.stringify(three))).toEqual({ status: 'editable', product: three });
  });

  it('変えたものは、並びの元の所に戻る。消したものは、並びの終わりに戻る', () => {
    const { purchases = [] } = everything;
    const [first, ...rest] = purchases;
    if (!first) throw new Error('no purchase');
    const key = `purchase:${first.id}`;
    const from: Product = { ...supply, purchases };
    const changed = write(from, { purchases: [{ ...first, price: 1 }, ...rest] });
    expect(back(changed, key).purchases).toEqual(purchases);
    expect(back(write(from, { purchases: rest }), key).purchases).toEqual([...rest, first]);
  });

  it('戻した後に、もう 1 度エージェントが変えても、また戻せる', () => {
    const first = back(write(plain, { model: 'A' }), 'model');
    const second = write(first, { model: 'B', note: '係のメモ' }, AT + 5000);
    const again = done(undone(second, second, ['model', 'note'], AT + 6000));
    expect(bare(again)).toEqual(bare(plain));
  });

  it('人が後から直した項目は、印がないので戻さない', () => {
    const edited = write(plain, { model: 'A' });
    expect(undo(edited, 'note')).toBe('linked');
    expect(undo({ ...edited, agent: { ...edited.agent, unchecked: [] } } as Product, 'model')).toBe(
      'linked',
    );
  });
});

describe('戻すことを出さない記録', () => {
  const edited = write(plain, { model: 'A' });
  it('足されたばかり・手放した・消した・この版で読めない', () => {
    expect(undoGroups(addedByAgent(plain, NAME, AT))).toEqual([]);
    for (const each of [
      { ...edited, disposedOn: date('2026-12-01') },
      { ...edited, deletedAt: 1 },
      { ...edited, format: 99 } as unknown as NewerProduct,
    ]) {
      expect(undoGroups(each)).toEqual([]);
      expect(undone(each as Product, each as Product, ['model'], NOW)).toBeTypeOf('string');
    }
  });

  it('前の内容がないか、大きくて残せなかったものには、わけを出す', () => {
    const big = write(plain, { note: 'x' }, AT);
    const lost = {
      ...big,
      agent: { ...big.agent, before: { at: AT, items: [{ key: 'note', lost: true }] } },
    };
    const unknown = {
      ...big,
      agent: without(big.agent as NonNullable<Product['agent']>, 'before'),
    };
    expect(undoGroups(lost as unknown as Product)[0]?.problem).toBe('lost');
    expect(undoGroups(unknown)[0]?.problem).toBe('unknown');
  });

  it('取ってきた説明書は、書類の側で直してもらう', () => {
    const from: Product = { ...plain, manual: { url: 'https://example.com/a.pdf' } } as Product;
    const groups = undoGroups(
      write(from, { manual: { url: 'https://example.com/b.pdf' } } as never),
    );
    expect(groups.every(({ problem }) => problem !== undefined)).toBe(true);
  });
});

describe('一緒に戻す組', () => {
  it('消した支払いと、その金額の記録は 1 つの組で、片方だけは戻せない', () => {
    const edited = write(owned, { payments: [], history: [] });
    const has = (keys: string[], item: string) => keys.some((key) => key.startsWith(`${item}:`));
    const group = keysIn(edited).find((keys) => has(keys, 'payment') && has(keys, 'history'));
    expect(group).toBeDefined();
    expect(undo(edited, group?.[0] ?? '')).toBe('linked');
  });

  it('持ち分と、その売買を一緒に変えたら、まとめて戻す。売買だけなら 1 件ずつ', () => {
    const lotId = careIdOf(1);
    const buy = (from: Product, number: number) =>
      done(
        addTrade(
          from,
          {
            id: careIdOf(number),
            lotId,
            on: date('2026-12-01'),
            kind: 'buy',
            quantity: 10,
            price: 3000,
          },
          AT,
        ),
      );
    const two = write(stock, buy(buy(stock, 91), 92));
    expect(keysIn(two)).toEqual([[`trade:${careIdOf(91)}`], [`trade:${careIdOf(92)}`]]);
    const one = back(two, `trade:${careIdOf(91)}`);
    expect(one.trades?.map(({ id: found }) => found)).toEqual([careIdOf(92)]);

    const lots = stock.lots?.map((lot) => (lot.id === lotId ? { ...lot, quantity: 1 } : lot));
    const both = write(stock, { ...buy(stock, 91), lots: lots ?? [] });
    expect(keysIn(both)).toEqual([[`lot:${lotId}`, `trade:${careIdOf(91)}`]]);
    expect(bare(back(both, `lot:${lotId}`, `trade:${careIdOf(91)}`))).toEqual(bare(stock));
  });

  it('金の精錬分割は、分けた残りと一緒に戻す', () => {
    const lot = gold.lots?.[0];
    const split = done(
      splitLot(
        gold,
        { id: lot?.id ?? '', count: 1, weight: 100, into: 10, on: date('2026-12-01') },
        AT,
      ),
    );
    const edited = write(gold, split);
    expect(keysIn(edited)).toHaveLength(1);
    expect(bare(back(edited, ...keysIn(edited).flat()))).toEqual(bare(gold));
  });

  it('種類と、その単位で入れた値段は一緒に戻す。人が新しい種類で入れた値段があれば戻さない', () => {
    const from: Product = { ...without(stock, 'lots', 'quotes'), asset: { type: 'stock-jp' } };
    const edited = write(from, { asset: { type: 'fund' } });
    expect(bare(back(edited, 'asset'))).toEqual(bare(from));
    const priced: Product = {
      ...edited,
      quotes: [{ on: date('2026-12-01'), price: 10_000, checkedAt: 1 }],
    };
    expect(undo(priced, 'asset')).toBe('unit');
  });
});

describe('持ち分・売買・分割の数', () => {
  const lotId = careIdOf(1);
  const lots = (quantity: number) =>
    (stock.lots ?? []).map((lot) => (lot.id === lotId ? { ...lot, quantity } : lot));
  const trade = (kind: 'buy' | 'sell', quantity: number, number = 91) =>
    ({
      ...{ id: careIdOf(number), lotId, on: date('2026-12-01'), kind, quantity },
      price: 3000,
    }) as const;

  it('エージェントが売買を足した後に人が持ち分を直していたら、戻さない', () => {
    const edited = write(stock, done(addTrade(stock, trade('buy', 10), AT)));
    const fixed = { ...edited, lots: lots(1010) };
    expect(undoGroups(fixed)[0]?.problem).toBe('moved');
    expect(undo(fixed, `trade:${careIdOf(91)}`)).toBe('moved');
  });

  it('足された買いの分を人が売っていたら、戻さない', () => {
    const few: Product = { ...stock, lots: lots(5) };
    const edited = write(few, done(addTrade(few, trade('buy', 10), AT)));
    const sold = done(addTrade(edited, trade('sell', 12, 92), NOW));
    expect(undo(sold, `trade:${careIdOf(91)}`)).toBe('moved');
  });

  it('前の版が残した、印のない前の内容は、数を戻さない', () => {
    const edited = write(stock, { lots: lots(1) });
    const { before } = edited.agent as unknown as { before: { at: number; items: object[] } };
    const items = before.items.map((item) => without(item as { basis?: string }, 'basis'));
    const old = { ...edited, agent: { ...edited.agent, before: { ...before, items } } };
    expect(undoGroups(old as unknown as Product)[0]?.problem).toBe('moved');
  });

  it('消えている間に分割が当たった持ち分は、分割の前の数には戻さない', () => {
    const today = date('2026-12-01');
    const planned = done(
      addStockSplit(stock, { on: date('2026-12-20'), from: 1, to: 2 }, { today, now: 1 }),
    );
    const edited = write(planned, { lots: lots(1).filter((lot) => lot.id !== lotId) });
    expect(back(edited, `lot:${lotId}`).lots).toHaveLength(2);
    const due = writtenDueSplits(edited, edited, date('2026-12-28'));
    expect(undo(due, `lot:${lotId}`)).toBe('moved');
  });

  it('足された分割を戻すと、数と配当の予定も当てる前に戻る', () => {
    const today = date('2026-12-28');
    const split = done(
      addStockSplit(
        stock,
        { on: date('2026-12-01'), from: 1, to: 5 },
        { today, now: AT, shown: stock },
      ),
    );
    const edited = write(stock, split);
    const keys = all(edited);
    expect(keys.left).toEqual([]);
    const restored = back(edited, ...keysOfGroups(keys.groups));
    expect(restored.dividends).toEqual(stock.dividends);
    for (const lot of stock.lots ?? []) {
      expect(heldLot(restored, lot).quantity).toBe(heldLot(stock, lot).quantity);
    }
  });
});

describe('残高と値段', () => {
  it('MMF の払った額と残高は一緒に戻り、書き換えられた残高は元の額になる', () => {
    for (const from of [mmf, cash]) {
      const [first] = from.balances ?? [];
      if (!first) throw new Error('no balance');
      const edited = write(from, {
        balances: (from.balances ?? []).map((each) =>
          each.on === first.on ? { ...each, amount: each.amount + 1, checkedAt: AT } : each,
        ),
      });
      const { groups, left } = all(edited);
      expect(left).toEqual([]);
      if (groups.length === 0) continue;
      const restored = back(edited, ...keysOfGroups(groups));
      expect(restored.balances?.find(({ on }) => on === first.on)?.amount).toBe(first.amount);
    }
  });

  it('値段の記録にある値段を戻すと、画面に見える値段も前のものになる', () => {
    const on = date('2026-12-01');
    const from: Product = { ...stock, quotes: [{ on, price: 2500, checkedAt: 1 }] };
    const quote = { on, price: 250_000, checkedAt: AT };
    const sheet = withSheetPrices(
      newPriceSheet(2026, AT),
      [{ id: id(1), unit: 'jpy 1', quote, asks: true }],
      { name: NAME },
      AT,
    );
    if (!sheet) throw new Error('no sheet');
    const shown = withSheets(from, [id(1)], [sheet]);
    expect(uncheckedItems(shown)).toContain(`ask:quote:${on}`);
    const plan = all(shown);
    expect(plan.left).toEqual([]);
    const raw = done(undone(from, shown, keysOfGroups(plan.groups), NOW));
    expect(raw.quotes?.[0]).toEqual({ on, price: 2500, checkedAt: AT + 1 });
    const seen = withSheets(raw, [id(1)], [sheet]);
    expect(seen.quotes).toEqual(raw.quotes);
    expect(uncheckedItems(seen)).toEqual([]);
  });
});

describe('まとめて戻す', () => {
  it('戻せないものは、わけと一緒に残し、ほかは戻す', () => {
    const edited = write(plain, { model: 'A', note: 'B' });
    const items = [
      { key: 'model', value: 'HZ-100' },
      { key: 'note', lost: true },
    ];
    const crafted = {
      ...edited,
      agent: { ...edited.agent, before: { at: AT, items } },
    } as unknown as Product;
    const plan = all(crafted);
    expect(keysOfGroups(plan.groups)).toEqual(['model']);
    expect(plan.left).toMatchObject([{ problem: 'lost', changes: [{ key: 'note' }] }]);
  });

  it('戻せないものがなければ、すべて戻る', () => {
    const edited = write(supply, { purchases: [] });
    const plan = all(edited);
    expect(plan.left).toEqual([]);
    expect(bare(back(edited, ...keysOfGroups(plan.groups)))).toEqual(bare(supply));
  });

  it('確かめていない項目がどれだけあっても、試す回数は決まっている', () => {
    const many: Product = {
      ...plain,
      history: Array.from({ length: 60 }, (_, index) => ({
        ...{ id: id(1000 + index), on: date('2026-01-01') },
        ...{ amount: index + 1, name: `支払い${String(index)}` },
      })),
      purchases: [],
    };
    const edited = write({ ...many, history: [] }, many);
    const plan = all(edited);
    expect(plan.groups.length + plan.left.length).toBe(undoGroups(edited).length);
  });
});

describe('細工された前の内容', () => {
  const crafted = (
    items: readonly object[],
    keys = items.map((item) => (item as { key: string }).key),
  ) =>
    ({
      ...write(plain, { model: 'A' }),
      agent: { name: NAME, at: AT, action: 'edited', unchecked: keys, before: { at: AT, items } },
    }) as unknown as Product;
  it.each([
    ['違う型', [{ key: 'model', value: { a: 1 } }]],
    ['種類に合わない項目', [{ key: 'asset', value: { type: 'stock-jp' } }]],
    [
      '見えない所へのリンク',
      [{ key: `link:${id(5)}`, value: { id: id(5), url: 'javascript:alert(1)' } }],
    ],
    ['違う ID', [{ key: `warranty:${id(11)}`, value: { id: id(12), type: 'maker', months: 1 } }]],
    ['大きな値', [{ key: 'note', value: 'あ'.repeat(3000) }]],
    [
      'ない期限につながる支払い',
      [{ key: `payment:${id(51)}`, value: { id: id(51), name: 'x', deadlineId: id(99) } }],
    ],
  ])('%sは書き戻さない', (_, items) => {
    const record = crafted(items);
    expect(undo(record, ...items.map(({ key }) => key))).toBeTypeOf('string');
    expect(all(record).groups).toEqual([]);
  });
});

describe('2 台で同時に', () => {
  const edited = write(owned, {
    ...{ model: 'A', warranties: [] },
    care: owned.care?.map((each) => ({ ...each, name: '別の名前' })) ?? [],
  });
  const merged = (mine: Product, theirs: Product) => mergeProducts({ base: edited, mine, theirs });
  const whole = (now: number) =>
    done(
      undone(edited, edited, keysOfGroups(undoPlan(edited, undoGroups(edited), now).groups), now),
    );

  it('両方で戻しても、選んでもらわずに同じ中身になる', () => {
    const found = merged(whole(NOW), whole(NOW + 5000));
    if (found.status !== 'merged') throw new Error(JSON.stringify(found));
    expect(bare(found.product)).toEqual(bare(whole(NOW)));
  });

  it('資産も、両方で戻して重ならない', () => {
    const from = write(stock, {
      lots: (stock.lots ?? []).map((lot) => ({ ...lot, quantity: 1 })),
      dividends: [],
    });
    const plan = keysOfGroups(all(from).groups);
    const [mine, theirs] = [NOW, NOW + 9000].map((now) => done(undone(from, from, plan, now)));
    const found = mergeProducts({ base: from, mine: mine as Product, theirs: theirs as Product });
    expect(found.status).toBe('merged');
  });

  it('1 台で戻し、もう 1 台で「合っています」を押したら、戻した中身になる', () => {
    const from = write(plain, { model: 'A' });
    const found = mergeProducts({
      ...{ base: from, mine: back(from, 'model') },
      theirs: { ...markChecked(from), editedAt: NOW + 1 },
    });
    if (found.status !== 'merged') throw new Error(found.status);
    expect(found.product.model).toBe('HZ-100');
    expect(uncheckedItems(found.product)).toEqual([]);
  });
});

it('書類のファイルには触らない', () => {
  const withFile: Product = { ...plain, documents: [document] };
  const edited = write(withFile, { model: 'A' });
  expect(back(edited, 'model').documents).toEqual(withFile.documents);
});
