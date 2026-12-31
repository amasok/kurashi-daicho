// 前の内容 (docs/assets.md) を壊しにいく。大きさの境目、細工した形、前の版との混ざり。中身は架空のもの
import { describe, expect, it } from 'vitest';
import { changesToCheck, withBeforeId } from './agent-before.ts';
import {
  addedByAgent,
  deletedByAgent,
  editedByAgent,
  markChecked,
  markSeen,
} from './agent-mark.ts';
import type { CalendarDate } from './calendar-date.ts';
import { mergeProducts } from './merge.ts';
import { newPriceSheet, withSheetPrices, withSheets } from './price-sheet.ts';
import { MAX_LIVE_RECORD_BYTES, parseProduct, type Product } from './product.ts';
import { fittedRecord, sealedBytes, sized } from './record-input.ts';
import { careIdOf, id, product, without } from './test-support.ts';

const NAME = '架空のお手伝いさん';
const plain: Product = { ...product, documents: [], note: '人のメモ' };
const write = (from: Product, change: Partial<Product>, at: number) =>
  editedByAgent(from, { ...from, ...change }, NAME, at);
const car: Product = {
  ...plain,
  kind: 'car',
  fuel: Array.from({ length: 40 }, (_, index) => ({
    ...{ id: careIdOf(100 + index), on: `2025-01-${String((index % 28) + 1).padStart(2, '0')}` },
    ...{ price: 5000 + index, quantity: 30 },
  })) as never,
};
/** 知らない項目で、記録を `bytes` の大きさにする */
const padded = (from: Product, bytes: number) =>
  ({ ...from, later: 'z'.repeat(bytes - sealedBytes({ ...from, later: '' })) }) as Product;
const stripped = (from: Product): Product =>
  ({ ...from, agent: without(from.agent as never, 'before' as never) }) as unknown as Product;

describe('大きさの境目', () => {
  const edited = write(car, { note: 'い'.repeat(100), model: 'A', price: 1 }, 2000);
  const extra = sealedBytes(edited) - sealedBytes(stripped(edited));

  it('前の内容があっても、なくても、まとめる給油は同じで、断る所も同じ', () => {
    expect(extra).toBeGreaterThan(100);
    const bare = stripped(edited);
    const room = MAX_LIVE_RECORD_BYTES - sealedBytes(bare);
    expect(room).toBeGreaterThan(0);
    const differs: number[] = [];
    // 前の内容なしの記録が、上限の前後になる所を 1 バイトずつ
    for (let over = -extra - 5; over <= 300; over += 1) {
      const target = MAX_LIVE_RECORD_BYTES + over;
      const without_ = padded(bare, target);
      const with_ = { ...without_, agent: edited.agent } as Product;
      const [a, b] = [fittedRecord(without_), fittedRecord(with_)];
      const [savedA, savedB] = [sized(car, without_), sized(car, with_)];
      const isSame =
        a.fuel?.length === b.fuel?.length && (savedA === 'too-large') === (savedB === 'too-large');
      if (!isSame || (savedB !== 'too-large' && sealedBytes(savedB) > MAX_LIVE_RECORD_BYTES)) {
        differs.push(over);
      }
    }
    expect(differs).toEqual([]);
  });

  it('空けておく大きさがあっても、同じ', () => {
    const bare = stripped(edited);
    for (const over of [-600, -513, -512, -511, -400, 0, 50]) {
      const without_ = padded(bare, MAX_LIVE_RECORD_BYTES + over);
      const with_ = { ...without_, agent: edited.agent } as Product;
      expect(fittedRecord(with_, 512).fuel).toEqual(fittedRecord(without_, 512).fuel);
    }
  });

  it('上限ぎりぎりの記録を消しても、前の内容で 100 バイト以上は増えない', () => {
    const added = addedByAgent(plain, '別の架空の係', 1000);
    for (const from of [edited, added]) {
      const full = padded(from, MAX_LIVE_RECORD_BYTES);
      const gone = deletedByAgent(full, NAME, 1_700_000_000_000);
      expect(sealedBytes(gone) - sealedBytes(full)).toBeLessThan(100);
    }
  });

  it('上限ぎりぎりでも、「合っています」で小さくなる', () => {
    const full = padded(edited, MAX_LIVE_RECORD_BYTES);
    for (const confirm of [markSeen, markChecked]) {
      const after = confirm(full);
      expect(after.agent).not.toHaveProperty('before');
      expect(sized(full, after)).not.toBe('too-large');
    }
  });
});

describe('細工した形', () => {
  const marked = (unchecked: string[], items: unknown[]) =>
    ({
      ...plain,
      agent: { name: NAME, at: 5, action: 'edited', unchecked, before: { at: 5, items } },
    }) as unknown as Product;
  const KEYS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'quote:', 'plan:x'];

  it.each(KEYS)('知らない名前 %s があっても、落ちない', (key) => {
    const made = marked(
      [key, 'model'],
      [
        { key, value: 1 },
        { key: 'model', value: 'まえ' },
      ],
    );
    const text = JSON.stringify(made);
    expect(parseProduct(text).status).toBe('editable');
    expect(() => changesToCheck(made)).not.toThrow();
    expect(() => write(made, { model: 'C' }, 9)).not.toThrow();
    expect(() => markChecked(made)).not.toThrow();
    expect(() => fittedRecord(padded(made, MAX_LIVE_RECORD_BYTES + 10))).not.toThrow();
    expect(() => mergeProducts({ base: made, mine: made, theirs: plain })).not.toThrow();
  });

  it('値の中の __proto__ は、何も汚さず、「前」に出さない形にもならない', () => {
    const value = JSON.parse('{"how":"sold","__proto__":{"polluted":1}}') as unknown;
    const made = marked(['disposal'], [{ key: 'disposal', value }]);
    changesToCheck(made);
    write(made, { model: 'C' }, 9);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('同じ名前が重なった大きい前の内容は、次に書くと 4 KiB に収まる', () => {
    const items = Array.from({ length: 2000 }, () => ({ key: 'model', value: 'x'.repeat(5) }));
    const after = write(marked(['model'], items), { price: 1 }, 9);
    expect(JSON.stringify(after.agent?.before).length).toBeLessThan(4096);
  });

  it.each([
    ['items がない', { at: 5 }],
    ['items が文字', { at: 5, items: 'x' }],
    ['中に null と配列', { at: 5, items: [null, [], 1, { key: 3 }] }],
    ['文字', 'x'],
    ['配列', []],
    ['深い', JSON.parse(`${'{"a":'.repeat(20)}1${'}'.repeat(20)}`) as unknown],
  ])('before が%sでも、落ちない', (_label, before) => {
    const made = {
      ...plain,
      agent: { name: NAME, at: 5, action: 'edited', unchecked: ['model'], before },
    } as unknown as Product;
    expect(changesToCheck(made).changes).toMatchObject([{ status: 'unknown' }]);
    const next = write(made, { note: '次' }, 9);
    expect(parseProduct(JSON.stringify(next)).status).toBe('editable');
    expect(() => mergeProducts({ base: null, mine: made, theirs: next })).not.toThrow();
  });
});

describe('前の版と混ざる', () => {
  const base = write(plain, { model: 'A' }, 2000);
  /** 前の版の画面の「合っています」 */
  const oldConfirmed = {
    ...base,
    editedAt: 2500,
    agent: { ...base.agent, unchecked: [] },
  } as unknown as Product;
  const merged = (mine: Product, theirs: Product) => {
    const result = mergeProducts({ base, mine, theirs });
    if (result.status !== 'merged') throw new Error(result.status);
    return result.product;
  };

  it.each([false, true])('前の版で確かめた端末と、後の書き換えをまとめる (%s)', (swapped) => {
    const again = write(base, { model: 'B' }, 3000);
    const result = swapped ? merged(again, oldConfirmed) : merged(oldConfirmed, again);
    expect(changesToCheck(result).changes).toEqual([
      { key: 'model', status: 'changed', before: 'A', now: 'B' },
    ]);
  });

  it.each([false, true])('前の版で確かめた後、別の項目だけが書かれた (%s)', (swapped) => {
    const other = write(base, { note: '別' }, 3000);
    const result = swapped ? merged(other, oldConfirmed) : merged(oldConfirmed, other);
    expect(changesToCheck(result).changes).toEqual([
      { key: 'note', status: 'changed', before: '人のメモ', now: '別' },
    ]);
  });
});

describe('2 台で、どちらも確かめてから書き換えた', () => {
  const base = write(plain, { model: 'A' }, 2000);
  /** 確かめて、人が直して、エージェントがまた書き換える */
  const again = (value: string, at: number) =>
    write({ ...markSeen(base), model: value }, { model: `${value}の後` }, at);

  it.each([false, true])('後で書いた側の、確かめた内容を前にする (%s)', (swapped) => {
    const [early, late] = [again('先', 3000), again('後', 4000)];
    const result = mergeProducts({
      base,
      ...(swapped ? { mine: late, theirs: early } : { mine: early, theirs: late }),
    });
    if (result.status === 'merged') {
      expect(changesToCheck(result.product).changes).toMatchObject([{ before: '後' }]);
    } else {
      // 型番が食い違うので、人に選んでもらう
      expect(result.status).toBe('conflicted');
    }
  });

  it.each([false, true])('別の項目の書き換えが後でも、同じ (%s)', (swapped) => {
    const note = (value: string, at: number) =>
      write({ ...markSeen(base), note: value }, { note: 'どちらも同じ' }, at);
    const [early, late] = [note('先のメモ', 3000), note('後のメモ', 4000)];
    const result = mergeProducts({
      base,
      ...(swapped ? { mine: late, theirs: early } : { mine: early, theirs: late }),
    });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(changesToCheck(result.product).changes).toMatchObject([
      { key: 'note', before: '後のメモ' },
    ]);
  });
});

describe('値段の記録と株式分割との重なり', () => {
  it('前の版で確かめた後に、まとめて入れた値段が来ても、残っていた古い値段を「前」にしない', () => {
    const on = '2026-12-25' as CalendarDate;
    const stock: Product = {
      ...without(plain, 'maker', 'model', 'purchasedOn', 'note'),
      ...{ kind: 'asset', warranties: [], asset: { type: 'stock-jp' } },
      quotes: [{ on, price: 100, checkedAt: 1 }],
    };
    const written = write(stock, { quotes: [{ on, price: 110, checkedAt: 2000 }] }, 2000);
    // 前の版の画面の「合っています」は、印だけを外す
    const confirmed = {
      ...written,
      agent: { ...written.agent, unchecked: [`quote:${on}`] },
    } as Product;
    const sheet = withSheetPrices(
      newPriceSheet(2026, 5000),
      [{ id: id(1), unit: 'jpy 1', quote: { on, price: 300, checkedAt: 5000 }, asks: true }],
      { name: NAME },
      5000,
    );
    if (!sheet) throw new Error('入らない');
    const shown = withSheets(confirmed, [id(1)], [sheet]);
    expect(changesToCheck(shown).changes).toMatchObject([
      { key: `quote:${on}`, before: { price: 110 }, now: { price: 300 } },
    ]);
  });

  it('分割の日が変わって ID が替わっても、前の内容がついていく', () => {
    const split = { id: careIdOf(7), on: '2026-12-01', from: 1, to: 2 };
    const stock = {
      ...without(plain, 'maker', 'model', 'purchasedOn', 'note'),
      ...{ kind: 'asset', warranties: [], asset: { type: 'stock-jp' }, stockSplits: [split] },
    } as unknown as Product;
    const written = write(stock, { stockSplits: [{ ...split, to: 3 }] as never }, 2000);
    const next = careIdOf(8);
    const agent = written.agent;
    if (!agent) throw new Error('印がない');
    const moved = {
      ...written,
      stockSplits: [{ ...split, id: next, on: '2026-12-02', to: 3 }],
      agent: withBeforeId(
        { ...agent, unchecked: [`stockSplit:${next}`] },
        ...(['stockSplit', split.id, next] as const),
      ),
    } as unknown as Product;
    expect(changesToCheck(moved).changes).toMatchObject([
      { key: `stockSplit:${next}`, status: 'changed', before: { id: next, to: 2 } },
    ]);
  });
});
