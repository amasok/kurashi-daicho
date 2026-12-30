// 「お金」の資産のしぼり込みとキーワード (docs/assets.md の A-2)。中身は架空のもの
import type { CalendarDate, Lot, Product } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  filterChoice,
  keeperOf,
  narrowedTitle,
  showing,
  toggled,
} from '../src/contexts/library/application/asset-filter.ts';
import { groupAssets, listAssets } from '../src/contexts/library/application/assets.ts';
import {
  comingMonths,
  dividendRows,
  totalOfRows,
} from '../src/contexts/library/application/dividends.ts';
import type { AssetFilter, Holder } from '../src/contexts/library/application/ports.ts';
import { newInput } from '../src/contexts/library/application/product-input.ts';
import type { LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import { FakeDevice, FakeLibraryServer, newAccount } from './support/library.ts';

const TODAY = '2026-12-29' as CalendarDate;
const RATES = [{ on: TODAY, sen: 15_000 }];

let count = 0;
const lot = (quantity: number, part: Partial<Lot> = {}): Lot => ({
  ...{ id: String((count += 1)).padStart(12, '0'), quantity, cost: 100 },
  ...part,
});
const entry = (name: string, part: Partial<Product>, more: Partial<ProductEntry> = {}) =>
  ({
    ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
    ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
    product: {
      ...{ format: 1, kind: 'asset', name, asset: { type: 'stock-jp' } },
      ...{ warranties: [], documents: [], editedAt: 1 },
      quotes: [{ on: TODAY, price: 200, checkedAt: 0 }],
      ...part,
    },
    ...more,
  }) satisfies ProductEntry;

const CAR = entry('ほしぞら自動車', {
  asset: {
    ...{ type: 'stock-jp', region: '日本', sector: '輸送用機器', code: '0000' },
    profile: { text: '小型車が中心の会社', on: TODAY },
  },
  lots: [
    lot(100, { holder: 'はると', account: 'ひかり証券', wrapper: 'nisa-growth' }),
    lot(10, { holder: 'みお', account: 'みなみ証券', wrapper: 'specific' }),
    lot(1, { holder: 'みお', account: 'ひかり証券', wrapper: 'nisa-tsumitate' }),
  ],
  dividends: [{ id: 'aaaaaaaaaaaa', month: 6, amount: 10, checkedAt: 0 }],
});
const LABS = entry('Northwind Labs', {
  ...{ format: 2, nickname: 'きたかぜ', note: '長く持つ' },
  asset: { type: 'stock-foreign', typeChosen: true, currency: 'usd', region: '米国' },
  lots: [
    lot(2, { holder: 'はると', account: 'ひかり証券', wrapper: 'nisa-growth', usdSen: 14_000 }),
  ],
});
const GOLD = entry('金地金', {
  asset: { type: 'gold' },
  lots: [lot(1, { weight: 10, account: '貸金庫' })],
});
const EMPTY = entry('まだの株', { asset: { type: 'stock-jp', region: '日本' } });
const ALL = [CAR, LABS, GOLD, EMPTY];

const choice = (assetFilter: AssetFilter, entries: readonly ProductEntry[] = ALL) =>
  filterChoice({ entries, assetFilter });
const list = (
  filter: AssetFilter,
  query = '',
  { chosen = [] as readonly Holder[], isHidden = false, entries = ALL } = {},
) => listAssets(entries, chosen, TODAY, isHidden, RATES, keeperOf({ filter, query }));
const names = (...args: Parameters<typeof list>) =>
  list(...args)
    .rows.map(({ entry: { id } }) => id)
    .sort();
const valueOf = (...args: Parameters<typeof list>) => list(...args).total.value;

describe('選べる条件', () => {
  it('持っているものにあるものだけを、内訳と同じ名前で出す', () => {
    const { fields } = choice({});
    const texts = Object.fromEntries(
      fields.map(({ field, options }) => [field, options.map(({ text }) => text)]),
    );
    expect(texts).toEqual({
      wrapper: [
        ...['NISA 全部', 'NISA 成長投資枠', 'NISA つみたて投資枠'],
        ...['NISA でない口座', '金（現物）'].sort(new Intl.Collator('ja').compare),
      ],
      currency: ['円建て', 'ドル建て'].sort(new Intl.Collator('ja').compare),
      type: ['日本株', '海外株', '金'],
      account: ['ひかり証券', 'みなみ証券', '貸金庫'].sort(new Intl.Collator('ja').compare),
      region: ['日本', '米国', '金（現物）'].sort(new Intl.Collator('ja').compare),
      sector: ['金（現物）', '輸送用機器', 'セクターなし'],
    });
  });

  it('1 つにしか分かれない欄は出さず、その条件も効かせない', () => {
    const only = [entry('株', { lots: [lot(1, { wrapper: 'nisa-growth', account: 'A' })] })];
    expect(choice({ wrapper: ['NISA'], currency: ['ドル建て'] }, only)).toEqual({
      ...{ fields: [], chosen: {} },
    });
  });

  it('知らない種類と区分も、そのまま選べる', () => {
    const unknown = entry('あたらしいもの', {
      asset: { type: 'まだ知らない種類' },
      lots: [lot(1, { wrapper: 'まだ知らない区分' })],
    });
    const entries = [...ALL, unknown];
    expect(names({ type: ['まだ知らない種類'] }, '', { entries })).toEqual(['あたらしいもの']);
    expect(names({ wrapper: ['まだ知らない区分'] }, '', { entries })).toEqual(['あたらしいもの']);
    const values = choice({}, entries).fields.flatMap(({ options }) =>
      options.map(({ value }) => value),
    );
    expect(values).toEqual(expect.arrayContaining(['まだ知らない種類', 'まだ知らない区分']));
  });

  it('もう無い口座の条件は外し、残りは効かせる。書き方の違いは同じとみなす', () => {
    const { chosen } = choice({ account: ['閉じた証券', 'ﾋｶﾘ証券'], sector: ['銀行業'] });
    expect(chosen).toEqual({ account: ['ひかり証券'] });
  });

  it('手放したものと、売り切ったものは数えない', () => {
    const gone = entry('手放した株', {
      ...{ disposedOn: TODAY, lots: [lot(1, { account: '閉じた証券' })] },
    });
    const { fields } = choice({}, [...ALL, gone]);
    expect(JSON.stringify(fields)).not.toContain('閉じた証券');
  });
});

describe('しぼる', () => {
  it('同じ銘柄でも、当てはまる持ち分だけを数える', () => {
    const found = list({ wrapper: ['NISA'], type: ['日本株'] });
    expect(found.rows.map(({ lots }) => lots.length)).toEqual([2]);
    expect(found.total.value).toBe(101 * 200);
    expect(found.total.gain?.amount).toBe(101 * 100);
    expect(valueOf({ wrapper: ['NISA 成長投資枠'], type: ['日本株'] })).toBe(100 * 200);
    expect(valueOf({ wrapper: ['NISA でない口座'] })).toBe(10 * 200);
  });

  it('欄の中はどれか、欄どうしと人とはすべて', () => {
    expect(names({ type: ['日本株', '金'] })).toEqual(['ほしぞら自動車', 'まだの株', '金地金']);
    expect(names({ wrapper: ['NISA'], currency: ['ドル建て'] })).toEqual(['Northwind Labs']);
    expect(valueOf({ wrapper: ['NISA'] }, '', { chosen: ['みお'] })).toBe(1 * 200);
    // みおの NISA はひかり証券だけ
    expect(names({ wrapper: ['NISA'], account: ['みなみ証券'] })).toEqual([]);
  });

  it('1 つの欄のどの条件も、足すと全体になる', () => {
    const whole = valueOf({}) ?? 0;
    for (const { field, options } of choice({}).fields) {
      const parts = options.filter(({ text }) => text !== 'NISA 全部');
      const sum = parts.reduce((all, { value }) => all + (valueOf({ [field]: [value] }) ?? 0), 0);
      expect(sum, field).toBe(whole);
    }
  });

  it('内訳の割合と配当も、しぼった分だけになる', () => {
    const found = list({ wrapper: ['NISA'] });
    const groups = groupAssets(found, 'account', [], false);
    expect(groups.reduce((sum, { share }) => sum + share, 0)).toBeCloseTo(1);
    const rows = dividendRows(found);
    expect(totalOfRows(rows).gross).toBe(101 * 10);
    expect(comingMonths(rows, TODAY, false).flatMap(({ payments }) => payments)).toHaveLength(2);
  });

  it.each([
    [60, 40],
    [100, 100],
    [100, 1],
  ])('優待の段階は口座をまたいで決め、分けて足すと全体になる (%i 株と %i 株)', (nisa, other) => {
    const gift = entry('ひかり玩具', {
      lots: [
        lot(nisa, { holder: 'はると', wrapper: 'nisa-growth' }),
        lot(other, { holder: 'はると', wrapper: 'specific' }),
      ],
      benefits: [
        {
          ...{ id: 'bbbbbbbbbbbb', name: '買い物券', kind: 'amount', months: [3] },
          steps: [{ quantity: 100, value: 3000 }],
        },
      ],
    });
    const of = (filter: AssetFilter) => {
      const [row] = dividendRows(list(filter, '', { entries: [gift] }));
      return {
        yen: row?.benefits.yen ?? 0,
        yearly: row?.yields.reduce((sum, { yearly }) => sum + yearly, 0) ?? 0,
      };
    };
    const [inside, outside] = [of({ wrapper: ['NISA'] }), of({ wrapper: ['NISA でない口座'] })];
    expect(of({})).toEqual({ yen: 3000, yearly: 3000 });
    expect(inside.yen).toBe(Math.floor((3000 * nisa) / (nisa + other)));
    expect(inside.yen + outside.yen).toBe(3000);
    expect(inside.yearly + outside.yearly).toBe(3000);
  });

  it('持ち分のないものは、口座の条件には当てはまらず、銘柄の条件には当てはまる', () => {
    expect(names({ region: ['日本'] })).toContain('まだの株');
    expect(names({ account: ['口座なし'] })).toEqual([]);
  });
});

describe('キーワード', () => {
  it.each([
    ['ほしぞら', ['ほしぞら自動車']],
    ['ホシゾラ　自動車', ['ほしぞら自動車']],
    ['ＮＯＲＴＨＷＩＮＤ', ['Northwind Labs']],
    ['きたかぜ', ['Northwind Labs']],
    ['0000', ['ほしぞら自動車']],
    ['小型車', ['ほしぞら自動車']],
    ['長く持つ', ['Northwind Labs']],
    ['海外株', ['Northwind Labs']],
    ['輸送用', ['ほしぞら自動車']],
    ['米国', ['Northwind Labs']],
    ['貸金庫', ['金地金']],
    ['ほしぞら 米国', []],
    ['  ', ['Northwind Labs', 'ほしぞら自動車', 'まだの株', '金地金']],
  ])('「%s」', (query, expected) => {
    expect(names({}, query)).toEqual([...expected].sort());
  });

  it('人と口座の言葉は、持ち分の単位で見る', () => {
    expect(valueOf({}, '自動車 みお')).toBe(11 * 200);
    expect(valueOf({}, '自動車 みお ひかり')).toBe(1 * 200);
    expect(valueOf({}, '自動車 nisa')).toBe(101 * 200);
    expect(names({}, 'はると みなみ')).toEqual([]);
  });
});

describe('帯の題', () => {
  it.each([
    [{ wrapper: ['NISA'], currency: ['ドル建て'] }, '', undefined, 'NISA・ドル建て'],
    [{ type: ['日本株', '金'] }, '', 'はると', 'はると・日本株か金'],
    [{ wrapper: ['NISA'] }, '自動車', undefined, undefined],
    [{ account: ['あ'.repeat(21)] }, '', undefined, undefined],
  ])('%j', (filter, query, holders, expected) => {
    expect(narrowedTitle({ filter, query }, holders)).toBe(expected);
  });
});

it('条件を付けて外すと、元に戻る', () => {
  const on = toggled({ type: ['金'] }, 'account', 'ひかり証券', true);
  expect(on).toEqual({ type: ['金'], account: ['ひかり証券'] });
  expect(toggled(on, 'account', 'ひかり証券', false)).toEqual({ type: ['金'] });
});

describe('登録したら見えなくなる条件', () => {
  it('隠しているものだけを外す', () => {
    const filter = { type: ['日本株'], currency: ['ドル建て'] };
    expect(showing(CAR.product, ['みお'], filter)).toEqual({
      ...{ holders: ['みお'], filter: { type: ['日本株'] } },
    });
    expect(showing(CAR.product, ['そら'], {})).toEqual({ holders: [], filter: {} });
    const shown = { wrapper: ['NISA'] };
    expect(showing(CAR.product, ['みお'], shown).filter).toBe(shown);
  });

  it('1 つずつなら当てはまっても、同じ持ち分でなければ、すべて外す', () => {
    const filter = { wrapper: ['NISA'], account: ['みなみ証券'] };
    expect(showing(CAR.product, [], filter)).toEqual({ holders: [], filter: {} });
  });
});

describe('覚える', () => {
  let device: FakeDevice;
  let server: FakeLibraryServer;
  let hanako: LibraryAccount;
  beforeEach(async () => {
    server = new FakeLibraryServer();
    device = new FakeDevice(server, ['hanako', 'taro']);
    hanako = await newAccount('hanako');
  });
  const FILTER = { account: ['ひかり証券'], wrapper: ['NISA'] };
  const kept = () => [...device.store.vaults.values()].map(({ chosen }) => chosen?.assetFilter);

  it('暗号化して端末にだけ残す。ほかの人には引き継がない', async () => {
    const library = await device.open(hanako);
    library.prefer({ assetFilter: FILTER, holders: ['はると'] });
    await expect.poll(kept).toEqual([expect.objectContaining({ keyVersion: 1 })]);
    const [sealed] = kept();
    for (const word of ['ひかり', 'NISA', 'account']) {
      expect(new TextDecoder().decode(sealed?.content)).not.toContain(word);
      expect(JSON.stringify([...device.store.vaults.values()])).not.toContain(word);
      expect(JSON.stringify(server.sent)).not.toContain(word);
    }
    await expect
      .poll(async () => (await device.open(hanako)).state())
      .toMatchObject({ assetFilter: FILTER, holders: ['はると'] });
    expect((await device.open(await newAccount('taro'))).state().assetFilter).toEqual({});
  });

  it('「だれの分」の控えを、条件として開かない', async () => {
    const library = await device.open(hanako);
    library.prefer({ assetFilter: FILTER });
    await expect.poll(kept).toEqual([expect.anything()]);
    const [vault] = device.store.vaults.values();
    if (vault?.chosen?.assetFilter) {
      vault.chosen = { ...vault.chosen, holders: vault.chosen.assetFilter };
    }
    expect((await device.open(hanako)).state()).toMatchObject({ holders: [], assetFilter: FILTER });
  });

  it('壊れていて開けなければ、しぼらない', async () => {
    const library = await device.open(hanako);
    library.prefer({ assetFilter: FILTER });
    await expect.poll(kept).toEqual([expect.anything()]);
    kept()[0]?.content.fill(0);
    expect((await device.open(hanako)).state().assetFilter).toEqual({});
  });

  it('登録したものが見えなくなる条件だけを外す', async () => {
    const library = await device.open(hanako);
    const vaultId = hanako.vaults[0]?.id;
    const save = async (account: string, type = 'stock-jp') => {
      const blank = newInput('asset', TODAY);
      if (!blank.first) throw new Error('持ち分の欄がない');
      const first = { ...blank.first, lot: { ...blank.first.lot, account, quantity: '1' } };
      const saved = await library
        .edit()
        .save({ ...blank, name: '株', asset: { ...blank.asset, type }, first }, undefined, vaultId);
      expect(saved.status).toBe('saved');
    };
    await save('ひかり証券');
    await save('きた証券', 'etf');
    const filter = { type: ['日本株'], account: ['ひかり証券'] };
    library.prefer({ assetFilter: filter });
    await save('ﾋｶﾘ証券');
    expect(library.state().assetFilter).toBe(filter);
    await save('みなみ証券');
    expect(library.state().assetFilter).toEqual({ type: ['日本株'] });
    // もう効いていない条件は、当てはまるものを登録しても戻らない
    library.prefer({ assetFilter: { account: ['閉じた証券'] } });
    await save('閉じた証券');
    expect(library.state().assetFilter).toEqual({});
  });
});

it('100 銘柄をしぼるのは、打つのを待たせない速さ', () => {
  const entries = Array.from({ length: 100 }, (_, index) => ({
    ...CAR,
    id: String(index),
    product: { ...CAR.product, name: `株 ${String(index)}` },
  }));
  const start = performance.now();
  for (let index = 0; index < 5; index += 1) {
    expect(names({ wrapper: ['NISA'] }, '株 9', { entries })).toHaveLength(19);
  }
  // 遅い CI でも落ちないように、大きくゆとりを取る
  expect((performance.now() - start) / 5).toBeLessThan(500);
});
