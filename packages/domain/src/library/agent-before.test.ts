// エージェントが書き換える前の内容 (docs/assets.md の「前の内容」)。製品は架空のもの
import { describe, expect, it } from 'vitest';
import {
  changesToCheck,
  type ItemChange,
  MAX_BEFORE_BYTES,
  withLessBefore,
} from './agent-before.ts';
import {
  addedByAgent,
  deletedByAgent,
  editedByAgent,
  markChecked,
  markItemChecked,
  markSeen,
} from './agent-mark.ts';
import type { CalendarDate } from './calendar-date.ts';
import { jsonBytes } from './json-bytes.ts';
import { mergeProducts } from './merge.ts';
import { newPriceSheet, withSheetPrices, withSheets, withShownQuotes } from './price-sheet.ts';
import { MAX_LIVE_RECORD_BYTES, parseProduct, type Product } from './product.ts';
import { fittedRecord, sealedBytes, sized } from './record-input.ts';
import { careIdOf, date, id, product, without } from './test-support.ts';

const NAME = '架空のお手伝いさん';
const plain: Product = { ...product, documents: [], note: '人のメモ' };
const write = (from: Product, change: Partial<Product>, at: number) =>
  editedByAgent(from, { ...from, ...change }, NAME, at);
const changeOf = (from: Product, key: string): ItemChange | undefined =>
  changesToCheck(from).changes.find((change) => change.key === key);
const stock: Product = {
  ...without(plain, 'maker', 'model', 'purchasedOn', 'note'),
  ...{ kind: 'asset', warranties: [] },
  asset: { type: 'stock-jp' },
  lots: [{ id: careIdOf(1), holder: 'はると', quantity: 100, cost: 2000 }],
  dividends: [{ id: careIdOf(2), amount: 50, month: 3, checkedAt: 1 }],
};

describe('前の内容', () => {
  it('何度書き換えても、最後に人が確かめた内容だけを持つ', () => {
    const once = write(plain, { model: 'A' }, 2000);
    const twice = write(once, { model: 'B', price: 100 }, 3000);
    expect(changesToCheck(twice)).toEqual({
      isNew: false,
      changes: [
        { key: 'model', status: 'changed', before: 'HZ-100', now: 'B' },
        { key: 'price', status: 'added', now: 100 },
      ],
    });
    expect(JSON.stringify(twice)).not.toContain('"A"');
    expect(parseProduct(JSON.stringify(twice)).status).toBe('editable');
  });

  it('元に戻すと、変わっていないとする。消したものは、前の内容が残る', () => {
    const back = write(write(plain, { model: 'A' }, 2000), { model: 'HZ-100' }, 3000);
    expect(changeOf(back, 'model')?.status).toBe('same');
    const gone = write(plain, { warranties: [] }, 2000);
    expect(changeOf(gone, `warranty:${id(11)}`)).toMatchObject({
      status: 'removed',
      before: plain.warranties[0],
    });
    const none = write(write(plain, { price: 1 }, 2000), { price: undefined } as never, 3000);
    expect(changeOf(none, 'price')?.status).toBe('same');
  });

  it('人が確かめるか直すと消える。直した後にまた書き換えられたら、直した内容が前になる', () => {
    const both = write(plain, { model: 'A', note: '新しいメモ' }, 2000);
    expect(markSeen(both).agent).not.toHaveProperty('before');
    expect(markChecked(both).agent).not.toHaveProperty('before');
    const fixed = { ...markItemChecked(both, 'model'), model: '人の型番' };
    expect(JSON.stringify(fixed)).not.toContain('HZ-100');
    expect(changeOf(fixed, 'note')?.before).toBe('人のメモ');
    expect(changeOf(write(fixed, { model: 'C' }, 3000), 'model')?.before).toBe('人の型番');
  });

  it('足されたばかりの記録を直しても、残っていないとは言わない', () => {
    const added = addedByAgent(plain, NAME, 2000);
    expect(added.agent).not.toHaveProperty('before');
    const edited = write(added, { model: 'A', price: 1 }, 3000);
    expect(changesToCheck(edited).isNew).toBe(true);
    expect(changeOf(edited, 'model')?.status).toBe('unknown');
    expect(changeOf(edited, 'price')?.status).toBe('added');
    expect(changesToCheck(write(edited, { price: 2 }, 4000)).isNew).toBe(true);
  });

  it('消して戻しても残る', () => {
    const edited = write(plain, { model: 'A' }, 2000);
    const back = without(deletedByAgent(edited, NAME, 3000), 'deletedAt') as Product;
    expect(changeOf(back, 'model')?.before).toBe('HZ-100');
  });

  it('「資産の更新」が書く会社のことは、前の内容に残さず、変わったことにしない', () => {
    const asset = { type: 'stock-jp', sector: '前の業種', payoutRatio: 10 } as const;
    const before = { ...stock, asset };
    const mine = write(before, { asset: { ...asset, sector: '新しい業種' } }, 2000);
    const profile = { text: '架空の会社', on: date('2026-12-25') };
    const after = { ...mine, asset: { ...asset, sector: '新しい業種', payoutRatio: 20, profile } };
    const routine = editedByAgent(mine, after, NAME, 3000, undefined, [], ['asset']);
    expect(changeOf(routine, 'asset')?.before).toEqual({ ...asset, payoutRatio: 20, profile });
  });
});

describe('古い内容を、前として見せない', () => {
  const edited = write(plain, { model: 'A' }, 2000);
  /** 前の版の画面: 印だけを空にする */
  const oldConfirmed = {
    ...edited,
    editedAt: 2500,
    agent: { ...edited.agent, unchecked: [] },
  } as unknown as Product;

  it('前の版の画面が印だけを外した後の書き換えは、そのときの内容を前にする', () => {
    expect(changesToCheck(oldConfirmed).changes).toEqual([]);
    const again = write(oldConfirmed, { model: 'B' }, 3000);
    expect(changeOf(again, 'model')?.before).toBe('A');
    expect(JSON.stringify(write(oldConfirmed, { price: 1 }, 3000))).not.toContain('HZ-100');
  });

  it('その後に前の版の Worker が印を付けたら、残っていないとする', () => {
    const old = {
      ...{ ...oldConfirmed, model: 'B' },
      agent: { ...oldConfirmed.agent, at: 3000, unchecked: ['model'] },
    } as Product;
    expect(changeOf(old, 'model')?.status).toBe('unknown');
  });

  it.each([
    ['型の違う値', [{ key: 'model', value: { any: 1 } }]],
    ['別の ID の値', [{ key: 'model', value: 5 }]],
    ['重なった形', { key: 'model' }],
    ['空', null],
  ])('細工した形 (%s) でも、記録は読めて、落ちない', (_label, items) => {
    const made = {
      ...edited,
      agent: { ...edited.agent, before: { at: 2000, items } },
    } as unknown as Product;
    expect(parseProduct(JSON.stringify(made)).status).toBe('editable');
    expect(['lost', 'unknown']).toContain(changeOf(made, 'model')?.status);
    expect(() => write(made, { model: 'C' }, 3000)).not.toThrow();
    expect(() => mergeProducts({ base: null, mine: made, theirs: made })).not.toThrow();
  });

  it('深い入れ子の値は残さず、記録を読めなくしない', () => {
    let deep: unknown = 1;
    for (let depth = 0; depth < 28; depth += 1) deep = { deep };
    const from = { ...plain, disposal: { how: 'sold', deep } } as unknown as Product;
    expect(parseProduct(JSON.stringify(from)).status).toBe('editable');
    const after = editedByAgent(from, without(from, 'disposal'), NAME, 2000);
    expect(parseProduct(JSON.stringify(after)).status).toBe('editable');
    expect(changeOf(after, 'disposal')?.status).toBe('lost');
  });

  it('通貨を替えたら、前の通貨の額を、いまの通貨で読まない', () => {
    const lots = [{ id: careIdOf(1), quantity: 100, cost: 3000 }];
    const mine = write({ ...stock, asset: { type: 'stock-foreign' } }, { lots }, 2000);
    expect(changeOf(mine, `lot:${careIdOf(1)}`)).toMatchObject({ status: 'changed' });
    const dollars = {
      ...markItemChecked(mine, 'asset'),
      ...{ format: 2 as const, asset: { type: 'stock-foreign', currency: 'usd' as const } },
    };
    expect(changeOf(dollars, `lot:${careIdOf(1)}`)?.status).toBe('lost');
    // エージェントが両方を替えたときは、前の銘柄のことで読む
    const both = write(
      { ...stock, asset: { type: 'stock-foreign' } },
      { lots, format: 2, asset: { type: 'stock-foreign', currency: 'usd' } },
      2000,
    );
    expect(changeOf(both, `lot:${careIdOf(1)}`)?.asset).toEqual({ type: 'stock-foreign' });
  });

  it('ナンバーと車台番号は、前の内容にも写さない', () => {
    const car: Product = { ...plain, kind: 'car', vehicleNumbers: { plate: '架空 300' } };
    const after = editedByAgent(car, without(car, 'vehicleNumbers'), NAME, 2000);
    expect(JSON.stringify(after)).not.toContain('架空 300');
  });
});

describe('値段', () => {
  const ON = '2026-12-25' as CalendarDate;
  const quote = `quote:${ON}`;
  const priced: Product = { ...stock, quotes: [{ on: ON, price: 100, checkedAt: 1 }] };
  const quotes = [{ on: ON, price: 110, checkedAt: 2000 }];

  it('いつもの更新では残さない。人の値段の書き換えだけを残す', () => {
    const routine = write(
      { ...priced, agent: { name: NAME, at: 1, action: 'edited', unchecked: [quote] } },
      { quotes },
      2000,
    );
    expect(routine.agent).not.toHaveProperty('before');
    expect(changeOf(write(priced, { quotes }, 2000), quote)).toMatchObject({
      status: 'changed',
      before: { price: 100 },
      now: { price: 110 },
    });
  });

  it('まとめて入れた値段でも、見せるときに前の値段が分かり、写すと残る', () => {
    const sheet = withSheetPrices(
      newPriceSheet(2026, 5000),
      [{ id: id(1), unit: 'jpy 1', quote: { on: ON, price: 300, checkedAt: 5000 }, asks: true }],
      { name: NAME },
      5000,
    );
    if (!sheet) throw new Error('入らない');
    const edited = write(priced, { dividends: [] }, 2000);
    const shown = withSheets(edited, [id(1)], [sheet]);
    expect(changeOf(shown, quote)).toMatchObject({ before: { price: 100 }, now: { price: 300 } });
    expect(changeOf(shown, `dividend:${careIdOf(2)}`)?.status).toBe('removed');
    expect(changeOf(withShownQuotes(edited, shown), quote)?.before).toMatchObject({ price: 100 });
  });
});

describe('大きさ', () => {
  const bytesOf = ({ agent }: Product) => (agent?.before ? jsonBytes(agent.before) : 0);
  const long = 'あ'.repeat(1300);

  it('大きいものから捨てて、捨てたことを書く', () => {
    const from = { ...plain, note: long, cancellation: { note: 'い'.repeat(200) } };
    const after = write(from, { note: 'x', cancellation: { note: 'y' }, model: 'A' }, 2000);
    expect(bytesOf(after)).toBeLessThanOrEqual(MAX_BEFORE_BYTES);
    expect(changeOf(after, 'note')?.status).toBe('lost');
    expect(changeOf(after, 'cancellation')?.status).toBe('changed');
    expect(changeOf(after, 'model')?.status).toBe('changed');
  });

  it('項目の名前だけで超えるなら、すべて捨てる。前はなかったものと取り違えない', () => {
    const links = Array.from({ length: 200 }, (_, index) => ({
      ...({ id: id(1000 + index), type: 'other', url: 'https://example.com/a' } as const),
      name: `控え ${String(index)}`,
    }));
    const after = write({ ...plain, links }, { links: [] }, 2000);
    expect(after.agent?.before).toEqual({ at: 2000, lost: true, items: [] });
    expect(changeOf(after, `link:${id(1000)}`)?.status).toBe('lost');
    const later = write(after, { model: 'A' }, 3000);
    expect(changeOf(later, `link:${id(1000)}`)?.status).toBe('lost');
    expect(changeOf(later, 'model')?.before).toBe('HZ-100');
  });

  it('記録が上限を超えるなら、前の内容を捨てて、本体を残す', () => {
    const from = { ...plain, note: 'う'.repeat(1000) };
    const edited = write(from, { note: 'x', model: 'A' }, 2000);
    const room = MAX_LIVE_RECORD_BYTES - sealedBytes(edited);
    const fill = (extra: number) =>
      ({ ...edited, later: 'z'.repeat(room - '"later":"",'.length + extra) }) as Product;
    expect(fittedRecord(fill(0)).agent).toEqual(edited.agent);
    const less = fittedRecord(fill(1));
    expect(changeOf(less, 'note')?.status).toBe('lost');
    expect(changeOf(less, 'model')?.before).toBe('HZ-100');
    expect(sealedBytes(less)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    const none = sized(from, fill(bytesOf(edited)));
    if (none === 'too-large') throw new Error('保存できない');
    expect(sealedBytes(none)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    expect(none.agent?.unchecked).toEqual(edited.agent?.unchecked);
  });
});

describe('2 台のまとめ', () => {
  const base = write(plain, { model: 'A', price: 1 }, 2000);
  const merge = (mine: Product, theirs: Product, from: Product | null = base) => {
    const merged = mergeProducts({ base: from, mine, theirs });
    if (merged.status !== 'merged') throw new Error(merged.status);
    return merged.product;
  };

  it.each([false, true])('片方が確かめた後の書き換えは、確かめた内容を前にする', (isSwapped) => {
    const confirmed = { ...markSeen(base), editedAt: 2500 };
    const again = write(base, { model: 'B' }, 3000);
    const merged = isSwapped ? merge(again, confirmed) : merge(confirmed, again);
    expect(changesToCheck(merged).changes).toEqual([
      { key: 'model', status: 'changed', before: 'A', now: 'B' },
    ]);
  });

  it('ほかの項目を直しただけなら、どちらの前の内容も残る', () => {
    const mine = { ...base, nickname: '台所', editedAt: 2500 };
    const merged = merge(mine, write(base, { note: '別' }, 3000));
    expect(changeOf(merged, 'model')?.before).toBe('HZ-100');
    expect(changeOf(merged, 'price')?.status).toBe('added');
    expect(changeOf(merged, 'note')?.before).toBe('人のメモ');
  });

  it('片方だけが大きさのために捨てていたら、残っているほうを使う', () => {
    const less = withLessBefore(base, 60);
    expect(changeOf(less, 'model')?.status).not.toBe('changed');
    const mine = { ...less, nickname: '台所', editedAt: 2500 };
    expect(changeOf(merge(mine, base), 'model')?.before).toBe('HZ-100');
    expect(changeOf(merge(base, mine), 'model')?.before).toBe('HZ-100');
  });

  it('消した記録でも、前の内容のせいで送れなくならない', () => {
    const from = { ...plain, note: 'う'.repeat(1200) };
    const edited = write(from, { note: 'x' }, 2000);
    const later = 'z'.repeat(MAX_LIVE_RECORD_BYTES - sealedBytes(edited));
    const deleted = { ...edited, deletedAt: 3000, later } as Product;
    expect(sealedBytes(deleted)).toBeGreaterThan(MAX_LIVE_RECORD_BYTES);
    const less = fittedRecord(deleted);
    expect(sealedBytes(less)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    expect(less).toMatchObject({ deletedAt: 3000, later });
  });

  it('同じものどうしなら、何も変わらない', () => {
    expect(merge(base, base)).toEqual(base);
    expect(merge(base, base, null)).toEqual(base);
  });
});
