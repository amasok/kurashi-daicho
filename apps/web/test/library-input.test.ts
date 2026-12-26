import type { CalendarDate, Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  listDeadlines,
  listDeleted,
  listProducts,
  search,
} from '../src/contexts/library/application/lists.ts';
import {
  applyInput,
  blankWarranty,
  differences,
  firstMistake,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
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
  editedAt: 1,
  color: '白',
} as unknown as Product;

describe('入力', () => {
  it('何も変えずに保存したら、直した日時のほかは変わらない', () => {
    expect(applyInput(RICH, toInput(RICH), 5)).toEqual({ ...RICH, editedAt: 5 });
  });

  it('空にした項目は消え、消していた製品は戻る', () => {
    const entered = { ...toInput(RICH), name: ' 炊飯器 ', maker: ' ', purchasedOn: '' };
    const product = applyInput({ ...RICH, deletedAt: 3 }, entered, 5);
    expect(product).toMatchObject({ name: '炊飯器', color: '白' });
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

  it('ほかの端末の内容と違う項目だけを挙げる', () => {
    expect(differences(toInput(RICH), RICH)).toEqual([]);
    const theirs = { ...RICH, name: '炊飯器', warranties: [] };
    expect(differences(toInput(RICH), theirs)).toEqual(['name', 'warranties']);
  });
});

const entry = (name: string, part: object = {}, deletedAt: number | null = null): ProductEntry => ({
  id: name,
  version: 1,
  generation: 1,
  locked: null,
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
  ];

  it('期限の近い順、期限のないもの、終わったものの順に並べる', () => {
    expect(listProducts(ENTRIES, TODAY).map(({ entry: { id } }) => id)).toEqual([
      ...['今日まで', '遠い', '新しい登録', '古い登録', '最近終了', 'ずっと前に終了'],
    ]);
    expect(listDeleted(ENTRIES).map(({ id }) => id)).toEqual(['消した']);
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
