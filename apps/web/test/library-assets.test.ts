// 「お金」の資産のまとめと「だれの分」(docs/assets.md の A-2)。中身は架空のもの
import {
  type CalendarDate,
  isStaleQuote,
  type Lot,
  type Product,
  type Quote,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ASSET_WAYS,
  type AssetWay,
  groupAssets,
  heldText,
  holderChoice,
  listAssets,
  staleAssets,
} from '../src/contexts/library/application/assets.ts';
import type { Holder } from '../src/contexts/library/application/ports.ts';
import { newInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import { FakeDevice, FakeLibraryServer, newAccount } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 29, 3);
const WAYS = Object.keys(ASSET_WAYS) as AssetWay[];

let count = 0;
const lot = (holder: Holder, quantity: number, part: Partial<Lot> = {}): Lot => ({
  ...{ id: String((count += 1)).padStart(12, '0'), quantity },
  ...(holder !== null && { holder }),
  ...part,
});
const quote = (price: number, on = '2026-12-29', checkedAt = NOW): Quote => ({
  ...{ on: day(on), price, checkedAt },
});
const entry = (name: string, part: Partial<Product>, more: Partial<ProductEntry> = {}) =>
  ({
    ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
    ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
    product: {
      ...{ format: 1, kind: 'asset', name, asset: { type: 'stock-jp' } },
      ...{ warranties: [], documents: [], editedAt: 1 },
      ...part,
    },
    ...more,
  }) satisfies ProductEntry;

const CAR = entry('ほしぞら自動車', {
  asset: { type: 'stock-jp', region: '日本', sector: '輸送用機器' },
  lots: [
    lot('はると', 1000, { cost: 2000, account: 'ひかり証券', wrapper: 'nisa-growth' }),
    lot('みお', 500, { cost: 2400, account: 'みなみ証券', wrapper: 'specific' }),
  ],
  quotes: [quote(2650, '2026-12-26'), quote(1, '2026-01-01')],
});
const FUND = entry('世界の投資信託', {
  asset: { type: 'fund', region: '世界' },
  lots: [
    lot('ハルト', 12_345, { cost: 19_000, account: 'ひかり証券', wrapper: 'nisa-tsumitate' }),
    lot('そら', 7, { account: 'ひかり証券' }),
  ],
  quotes: [quote(24_567.89)],
});
const GOLD = entry('金地金', {
  asset: { type: 'gold' },
  lots: [lot(null, 10, { weight: 100, cost: 4300, account: '貸金庫' })],
  quotes: [quote(20_000, '2026-12-20')],
});
const UNPRICED = entry('みどり銀行', { lots: [lot('みお', 100, { cost: 1100 })] });
const ALL = [UNPRICED, FUND, CAR, GOLD];
const list = (chosen: readonly Holder[] = [], entries = ALL, isHidden = false) =>
  listAssets(entries, chosen, TODAY, isHidden, []);
const choice = (holders: readonly Holder[], entries: readonly ProductEntry[] = ALL) =>
  holderChoice({ entries, holders });

it('新しい版が書いた資産は、数の単位が分からないので、円とみなして足さない', () => {
  const newer = { ...CAR, locked: 'newer' as const };
  expect(list([], [newer, FUND])).toEqual(list([], [FUND]));
  expect(choice([], [newer, UNPRICED]).options).toEqual([]);
});

describe('だれの分', () => {
  it('書き方の違う名前を 1 人にまとめ、持ち主なしは最後に出す', () => {
    expect(choice([])).toEqual({ options: ['そら', 'ハルト', 'みお', null], chosen: [] });
  });

  it('覚えた人のうち、いる人だけを選ぶ。だれもいなければ「みんな」になる', () => {
    expect(choice(['ひなた', 'はると']).chosen).toEqual(['ハルト']);
    expect(choice(['ひなた']).chosen).toEqual([]);
    expect(choice([null]).chosen).toEqual([null]);
    expect(choice([null], [CAR]).chosen).toEqual([]);
  });

  it('手放したもの・消したもの・資産でないものの人は出さず、1 人だけなら選ばせない', () => {
    const lots = [lot('ひなた', 1)];
    const others = [
      entry('手放した', { lots, disposedOn: TODAY }),
      entry('消した', { lots, deletedAt: 1 }),
      entry('種類違い', { lots, kind: 'product' }),
    ];
    expect(choice([], [...others, CAR]).options).toEqual(['はると', 'みお']);
    expect(choice(['みお'], [...others, UNPRICED])).toEqual({ options: [], chosen: [] });
  });

  it('空白だけの名前は、持ち主なしとして選べる', () => {
    const blank = entry('空白', { lots: [lot(' ', 1), lot('みお', 1)] });
    expect(choice([null], [blank])).toEqual({ options: ['みお', null], chosen: [null] });
    expect(list([null], [blank]).rows[0]?.lots).toHaveLength(1);
  });

  it('何人を選んでも、合計・内訳・一覧が、その人たちの持ち分だけの計算と合う', () => {
    const people: Holder[] = ['はると', 'みお', 'そら', null];
    const each = people.map((holder) => list([holder]).total);
    const sum = (values: readonly (number | undefined)[]) =>
      values.reduce<number>((total, value) => total + (value ?? 0), 0);
    for (let bits = 1; bits < 2 ** people.length; bits += 1) {
      const isIn = (_: unknown, index: number) => (bits & (1 << index)) !== 0;
      const found = list(people.filter(isIn));
      const expected = each.filter(isIn);
      expect(found.total.value ?? 0).toBe(sum(expected.map(({ value }) => value)));
      expect(found.total.gain?.amount ?? 0).toBe(sum(expected.map(({ gain }) => gain?.amount)));
      expect(found.total.unvalued).toBe(sum(expected.map(({ unvalued }) => unvalued)));
      expect(found.total.uncosted).toBe(sum(expected.map(({ uncosted }) => uncosted)));
      expect(sum(found.rows.map(({ total }) => total.value))).toBe(found.total.value ?? 0);
      for (const way of WAYS) {
        const groups = groupAssets(found, way, [], false);
        expect(sum(groups.map(({ value }) => value))).toBe(found.total.value ?? 0);
        expect(sum(groups.map(({ unvalued }) => unvalued))).toBe(found.total.unvalued);
      }
    }
    expect(list(people).total).toEqual(list().total);
  });
});

describe('合計と一覧', () => {
  it('値段か買値のないものを 0 円に数えず、数を添える', () => {
    const { total, rows } = list(['みお']);
    expect(total).toMatchObject({ value: 1_325_000, unvalued: 1, uncosted: 0 });
    // 値段のないものの買値は、差に入れない
    expect(total.gain?.amount).toBe(125_000);
    expect(rows.map((row) => [row.entry.id, row.total.value])).toEqual([
      ['ほしぞら自動車', 1_325_000],
      ['みどり銀行', undefined],
    ]);
    expect(list(['そら']).total).toMatchObject({ gain: undefined, uncosted: 1 });
    expect(list([], [UNPRICED]).total).toMatchObject({ value: undefined, cost: 110_000 });
  });

  it('いちばん古い日は、選んだ人の評価額に使った値段だけから決める', () => {
    expect(list().oldest).toBe('2026-12-20');
    expect(list(['はると']).oldest).toBe('2026-12-26');
    expect(list(['そら']).oldest).toBe('2026-12-29');
    expect(list([], [UNPRICED]).oldest).toBeUndefined();
  });

  it('手放したものは入れない。持ち分のないものは、「みんな」にだけ出す', () => {
    const gone = { ...CAR, product: { ...CAR.product, disposedOn: TODAY } };
    const bare = entry('名前だけ', {});
    expect(list([], [gone, bare]).rows.map((row) => row.entry.id)).toEqual(['名前だけ']);
    expect(list(['はると'], [gone, bare]).rows).toEqual([]);
  });

  it('額の多い順に並べ、金額を隠している間は、額が変わっても並びが変わらない', () => {
    const names = (entries: ProductEntry[], isHidden: boolean) =>
      list([], entries, isHidden).rows.map((row) => row.entry.id);
    expect(names(ALL, false)).toEqual([
      ...['金地金', 'ほしぞら自動車', '世界の投資信託', 'みどり銀行'],
    ]);
    const dear = { ...FUND, product: { ...FUND.product, quotes: [quote(99_999_999)] } };
    const changed = [UNPRICED, dear, CAR, GOLD];
    expect(names(changed, false)[0]).toBe('世界の投資信託');
    expect(names(changed, true)).toEqual(names(ALL, true));
    for (const way of WAYS) {
      const groups = (entries: ProductEntry[]) =>
        groupAssets(list([], entries, true), way, [], true).map(({ name }) => name);
      expect(groups(changed)).toEqual(groups(ALL));
    }
  });

  it('分ける前の「海外株・ETF」は、海外株とも ETF とも別に出す', () => {
    const of = (name: string, type: string, more: object = {}) =>
      entry(name, {
        ...{ asset: { type, ...more }, lots: [lot('みお', 1)] },
        quotes: [quote(100)],
      });
    const entries = [
      of('あ', 'stock-foreign'),
      of('い', 'stock-foreign', { typeChosen: true }),
      of('う', 'etf'),
    ];
    const groups = groupAssets(list([], entries), 'type', [], false);
    expect(groups.map(({ name, value }) => [name, value]).sort()).toEqual([
      ['ETF', 100],
      ['海外株', 100],
      ['海外株・ETF', 100],
    ]);
  });

  it('6 通りに分ける。入れていないものと、値段のないものも出す', () => {
    const groups = (way: AssetWay) =>
      groupAssets(list(), way, choice([]).options, false).map(({ name, value }) => [name, value]);
    // 12,345 口と 7 口を、別々に円へ丸める
    const [haruto, sora] = [30_329, 17];
    expect(groups('type')).toEqual([
      ...[
        ['金', 20_000_000],
        ['日本株', 3_975_000],
      ],
      ['投資信託', haruto + sora],
    ]);
    expect(groups('holder')).toEqual([
      ...[
        ['持ち主なし', 20_000_000],
        ['ハルト', 2_650_000 + haruto],
      ],
      ...[
        ['みお', 1_325_000],
        ['そら', sora],
      ],
    ]);
    expect(groups('account')).toEqual([
      ...[
        ['貸金庫', 20_000_000],
        ['ひかり証券', 2_650_000 + haruto + sora],
      ],
      ...[
        ['みなみ証券', 1_325_000],
        ['口座なし', undefined],
      ],
    ]);
    expect(groups('nisa')).toEqual([
      ...[
        ['金（現物）', 20_000_000],
        ['NISA', 2_650_000 + haruto],
      ],
      ...[
        ['NISA でない口座', 1_325_000],
        ['区分なし', sora],
      ],
    ]);
    expect(groups('region')).toEqual([
      ...[
        ['金（現物）', 20_000_000],
        ['日本', 3_975_000],
      ],
      ...[
        ['世界', haruto + sora],
        ['地域なし', undefined],
      ],
    ]);
    expect(groups('sector')).toEqual([
      ...[
        ['金（現物）', 20_000_000],
        ['輸送用機器', 3_975_000],
        ['セクターなし', haruto + sora],
      ],
    ]);
  });

  it('持ち分の数は、小数の誤差を出さずに足す。金は重さにする', () => {
    expect(heldText({ type: 'stock-jp' }, [lot('a', 0.1), lot('b', 0.2)])).toBe('0.3 株');
    expect(heldText({ type: 'gold' }, GOLD.product.lots ?? [])).toBe('1,000 g');
    expect(heldText({ type: 'gold' }, [lot(null, 2)])).toBe('2 本');
    expect(heldText({ type: 'stock-jp' }, [lot('a', 100), lot('b', -100)])).toBe('100 株');
  });
});

describe('値段の更新が要るもの', () => {
  const vault = { name: null, people: [], isOwned: false };
  const vaults = [
    { ...vault, id: 'mine', isPersonal: true, canChange: true },
    { ...vault, id: 'theirs', isPersonal: false, canChange: false },
  ];
  const checked = (name: string, ago: number, more: Partial<ProductEntry> = {}) =>
    entry(name, { quotes: [quote(100, '2026-12-20', NOW - ago)], lots: [lot(null, 1)] }, more);

  const LIFETIME = 18 * 60 * 60 * 1000;
  it('ちょうど 18 時間から古く、毎日少し早く確かめても漏れない。時計の進んだ端末で入れたものも、残し続けない', () => {
    expect(
      [LIFETIME - 1, LIFETIME, -LIFETIME + 1, -LIFETIME].map((ago) =>
        isStaleQuote(quote(1, '', NOW - ago), NOW, { type: 'fund' }),
      ),
    ).toEqual([false, true, false, true]);
  });

  it('値段の日ではなく、確かめた時刻で決める。値段のないもの、古いものの順', () => {
    const entries = [checked('2 日', 2 * DAY), checked('さっき', 1), checked('5 日', 5.9 * DAY)];
    const found = staleAssets(
      { entries: [...entries, entry('まだ', { lots: [lot(null, 1)] })], vaults },
      TODAY,
      NOW,
    );
    expect(found.map((each) => [each.entry.id, each.last?.days])).toEqual([
      ...[
        ['まだ', undefined],
        ['5 日', 5],
        ['2 日', 2],
      ],
    ]);
  });

  it('更新できないものは出さない', () => {
    const entries = [
      checked('見るだけ', DAY, { vaultId: 'theirs' }),
      checked('新しい画面のもの', DAY, { locked: 'newer' }),
      entry('手放した', { disposedOn: TODAY, lots: [lot(null, 1)] }),
      // 値段を入れても、評価額は出ない
      entry('持ち分がない', {}),
      entry('数がない', { lots: [lot(null, 0)] }),
    ];
    expect(staleAssets({ entries, vaults }, TODAY, NOW)).toEqual([]);
  });
});

describe('選んだ人を覚える', () => {
  let server: FakeLibraryServer;
  let device: FakeDevice;
  let hanako: LibraryAccount;

  beforeEach(async () => {
    server = new FakeLibraryServer();
    device = new FakeDevice(server, ['hanako', 'taro']);
    hanako = await newAccount('hanako');
  });

  const register = async (library: Library, holder: string) => {
    const blank = newInput('asset', TODAY);
    if (!blank.first) throw new Error('はじめの項目がない');
    const first = { ...blank.first, lot: { ...blank.first.lot, holder, quantity: '1' } };
    const saved = await library
      .edit()
      .save({ ...blank, name: 'ほしぞら自動車', first }, undefined, hanako.vaults[0]?.id);
    expect(saved.status).toBe('saved');
  };
  const kept = () => [...device.store.vaults.values()].map(({ chosen }) => chosen?.holders);

  it('暗号化して端末にだけ残す。ほかの人には引き継がない', async () => {
    const library = await device.open(hanako);
    library.prefer({ holders: ['はると', null] });
    library.prefer({ order: 'purchase' });
    await expect.poll(kept).toEqual([expect.objectContaining({ keyVersion: 1 })]);
    const [sealed] = kept();
    expect(new TextDecoder().decode(sealed?.content)).not.toContain('はると');
    expect(JSON.stringify([...device.store.vaults.values()])).not.toContain('はると');
    expect((await device.open(hanako)).state()).toMatchObject({
      ...{ holders: ['はると', null], order: 'purchase' },
    });
    expect((await device.open(await newAccount('taro'))).state().holders).toEqual([]);
    expect(JSON.stringify(server.sent)).not.toContain('はると');
  });

  it('続けて選び直しても、最後に選んだものを残す', async () => {
    const library = await device.open(hanako);
    library.prefer({ holders: ['はると'] });
    library.prefer({ holders: ['はると', 'みお'] });
    library.prefer({ holders: ['みお'] });
    await expect.poll(kept).toEqual([expect.anything()]);
    await expect.poll(async () => (await device.open(hanako)).state().holders).toEqual(['みお']);
  });

  it('壊れていて開けなければ「みんな」にし、ほかの選んだものは戻す', async () => {
    const library = await device.open(hanako);
    library.prefer({ holders: ['はると'], order: 'purchase' });
    await expect.poll(kept).toEqual([expect.anything()]);
    kept()[0]?.content.fill(0);
    expect((await device.open(hanako)).state()).toMatchObject({ holders: [], order: 'purchase' });
  });

  it('隠れる人の資産を登録したら、絞るのをやめる', async () => {
    const library = await device.open(hanako);
    await register(library, 'はると');
    library.prefer({ holders: ['はると'] });
    await register(library, 'ハルト');
    expect(library.state().holders).toEqual(['はると']);
    await register(library, 'みお');
    expect(library.state().holders).toEqual([]);
  });
});
