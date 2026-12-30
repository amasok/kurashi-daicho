// 資産のまとめと「だれの分」を壊しにいく (docs/assets.md の A-2)。中身は架空のもの
import { type CalendarDate, type Lot, type Product, type Quote } from '@torisetsu/domain/library';
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ASSET_WAYS,
  type AssetWay,
  groupAssets,
  holderChoice,
  listAssets,
  staleAssets,
} from '../src/contexts/library/application/assets.ts';
import type { Holder } from '../src/contexts/library/application/ports.ts';
import type { LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import { FakeDevice, FakeLibraryServer, newAccount } from './support/library.ts';

const TODAY = '2026-12-29' as CalendarDate;
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 29, 3);
const WAYS = Object.keys(ASSET_WAYS) as AssetWay[];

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

/** 同じ種なら同じ並びになる乱数 */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (max: number) => Math.floor(next() * max);
  const pick = <T>(items: readonly T[]) => items[below(items.length)] as T;
  return { next, below, pick };
}
type Random = ReturnType<typeof random>;

/** 同じ人の書き方の違い。はじめの要素は、テストの中での呼び名 */
const PEOPLE = {
  はると: ['はると', 'ハルト', ' はると　', 'ﾊﾙﾄ'],
  mio: ['Mio', 'ｍｉｏ', 'MIO '],
  そら: ['そら', 'ソラ'],
  なし: ['', '　', ' ', undefined],
} as const;
type Person = keyof typeof PEOPLE;
const personOf = (holder: string | null | undefined): Person =>
  (Object.keys(PEOPLE) as Person[]).find((person) =>
    (PEOPLE[person] as readonly (string | undefined)[]).includes(holder ?? undefined),
  ) ??
  // `options` の名前は、前後の空白を落としたもの
  (Object.keys(PEOPLE) as Person[]).find((person) =>
    PEOPLE[person].some((written) => written?.trim() === holder?.trim()),
  ) ??
  'なし';

/** 小数 4 桁の整数にする。桁が多ければ null */
const fixed = (value: number): bigint | null =>
  Number(value.toFixed(4)) === value ? BigInt(value.toFixed(4).replace('.', '')) : null;
const within = (value: number | undefined, min: number, max: number): bigint | null =>
  value === undefined || value < min || value > max ? null : fixed(value);
const round = (top: bigint, bottom: bigint) => Number((top * 2n + bottom) / (bottom * 2n));
const E4 = 10_000n;
const price = (value: number | undefined) => within(value, 0, 999_999_999);
const holding = (value: number | undefined) => within(value, 0.0001, 9_999_999_999);
const bars = (value: number | undefined) =>
  value !== undefined && Number.isInteger(value) ? holding(value) : null;
const barWeight = (value: number | undefined) => within(value, 0.0001, 99_999);

/** 画面の計算とは別に、表の決まりから書いた答え */
function expected(type: string, lot: Lot, unit: number | undefined) {
  const of = (yen: number | undefined): number | undefined => {
    const each = price(yen);
    if (each === null) return undefined;
    if (type === 'gold') {
      const [weight, count] = [barWeight(lot.weight), bars(lot.quantity)];
      return weight === null || count === null ? undefined : round(each * weight * count, E4 ** 3n);
    }
    const count = holding(lot.quantity);
    const per = type === 'fund' ? 10_000n : 1n;
    return count === null ? undefined : round(each * count, E4 * E4 * per);
  };
  let cost = of(lot.cost);
  const { split } = lot;
  if (split && type === 'gold') {
    const into = split.into ?? lot.quantity;
    const [each, weight, before, count, got] = [
      price(lot.cost),
      barWeight(split.weight),
      bars(split.quantity),
      bars(lot.quantity),
      bars(into),
    ];
    cost =
      each === null || weight === null || before === null || count === null || got === null
        ? undefined
        : lot.quantity > into
          ? undefined
          : round(each * weight * before * count, E4 ** 3n * got);
  }
  return { value: of(unit), cost };
}

const ACCOUNTS = [undefined, '  ', 'ABC証券', 'ａｂｃ証券', 'ひかり証券', 'ヒカリ証券'];
const WRAPPED = [undefined, 'nisa-growth', 'nisa-old', 'specific', 'ideco', 'junior-nisa'];
const REGIONS = [undefined, '日本', '世界', '  '];

function sample(rng: Random) {
  let serial = 0;
  const amount = (max: number) =>
    rng.pick([
      () => rng.below(max) + 1,
      () => Number(((rng.below(max * 100) + 1) / 100).toFixed(2)),
      () => Number(((rng.below(10_000) + 1) / 10_000).toFixed(4)),
      () => rng.pick([0, -5, 1e20, 0.000_01, 1.234_56]),
      () => rng.below(max) + 1,
      () => rng.below(max) + 1,
    ])();
  const persons = Object.keys(PEOPLE) as Person[];
  const entries = Array.from({ length: 2 + rng.below(6) }, (_, at) => {
    const type = rng.pick(['stock-jp', 'fund', 'gold', 'other']);
    const lots = Array.from({ length: rng.below(5) }, (): Lot => {
      const holder = rng.pick(PEOPLE[rng.pick(persons)]);
      const quantity =
        type === 'gold'
          ? rng.pick([1, 2, 10, 10, 0, 1.5, -1])
          : amount(type === 'fund' ? 1e6 : 1e4);
      const hasSplit = type === 'gold' && rng.next() < 0.3;
      return {
        id: String((serial += 1)).padStart(12, '0'),
        quantity,
        ...(holder !== undefined && { holder }),
        ...(rng.next() < 0.8 && { account: rng.pick(ACCOUNTS) ?? '' }),
        ...(rng.next() < 0.7 && { wrapper: rng.pick(WRAPPED) ?? 'general' }),
        ...(type === 'gold' &&
          rng.next() < 0.9 && { weight: rng.pick([1, 5, 100, 1000, 0.5, -100, 1e9]) }),
        ...(rng.next() < 0.7 && { cost: amount(30_000) }),
        ...(hasSplit && {
          split: {
            on: TODAY,
            weight: rng.pick([1000, 500, -1]),
            quantity: rng.pick([1, 3, 0.5]),
            ...(rng.next() < 0.7 && { into: rng.pick([1, 10, 12, 0]) }),
          },
        }),
      };
    });
    const quotes: Quote[] = [
      ...(rng.next() < 0.75
        ? [{ on: '2026-12-20' as CalendarDate, price: rng.below(30_000), checkedAt: NOW - DAY }]
        : []),
      // 先の日付の値段は使わない
      ...(rng.next() < 0.3 ? [{ on: '2027-01-01' as CalendarDate, price: 7, checkedAt: NOW }] : []),
      ...(rng.next() < 0.2
        ? [{ on: '2026-12-28' as CalendarDate, price: rng.pick([-1, 1e12]), checkedAt: NOW }]
        : []),
    ];
    const region = rng.pick(REGIONS);
    const sector = rng.pick(REGIONS);
    const asset = { type, ...(region && { region }), ...(sector && { sector }) };
    return entry(`銘柄${String(at)}`, { asset, lots, quotes });
  });
  const gone = entry(
    '手放したもの',
    {
      disposedOn: TODAY,
      lots: [{ id: 'gone00000000', holder: 'ひなた', quantity: 9 }],
      quotes: [{ on: TODAY, price: 100, checkedAt: NOW }],
    },
    {},
  );
  const erased = entry('消したもの', { lots: gone.product.lots ?? [], deletedAt: 1 });
  return [...entries, gone, erased];
}

const sum = (values: readonly (number | undefined)[]) => {
  const found = values.filter((value) => value !== undefined);
  return found.length > 0 ? found.reduce((all, each) => all + each, 0) : undefined;
};
const canon = (label: string) =>
  label
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60))
    .replace(/\s/g, '');

function label(way: AssetWay, type: string, product: ProductEntry['product'], lot: Lot): string {
  const gold = type === 'gold';
  const or = (text: string | undefined, none: string) => (text?.trim() ? text : none);
  switch (way) {
    case 'type':
      return { 'stock-jp': '日本株', fund: '投資信託', gold: '金' }[type] ?? 'ほか';
    case 'holder': {
      const person = personOf(lot.holder);
      return person === 'なし' ? '持ち主なし' : person;
    }
    case 'account':
      return or(lot.account, gold ? '保管場所なし' : '口座なし');
    case 'nisa':
      if (gold) return '金（現物）';
      if (lot.wrapper === undefined) return '区分なし';
      if (lot.wrapper === 'junior-nisa') return 'junior-nisa';
      return lot.wrapper.startsWith('nisa') ? 'NISA' : 'NISA でない口座';
    default:
      return or(
        product.asset?.[way],
        gold ? '金（現物）' : way === 'region' ? '地域なし' : 'セクターなし',
      );
  }
}

describe('乱数で作った資産を、別に書いた計算と比べる', () => {
  it('どの人を何人選んでも、合計・6 通りの内訳・一覧が合う', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const rng = random(seed);
      const entries = sample(rng);
      const alive = entries.filter(
        (each) => !each.product.disposedOn && each.product.deletedAt === undefined,
      );
      const present = new Set(
        alive.flatMap((each) => (each.product.lots ?? []).map((lot) => personOf(lot.holder))),
      );
      const wanted = (Object.keys(PEOPLE) as Person[]).filter(() => rng.next() < 0.4);
      const holders = wanted.map((person): Holder =>
        person === 'なし' ? null : rng.pick(PEOPLE[person]),
      );
      const { options, chosen } = holderChoice({ entries, holders });
      expect(new Set(options.map(personOf)), `seed ${String(seed)}`).toEqual(
        present.size < 2 ? new Set() : present,
      );
      expect(options).toHaveLength(present.size < 2 ? 0 : present.size);
      const selected = present.size < 2 ? [] : wanted.filter((person) => present.has(person));
      expect(chosen.map(personOf).sort(), `seed ${String(seed)}`).toEqual([...selected].sort());

      const rows = alive.flatMap((each) => {
        const all = each.product.lots ?? [];
        const lots =
          selected.length === 0
            ? all
            : all.filter((lot) => selected.includes(personOf(lot.holder)));
        if (selected.length > 0 && lots.length === 0) return [];
        const type = each.product.asset?.type ?? '';
        const quote = (each.product.quotes ?? [])
          .filter((found) => found.on <= TODAY && price(found.price) !== null)
          .at(-1);
        return [
          {
            id: each.id,
            product: each.product,
            type,
            items: lots.map((lot) => ({ lot, ...expected(type, lot, quote?.price) })),
          },
        ];
      });
      const items = rows.flatMap((row) => row.items);
      const list = listAssets(entries, chosen, TODAY, false, []);
      const at = `seed ${String(seed)}`;
      expect(list.rows.map((row) => row.entry.id).sort(), at).toEqual(
        rows.map((row) => row.id).sort(),
      );
      for (const row of list.rows) {
        const found = rows.find((each) => each.id === row.entry.id);
        expect(row.total.value, at).toBe(sum(found?.items.map((item) => item.value) ?? []));
        expect(row.total.cost, at).toBe(sum(found?.items.map((item) => item.cost) ?? []));
      }
      const both = items.filter((item) => item.value !== undefined && item.cost !== undefined);
      expect(list.total.value, at).toBe(sum(items.map((item) => item.value)));
      expect(list.total.cost, at).toBe(sum(items.map((item) => item.cost)));
      expect(list.total.gain?.amount, at).toBe(
        sum(both.map((item) => (item.value ?? 0) - (item.cost ?? 0))),
      );
      expect(list.total.unvalued, at).toBe(items.filter((item) => item.value === undefined).length);
      expect(list.total.uncosted, at).toBe(items.filter((item) => item.cost === undefined).length);

      for (const way of WAYS) {
        const groups = new Map<string, (number | undefined)[]>();
        for (const row of rows) {
          for (const item of row.items) {
            const key = canon(label(way, row.type, row.product, item.lot));
            groups.set(key, [...(groups.get(key) ?? []), item.value]);
          }
        }
        const got = groupAssets(list, way, options, false).map((group) => {
          const key = way === 'holder' && group.name !== '持ち主なし' ? personOf(group.name) : null;
          return [canon(key ?? group.name), group.value, group.unvalued];
        });
        const want = [...groups].map(([key, values]) => [
          key,
          sum(values),
          values.filter((value) => value === undefined).length,
        ]);
        const order = (a: unknown[], b: unknown[]) => String(a[0]).localeCompare(String(b[0]));
        expect(got.sort(order), `${at} ${way}`).toEqual(want.sort(order));
      }
    }
  });

  it('金額を隠している間は、数・値段・買値がどう変わっても、一覧と内訳の並びと見出しが同じ', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const rng = random(seed);
      const entries = sample(rng);
      const changed: ProductEntry[] = entries.map((each) => ({
        ...each,
        product: {
          ...each.product,
          lots: (each.product.lots ?? []).map((lot) => {
            const bare = Object.entries(lot).filter(([name]) => name !== 'cost');
            return {
              ...(Object.fromEntries(bare) as unknown as Lot),
              quantity: rng.pick([1, 3, 1000, -1]),
              ...(lot.weight !== undefined && { weight: rng.pick([1, 1000, -1]) }),
              ...(rng.next() < 0.5 && { cost: rng.below(100_000) }),
            };
          }),
          quotes:
            rng.next() < 0.3 ? [] : [{ on: TODAY, price: rng.below(1_000_000), checkedAt: NOW }],
        },
      }));
      const shape = (found: ProductEntry[]) => {
        const { options } = holderChoice({ entries: found, holders: [] });
        const list = listAssets(found, [], TODAY, true, []);
        return [
          list.rows.map((row) => row.entry.id),
          ...WAYS.map((way) => groupAssets(list, way, options, true).map((group) => group.name)),
        ];
      };
      expect(shape(changed), `seed ${String(seed)}`).toEqual(shape(entries));
    }
  });
});

describe('値段の更新が要るもの', () => {
  const vault = { name: null, people: [], isOwned: false, isPersonal: true };
  const state = (entries: ProductEntry[]) => ({
    entries,
    vaults: [
      { ...vault, id: 'mine', canChange: true },
      { ...vault, id: 'theirs', isPersonal: false, canChange: false },
    ],
  });
  const quoted = (name: string, on: string, checkedAt: number, value = 100) =>
    entry(name, {
      lots: [{ id: '000000000001', quantity: 1 }],
      quotes: [{ on: on as CalendarDate, price: value, checkedAt }],
    });
  const found = (entries: ProductEntry[]) =>
    staleAssets(state(entries), TODAY, NOW).map((each) => [each.entry.id, each.last?.days]);

  it('使える値段がないものは、「まだ」として出す。先の日付と範囲を外れた値は使わない', () => {
    expect(
      found([quoted('先の日付', '2026-12-30', NOW), quoted('範囲外', '2026-12-29', NOW, -1)]),
    ).toEqual([
      ['先の日付', undefined],
      ['範囲外', undefined],
    ]);
  });

  it('時計の進んだ端末で入れたものは、日数を負にせず、最後に並べる', () => {
    expect(
      found([
        quoted('1 年先', '2026-12-01', NOW + 365 * DAY),
        quoted('ちょうど', '2026-12-01', NOW - 0.75 * DAY),
        quoted('直前', '2026-12-01', NOW - 0.75 * DAY + 1),
        quoted('大昔', '2026-12-01', 0),
      ]).map(([id, days]) => [id, days === undefined ? days : Math.min(Number(days), 1000)]),
    ).toEqual([
      ['大昔', 1000],
      ['ちょうど', 0],
      ['1 年先', 0],
    ]);
  });
});

describe('選んだ人を覚える (壊しにいく)', () => {
  let server: FakeLibraryServer;
  let hanako: LibraryAccount;

  beforeEach(async () => {
    server = new FakeLibraryServer();
    hanako = await newAccount('hanako');
  });

  /** 保管庫が 1 つ増えて、開き直す */
  const joined = async (account: LibraryAccount): Promise<LibraryAccount> => ({
    ...account,
    vaults: [
      ...account.vaults,
      { id: crypto.randomUUID(), keyVersion: 1, key: await importVaultKey(generateVaultKey()) },
    ],
  });
  const reopen = async (device: FakeDevice, account: LibraryAccount, next: LibraryAccount) => {
    const library = await device.open(account);
    library.prefer({ holders: ['はると'], shownVault: account.vaults[0]?.id ?? null });
    await expect
      .poll(() => [...device.store.vaults.values()].every(({ chosen }) => chosen?.holders))
      .toBe(true);
    library.open(next);
    await library.sync();
    await device.idle();
    return library.state();
  };

  it('覚える端末は、保管庫が増えて開き直しても残る', async () => {
    const device = new FakeDevice(server, ['hanako']);
    expect((await reopen(device, hanako, await joined(hanako))).holders).toEqual(['はると']);
  });

  it('覚えない端末は、端末に何も置かず、開いている間は、開き直しても残る', async () => {
    const device = new FakeDevice(server, null);
    const account = { ...hanako, remembered: false };
    const library = await device.open(account);
    library.prefer({ holders: ['はると'], order: 'purchase' });
    expect(device.store.vaults.size).toBe(0);
    library.open(await joined(account));
    await library.sync();
    await device.idle();
    // 並び順や、絞った保管庫と同じく、引き継ぐ
    expect(library.state()).toMatchObject({ order: 'purchase', holders: ['はると'] });
  });

  it('自分の鍵の版が進んでも、前の鍵があれば開ける。なければ「みんな」', async () => {
    const [personal] = hanako.vaults;
    if (!personal) throw new Error('保管庫がない');
    const renewed = {
      id: personal.id,
      keyVersion: 2,
      key: await importVaultKey(generateVaultKey()),
    };
    const device = new FakeDevice(server, ['hanako']);
    const library = await device.open(hanako);
    library.prefer({ holders: ['はると'] });
    const kept = () => [...device.store.vaults.values()][0]?.chosen?.holders;
    await expect.poll(kept).toBeDefined();
    server.keyVersion = 2;
    const withOld = {
      ...hanako,
      vaults: [{ ...renewed, previous: [{ keyVersion: 1, key: personal.key }] }],
    };
    expect((await device.open(withOld)).state().holders).toEqual(['はると']);
    const without = await device.open({ ...hanako, vaults: [renewed] });
    expect(without.state()).toMatchObject({ status: 'open', holders: [] });
  });

  it('別の人の行に暗号文を写しても、開かない', async () => {
    const device = new FakeDevice(server, ['hanako', 'taro']);
    (await device.open(hanako)).prefer({ holders: ['はると'] });
    const rows = () => [...device.store.vaults.entries()];
    await expect.poll(() => rows()[0]?.[1].chosen?.holders).toBeDefined();
    const taro = await newAccount('taro');
    await device.open(taro);
    const [mine, theirs] = ['hanako', 'taro'].map(
      (name) => rows().find(([key]) => key.startsWith(`${name} `))?.[1],
    );
    const sealed = mine?.chosen?.holders;
    if (!sealed || !theirs) throw new Error('行がない');
    for (const vaultId of [sealed.vaultId, taro.vaults[0]?.id ?? '']) {
      theirs.chosen = { holders: { ...sealed, vaultId } };
      expect((await device.open(taro)).state()).toMatchObject({ status: 'open', holders: [] });
    }
  });

  it('端末に書けなくても、画面では選べる', async () => {
    const device = new FakeDevice(server, ['hanako']);
    const library = await device.open(hanako);
    device.store.broken = true;
    library.prefer({ holders: ['みお'] });
    expect(library.state().holders).toEqual(['みお']);
  });
});
