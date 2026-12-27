import type { CalendarDate, Conflict, Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  listDeadlines,
  groupByPurchase,
  listDeleted,
  listDisposed,
  listProducts,
  search,
} from '../src/contexts/library/application/lists.ts';
import {
  applyInput,
  blankWarranty,
  firstMistake,
  parsePrice,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { shorteningText, sideText } from '../src/contexts/library/ui/messages.ts';
import { input } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');

/** 画面が知らない項目と、画面に出さない項目がある製品 */
const RICH = {
  format: 1,
  name: 'ほしぞら炊飯器',
  maker: 'ミナト電機',
  purchasedOn: day('2026-03-14'),
  warranties: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      type: 'extended',
      startsOn: day('2027-03-14'),
      months: 48,
      shop: '北星の店',
    },
    { id: '22222222-2222-4222-8222-222222222222', type: 'maker', months: 12 },
  ],
  documents: [],
  nickname: '台所の炊飯器',
  price: 0,
  note: '1 行目\n\n  3 行目',
  disposedOn: day('2026-12-01'),
  editedAt: 1,
  color: '白',
} as unknown as Product;

describe('入力', () => {
  it('何も変えずに保存したら、直した日時のほかは変わらない', () => {
    expect(applyInput(RICH, toInput(RICH), 5)).toEqual({ ...RICH, editedAt: 5 });
  });

  it('空にした項目は消え、消していた製品は戻る', () => {
    const entered = { ...toInput(RICH), name: ' 炊飯器 ', maker: ' ', purchasedOn: '' };
    const blank = { nickname: '　', price: ' ', note: ' \n ' };
    const product = applyInput({ ...RICH, deletedAt: 3 }, { ...entered, ...blank }, 5);
    // 手放した日は入力の画面に出さないので、そのまま残す
    expect(product).toMatchObject({ name: '炊飯器', color: '白', disposedOn: '2026-12-01' });
    for (const name of ['nickname', 'price', 'note']) expect(product).not.toHaveProperty(name);
    expect(Object.keys(product ?? {})).not.toEqual(
      expect.arrayContaining(['maker', 'purchasedOn', 'deletedAt']),
    );
    expect(product).not.toHaveProperty('maker');
    expect(product).not.toHaveProperty('purchasedOn');
    expect(product).not.toHaveProperty('deletedAt');
  });

  it('保証の決め方を変えたら、前の決め方は残さない', () => {
    const start = toInput(RICH);
    expect(start.warranties.map(({ type }) => type)).toEqual(['maker', 'extended']);
    const warranties = start.warranties.map((warranty) =>
      warranty.type === 'maker'
        ? { ...warranty, term: 'none' as const }
        : { ...warranty, startsOn: '', term: 'date' as const, endsOn: '2031-03-13' },
    );
    expect(applyInput(RICH, { ...start, warranties }, 5)?.warranties).toEqual([
      {
        id: '11111111-1111-4111-8111-111111111111',
        type: 'extended',
        endsOn: '2031-03-13',
        shop: '北星の店',
      },
    ]);
  });

  it('決まりに合わない、はじめの項目を示す', () => {
    const extended = { ...blankWarranty('extended'), term: 'date' as const };
    expect(firstMistake(input({ name: ' ' }))).toEqual({ item: 'name' });
    expect(firstMistake(input({ purchasedOn: '2026-02-30' }))).toEqual({ item: 'purchasedOn' });
    expect(firstMistake(input({ warranties: [extended] }))).toEqual({
      item: 'endsOn',
      id: extended.id,
    });
    expect(applyInput(null, input({ warranties: [extended] }), 5)).toBeNull();
    // 「なし」にした保証は、途中の入力があってもよい
    const none = { ...extended, term: 'none' as const, startsOn: '2026-02-30' };
    expect(firstMistake(input({ warranties: [none] }))).toBeNull();
    expect(applyInput(null, input({ warranties: [none] }), 5)?.warranties).toEqual([]);
  });
});

describe('購入価格', () => {
  it.each([
    ['0', 0],
    ['12800', 12_800],
    ['12,800', 12_800],
    ['１２，８００円', 12_800],
    [' ¥1,234,567 ', 1_234_567],
    ['￥12800', 12_800],
    ['\\12800', 12_800],
    ['¥ 12,800 円', 12_800],
    ['999999999', 999_999_999],
  ])('%j を読む', (text, price) => {
    expect(parsePrice(text)).toBe(price);
    expect(applyInput(null, input({ price: text }), 5)?.price).toBe(price);
  });

  it.each([
    ...['-1', '1.5', '12,80', '1,2345', ',100', '1万', '12 800', '1e3', '0x10', '約100円', '円'],
    ...['1000000000', '9'.repeat(100)],
  ])('%j は、間違えて読まずに直してもらう', (text) => {
    expect(parsePrice(text)).toBeUndefined();
    expect(firstMistake(input({ price: text }))).toEqual({ item: 'price' });
    expect(applyInput(null, input({ price: text }), 5)).toBeNull();
  });
});

it('長いメモは、切らずに直してもらう', () => {
  expect(firstMistake(input({ note: 'あ'.repeat(2000) }))).toBeNull();
  expect(firstMistake(input({ note: 'あ'.repeat(2001) }))).toEqual({ item: 'note' });
  expect(applyInput(null, input({ note: 'あ'.repeat(2001) }), 5)).toBeNull();
});

it('大きすぎるときは、いちばん場所を取っている欄を示す', () => {
  const [one, two] = [blankWarranty('maker'), blankWarranty('extended')];
  expect(shorteningText({ note: 'あ'.repeat(500), warranties: [one, two] })).toContain('メモ');
  const many = Array.from({ length: 20 }, () => two);
  expect(shorteningText({ note: 'あ', warranties: many })).toContain('延長保証');
  // 短いメモを減らしても、足しにならない
  expect(shorteningText({ note: 'あ', warranties: [one, two] })).toBe(
    '入れた内容を短くしてください。',
  );
  expect(shorteningText({ warranties: [one] })).toBe('入れた内容を短くしてください。');
});

it('重なった所の値を、人が読める文にする', () => {
  const text = (conflict: object) => {
    const both = { key: 'x', ...conflict } as Conflict;
    return [sideText(both, 'mine'), sideText(both, 'theirs')];
  };
  expect(text({ item: 'price', mine: 0, theirs: 12_800 })).toEqual(['0円', '12,800円']);
  expect(text({ item: 'price', mine: 1, theirs: undefined })).toEqual(['1円', 'なし']);
  expect(text({ item: 'disposedOn', mine: '2026-12-01', theirs: undefined })).toEqual([
    '2026年12月1日に手放した',
    '手放していない',
  ]);
  expect(text({ item: 'note', mine: '<b>メモ</b>', theirs: undefined })).toEqual([
    '<b>メモ</b>',
    'なし',
  ]);
});

const entry = (name: string, part: object = {}, deletedAt: number | null = null): ProductEntry => ({
  id: name,
  vaultId: 'own',
  version: 1,
  generation: 1,
  locked: null,
  waiting: null,
  unsentFiles: [],
  expired: [],
  deletedAt,
  product: { format: 1, name, warranties: [], documents: [], editedAt: 1, ...part },
});
const until = (...ends: string[]) => ({
  warranties: ends.map((endsOn, index) => ({ id: String(index), type: 'extended', endsOn })),
});

describe('一覧', () => {
  const ENTRIES = [
    entry('ずっと前に終了', until('2020-01-01')),
    entry('最近終了', until('2026-12-26')),
    entry('古い登録'),
    entry('新しい登録', { editedAt: 2 }),
    entry('遠い', until('2031-01-01', '2026-01-01')),
    entry('今日まで', until('2026-12-27')),
    entry('消した', { ...until('2026-12-28'), deletedAt: 9 }, 9),
    entry('手放した', { ...until('2026-12-28'), disposedOn: '2026-11-01' }),
    entry('後で手放した', { disposedOn: '2026-12-01' }),
    entry('手放してから消した', { disposedOn: '2026-12-02', deletedAt: 8 }, 8),
  ];

  it('期限の近い順、期限のないもの、終わったものの順に並べる', () => {
    expect(listProducts(ENTRIES, TODAY).map(({ entry: { id } }) => id)).toEqual([
      ...['今日まで', '遠い', '新しい登録', '古い登録', '最近終了', 'ずっと前に終了'],
    ]);
    expect(listDeleted(ENTRIES).map(({ id }) => id)).toEqual(['消した', '手放してから消した']);
  });

  it('手放したものは、別の一覧に、最近手放したものから並べる', () => {
    expect(listDisposed(ENTRIES)).toMatchObject([
      { entry: { id: '後で手放した' }, warranty: undefined },
      { entry: { id: '手放した' }, warranty: undefined },
    ]);
  });

  it('買った順は、年ごとに分け、新しい年から並べて、購入日のないものを最後にする', () => {
    const bought = (name: string, purchasedOn?: string, editedAt = 1) =>
      entry(name, { ...(purchasedOn && { purchasedOn }), editedAt });
    const items = listProducts(
      [
        bought('日付なし'),
        bought('大みそか', '2025-12-31'),
        bought('元日', '2026-01-01'),
        bought('春', '2026-03-14'),
        bought('春に買って後で直した', '2026-03-14', 2),
        bought('昔', '1999-05-05'),
        bought('日付なしで後で直した', undefined, 2),
      ],
      TODAY,
    );
    expect(
      groupByPurchase(items).map(({ year, items: found }) => [
        year,
        found.map((item) => item.entry.id),
      ]),
    ).toEqual([
      [2026, ['春に買って後で直した', '春', '元日']],
      [2025, ['大みそか']],
      [1999, ['昔']],
      [null, ['日付なしで後で直した', '日付なし']],
    ]);
  });

  it('期限を「もうすぐ」「1 年以内」「そのあと」に分ける', () => {
    const entries = [
      entry('両方', until('2027-01-26', '2027-01-27')),
      entry('境目', until('2027-12-27', '2027-12-28')),
    ];
    const { soon, withinYear, later } = listDeadlines([...entries, ...ENTRIES], TODAY);
    expect(soon.map(({ entry: { id } }) => id)).toEqual(['今日まで', '両方']);
    expect(withinYear.map(({ entry: { id } }) => id)).toEqual(['両方', '境目']);
    expect(later.map(({ entry: { id } }) => id)).toEqual(['境目', '遠い']);
  });

  it('名前・メーカー・型番の一部で探す', () => {
    const items = listProducts(
      [entry('ロボット掃除機', { maker: '北星家電', model: 'RV-700' }), entry('本棚')],
      TODAY,
    );
    const found = (query: string) => search(items, query).map(({ entry: { id } }) => id);
    expect(found('ろぼっと')).toEqual(['ロボット掃除機']);
    expect(found('ｒｖ７０')).toEqual(['ロボット掃除機']);
    expect(found('北星 掃除')).toEqual(['ロボット掃除機']);
    expect(found('北星 本棚')).toEqual([]);
  });
});
