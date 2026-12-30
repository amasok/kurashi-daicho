// 値段の記録を壊しにいくテスト。端末 2 台とエージェント。銘柄と人は架空のもの
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import {
  type CalendarDate,
  newPriceSheet,
  type PriceSheet,
  priceUnit,
  type Product,
  type Quote,
  uncheckedItems,
  withSheetPrices,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import { LibraryError, type LibraryApi } from '../src/contexts/library/application/ports.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, flush } from './support/library.ts';

const ID = 'a0000000-0000-4000-8000-000000000001';
const SHEET = 'b0000000-0000-4000-8000-000000000001';
const NOW = 1_800_000_000_000; // 2027-01-15 (日本)
const HOUR = 60 * 60_000;
const day = (on: string) => on as CalendarDate;
const quoteOf = (price: number, on = '2027-01-15', checkedAt = NOW - HOUR): Quote => ({
  ...{ on: day(on), price, checkedAt },
});
const OWN = quoteOf(2600, '2027-01-10', NOW - 100 * HOUR);
const STOCK = {
  ...{
    format: 1,
    kind: 'asset',
    name: 'ほしぞら自動車',
    warranties: [],
    documents: [],
    editedAt: 1,
  },
  asset: { type: 'stock-jp', code: '0000' },
  lots: [{ id: '000000000001', holder: 'はると', quantity: 100, cost: 2000 }],
  quotes: [OWN],
} as unknown as Product;

function put(sheet: PriceSheet, quote: Quote, id = ID): PriceSheet {
  const unit = priceUnit(STOCK.asset) ?? '';
  const next = withSheetPrices(sheet, [{ id, unit, quote }], { name: '架空のお手伝いさん' }, NOW);
  return next ?? expect.fail('収まらない');
}
const EMPTY_SHEET = newPriceSheet(2027, NOW);

let mine: FakeLibraryServer;
let shared: FakeLibraryServer;
let personal: OpenedVault;
let household: OpenedVault;
let account: LibraryAccount;
let device: FakeDevice;
let sheet: PriceSheet;

const newVault = async (): Promise<OpenedVault> => ({
  ...{ id: crypto.randomUUID(), keyVersion: 1 },
  key: await importVaultKey(generateVaultKey()),
});
const serverOf = (vaultId: string) => (vaultId === household.id ? shared : mine);
const write = (vault: OpenedVault, id: string, version: number, content: object) =>
  serverOf(vault.id).write({ ...account, vaults: [vault] }, id, version, JSON.stringify(content));

const api = (): LibraryApi => ({
  ...mine.api,
  list: (vaultId, ...rest) => serverOf(vaultId).api.list(vaultId, ...rest),
  put: (vaultId, ...rest) => serverOf(vaultId).api.put(vaultId, ...rest),
  purge: (vaultId, ...rest) => serverOf(vaultId).api.purge(vaultId, ...rest),
  move: (vaultId, ...rest) => serverOf(vaultId).api.move(vaultId, ...rest),
});

const accessOf = (more: Partial<VaultAccess> = {}) => {
  const person = { accountId: 'hanako', name: 'はなこ', isSelf: true, isOwner: true };
  const people = [{ ...person, canChange: true, joinedAt: 1 }];
  const access = { paused: false, canChange: true, isOwned: true, name: 'みどり家', people };
  return new Map([[household.id, { ...access, ...more }]]);
};

async function open(vaults = account.vaults, target = device): Promise<Library> {
  const library = target.tab({ api: api() });
  library.follow(accessOf());
  library.open({ ...account, vaults });
  await library.sync();
  await target.idle();
  return library;
}

const entryIn = (library: Library): ProductEntry =>
  library.state().entries[0] ?? expect.fail('ない');
const productIn = (library: Library) => entryIn(library).product as Product;
const pricesIn = (library: Library) =>
  productIn(library).quotes?.map(({ on, price }) => [on, price]) ?? [];

beforeEach(async () => {
  [mine, shared] = [new FakeLibraryServer(), new FakeLibraryServer()];
  for (const server of [mine, shared]) server.destination = serverOf;
  [personal, household] = [await newVault(), await newVault()];
  account = { accountId: 'hanako', remembered: true, vaults: [personal, household] };
  device = new FakeDevice(mine, ['hanako']);
  sheet = put(EMPTY_SHEET, quoteOf(2700));
  await write(household, ID, 1, STOCK);
  await write(household, SHEET, 1, sheet);
});

/** つながらなくできる端末 */
function makeDevice() {
  const state = { offline: false };
  const target = new FakeDevice(mine, ['hanako']);
  const wrapped = Object.fromEntries(
    Object.entries(api()).map(([name, call]) => [
      name,
      (...args: never[]) =>
        state.offline
          ? Promise.reject(new LibraryError('unreachable'))
          : (call as (...each: never[]) => Promise<unknown>)(...args),
    ]),
  ) as unknown as LibraryApi;
  const start = async () => {
    const library = target.tab({ api: wrapped });
    library.follow(accessOf());
    library.open(account);
    await library.sync();
    await target.idle();
    return library;
  };
  return { state, target, start };
}

/** つなぎ直して、送り終わるまで待つ */
async function reconnect(one: ReturnType<typeof makeDevice>, library: Library) {
  one.state.offline = false;
  await flush(library);
  await one.target.retry();
  await flush(library);
  await one.target.idle();
}

const seenIn = (library: Library) => productIn(library).quotes?.at(-1) ?? expect.fail('ない');
/** 控えのない端末で開く */
const fresh = () => open(account.vaults, new FakeDevice(mine, ['hanako']));
const agentWrites = (price: number, at: number, version = 2) =>
  write(household, SHEET, version, put(sheet, quoteOf(price, '2027-01-15', at)));

const OWN_ONLY = [['2027-01-10', 2600]];

describe('オフラインの間に、エージェントが値段を入れる', () => {
  it('消した後にエージェントが入れた値段は、残る。どの端末でも同じ', async () => {
    const first = makeDevice();
    const a = await first.start();
    first.state.offline = true;
    expect(await a.entries.removeQuote(ID, seenIn(a))).toBeNull();
    mine.time += HOUR;
    await agentWrites(2750, mine.time);
    await reconnect(first, a);
    const expected = [...OWN_ONLY, ['2027-01-15', 2750]];
    expect(pricesIn(await fresh())).toEqual(expected);
    expect(pricesIn(a)).toEqual(expected);
  });

  it.each([-5 * HOUR, 5 * HOUR])(
    '時計が %i ずれた端末で消しても、どの端末でも同じ',
    async (skew) => {
      const first = makeDevice();
      const a = await first.start();
      first.target.skew = skew;
      first.state.offline = true;
      expect(await a.entries.removeQuote(ID, seenIn(a))).toBeNull();
      await reconnect(first, a);
      expect(pricesIn(await fresh())).toEqual(OWN_ONLY);
      expect(pricesIn(a)).toEqual(OWN_ONLY);
    },
  );

  it('直した後にエージェントが入れた値段が勝ち、確かめていない印が付く', async () => {
    const first = makeDevice();
    const a = await first.start();
    first.state.offline = true;
    const edit = { on: day('2027-01-15'), price: 2800 };
    expect(await a.entries.editQuote(ID, seenIn(a), edit)).toBeNull();
    mine.time += HOUR;
    await agentWrites(2750, mine.time);
    await reconnect(first, a);
    const second = await fresh();
    for (const each of [a, second]) {
      expect(pricesIn(each).at(-1)).toEqual(['2027-01-15', 2750]);
      expect(uncheckedItems(productIn(each))).toEqual(['quote:2027-01-15']);
    }
  });

  it('「合っています」の後にエージェントが入れた値段には、また印が付く', async () => {
    const first = makeDevice();
    const a = await first.start();
    first.state.offline = true;
    expect(await a.confirm(entryIn(a))).toBeNull();
    mine.time += HOUR;
    await agentWrites(2750, mine.time);
    await reconnect(first, a);
    const second = await fresh();
    expect(pricesIn(second)).toEqual(pricesIn(a));
    expect(pricesIn(second).at(-1)).toEqual(['2027-01-15', 2750]);
    expect(uncheckedItems(productIn(second))).toEqual(['quote:2027-01-15']);
  });
});

describe('壊れた値段の記録と、通貨の違い', () => {
  const broken = (): readonly (readonly [string, object])[] => [
    ['prices が文字', { ...sheet, prices: 'x' }],
    ['agents がない', { ...sheet, agents: undefined }],
    ['値段が文字', { ...sheet, prices: { [ID]: { unit: 'jpy 1', quotes: [['a', 'b', 'c']] } } }],
    ['大きすぎる日付', { ...sheet, prices: { [ID]: { unit: 'jpy 1', quotes: [[1e300, 1, 1]] } } }],
    ['新しい形', { ...sheet, format: 4 }],
  ];

  it.each([0, 1, 2, 3, 4])('壊れた値段の記録 %i があっても、銘柄は出る', async (index) => {
    const [, content] = broken()[index] ?? expect.fail();
    await write(household, SHEET, 2, content);
    const library = await open();
    expect(library.state().entries).toHaveLength(1);
    expect(pricesIn(library)).toEqual(OWN_ONLY);
    expect(await library.entries.addQuote(ID, { on: day('2027-01-12'), price: 2650 })).toBeNull();
    expect(pricesIn(library)).toEqual([...OWN_ONLY, ['2027-01-12', 2650]]);
  });

  it('円の値段の記録は、ドルにした銘柄では使わない', async () => {
    const asset = { type: 'stock-foreign', typeChosen: true, currency: 'usd' };
    await write(household, ID, 2, { ...STOCK, format: 2, asset, quotes: [] });
    expect(pricesIn(await open())).toEqual([]);
  });
});

describe('片方がオフラインで消す間に、もう片方が確かめるか移す', () => {
  /** 2 台で開き、片方を切っておく */
  async function apart() {
    const [first, second] = [makeDevice(), makeDevice()];
    const [a, b] = [await first.start(), await second.start()];
    first.state.offline = true;
    return { first, second, a, b };
  }
  const settledPrices = async () => {
    const library = await fresh();
    expect(uncheckedItems(productIn(library))).toEqual([]);
    return pricesIn(library);
  };

  it('消した値段は、ほかの端末の「合っています」で戻らない', async () => {
    const { first, a, b } = await apart();
    expect(await b.confirm(entryIn(b))).toBeNull();
    await flush(b);
    mine.time += HOUR;
    expect(await a.entries.removeQuote(ID, seenIn(a))).toBeNull();
    await reconnect(first, a);
    expect(await settledPrices()).toEqual(OWN_ONLY);
  });

  it('日付を直した値段は、ほかの端末の「合っています」で、前の日付が戻らない', async () => {
    const { first, a, b } = await apart();
    expect(await b.confirm(entryIn(b))).toBeNull();
    await flush(b);
    mine.time += HOUR;
    const moved = { on: day('2027-01-14'), price: 2700 };
    expect(await a.entries.editQuote(ID, seenIn(a), moved)).toBeNull();
    await reconnect(first, a);
    expect(await settledPrices()).toEqual([...OWN_ONLY, ['2027-01-14', 2700]]);
  });

  it('消した値段は、ほかの端末が移した先でも戻らない', async () => {
    const { first, second, a, b } = await apart();
    expect(await b.move(entryIn(b), personal.id)).toBeNull();
    await second.target.idle();
    mine.time += HOUR;
    expect(await a.entries.removeQuote(ID, seenIn(a))).toBeNull();
    await reconnect(first, a);
    expect(await settledPrices()).toEqual(OWN_ONLY);
  });
});
