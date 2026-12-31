// エージェントがまとめて入れた値段を、見る・直す・消す・確かめる・移す (docs/assets.md の「値段の記録」)。
// 銘柄と人は架空のもの
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import {
  type CalendarDate,
  canChangeCurrency,
  newPriceSheet,
  type PriceSheet,
  priceUnit,
  type Product,
  type Quote,
  uncheckedItems,
  withSheetPrices,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LibraryApi } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import { isUnchecked, type ProductEntry } from '../src/contexts/library/application/state.ts';
import { uncheckedText } from '../src/contexts/library/ui/messages.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { exportedBy, FakeDevice, FakeLibraryServer, flush } from './support/library.ts';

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

function put(sheet: PriceSheet, quote: Quote, id = ID, asks = false): PriceSheet {
  const unit = priceUnit(STOCK.asset) ?? '';
  const next = withSheetPrices(
    sheet,
    [{ id, unit, quote, asks }],
    { name: '架空のお手伝いさん' },
    NOW,
  );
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

/** 2 台目の端末が、送り終わったものを受け取る */
async function elsewhere(library: Library): Promise<Library> {
  await flush(library);
  return open(account.vaults, new FakeDevice(mine, ['hanako']));
}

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

const BOTH = [
  ['2027-01-10', 2600],
  ['2027-01-15', 2700],
];

describe('見る', () => {
  it('銘柄の値段に合わせて出し、値段の記録そのものは出さず、数えない', async () => {
    const library = await open();
    expect(library.state().entries).toHaveLength(1);
    expect(library.state()).toMatchObject({ unread: 0, unsent: 0 });
    expect(pricesIn(library)).toEqual(BOTH);
    expect(uncheckedItems(productIn(library))).toEqual(['quote:2027-01-15']);
    expect(productIn(library).agent).toMatchObject({ name: '架空のお手伝いさん' });
    const [, settled] = library.settled();
    expect(settled?.products().map(({ id }) => id)).toEqual([ID]);
  });

  it('値段の記録だけが新しくなっても、すぐに変わる', async () => {
    const library = await open();
    await write(household, SHEET, 2, put(sheet, quoteOf(2750, '2027-01-15', NOW)));
    await library.sync({ fresh: true });
    expect(pricesIn(library).at(-1)).toEqual(['2027-01-15', 2750]);
  });

  it('ほかの保管庫の値段の記録に、同じ ID があっても使わない', async () => {
    await write(personal, crypto.randomUUID(), 1, put(EMPTY_SHEET, quoteOf(9, '2027-01-14')));
    expect(pricesIn(await open())).toEqual(BOTH);
  });

  it('書き出しには合わせた値段が入り、値段の記録は入らない', async () => {
    const library = await open();
    const { json } = await exportedBy(library.exportAll());
    expect(json).toContain('2700');
    expect(json).not.toContain('資産の値段');
  });
});

describe('直す', () => {
  it('ほかの項目を保存しても、合わせた値段は記録に写らない', async () => {
    const library = await open();
    const editor = library.edit(ID);
    expect(editor.start?.quotes).toEqual([OWN]);
    // 通貨を替えられるかは、合わせた値段で決める
    expect(editor.shown?.quotes).toHaveLength(2);
    expect(canChangeCurrency(editor.shown ?? STOCK, 'usd')).toBe(false);
    const saved = await editor.save({ ...toInput(editor.start), note: 'メモ' });
    expect(saved.status).toBe('saved');
    expect(library.edit(ID).start?.quotes).toEqual([OWN]);
    expect(pricesIn(await elsewhere(library))).toEqual(BOTH);
  });

  it('値段を入れ直すと、もう 1 台でも、入れ直したものが見える', async () => {
    const library = await open();
    const seen = productIn(library).quotes?.at(-1) ?? expect.fail();
    // 時計の遅れた端末でも
    device.skew = -5 * HOUR;
    expect(await library.entries.editQuote(ID, seen, { on: seen.on, price: 2800 })).toBeNull();
    const second = await elsewhere(library);
    expect(pricesIn(second).at(-1)).toEqual(['2027-01-15', 2800]);
    expect(uncheckedItems(productIn(second))).toEqual([]);
  });

  it('日付を直すか、消すと、前の日付のものは、もう 1 台でも戻らない', async () => {
    const library = await open();
    const seen = () => productIn(library).quotes?.at(-1) ?? expect.fail();
    expect(
      await library.entries.editQuote(ID, seen(), { on: day('2027-01-14'), price: 2700 }),
    ).toBeNull();
    expect(pricesIn(await elsewhere(library))).toEqual([BOTH[0], ['2027-01-14', 2700]]);
    expect(await library.entries.removeQuote(ID, seen())).toBeNull();
    expect(pricesIn(await elsewhere(library))).toEqual([BOTH[0]]);
  });

  it('見せていた値段が変わっていたら、直さず、消さない', async () => {
    const library = await open();
    const seen = productIn(library).quotes?.at(-1) ?? expect.fail();
    await write(household, SHEET, 2, put(sheet, quoteOf(2750, '2027-01-15', NOW)));
    await library.sync({ fresh: true });
    expect(await library.entries.removeQuote(ID, seen)).toBe('changed');
    expect(await library.entries.editQuote(ID, seen, { ...seen, price: 1 })).toBe('changed');
  });
});

describe('確かめる', () => {
  it('いつもの値段だけなら頼まない。ほかの項目を保存しても、値段は写さず、だれが入れたかも残る', async () => {
    const library = await open();
    expect(isUnchecked(entryIn(library))).toBe(false);
    const editor = library.edit(ID);
    expect(await editor.save({ ...toInput(editor.start), note: 'メモ' })).toMatchObject({
      status: 'saved',
    });
    const second = await elsewhere(library);
    expect(second.edit(ID).start?.quotes).toHaveLength(1);
    expect(uncheckedItems(productIn(second))).toEqual(['quote:2027-01-15']);
  });

  it('確かめてもらう値段は、「合っています」で写して、印を外す。その後に消しても戻らない', async () => {
    await write(household, SHEET, 2, put(sheet, quoteOf(9000), ID, true));
    const library = await open();
    expect(isUnchecked(entryIn(library))).toBe(true);
    expect(uncheckedText(productIn(library))).toBe('値段 1 つ');
    expect(await library.confirm(entryIn(library))).toBeNull();
    expect(uncheckedItems(productIn(library))).toEqual([]);
    const second = await elsewhere(library);
    expect(uncheckedItems(productIn(second))).toEqual([]);
    expect(second.edit(ID).start?.quotes).toHaveLength(2);
    const seen = productIn(second).quotes?.at(-1) ?? expect.fail();
    expect(await second.entries.removeQuote(ID, seen)).toBeNull();
    expect(pricesIn(await elsewhere(second))).toEqual([BOTH[0]]);
  });

  it('銘柄の記録にも確かめてもらう値段があり、まとめて入れた値段が違っても、1 回で消える', async () => {
    const unchecked = ['quote:2027-01-15', 'ask:quote:2027-01-15'];
    const agent = { name: '架空', at: 1, action: 'edited', unchecked };
    const quotes = [OWN, quoteOf(9000, '2027-01-15', NOW - 2 * HOUR)];
    await write(household, ID, 2, { ...STOCK, quotes, agent });
    await write(household, SHEET, 2, put(sheet, quoteOf(9100), ID, true));
    const library = await open();
    expect(await library.confirm(entryIn(library))).toBeNull();
    expect(isUnchecked(entryIn(library))).toBe(false);
    expect(pricesIn(library).at(-1)).toEqual(['2027-01-15', 9100]);
  });

  it('見せた後に値段が新しくなっていたら、確かめたことにしない', async () => {
    const library = await open();
    const seen = entryIn(library);
    await write(household, SHEET, 2, put(sheet, quoteOf(2750, '2027-01-15', NOW)));
    await library.sync({ fresh: true });
    expect(await library.confirm(seen)).toBe('changed');
    expect(uncheckedItems(productIn(library))).toEqual(['quote:2027-01-15']);
  });
});

describe('ID が変わる', () => {
  it('別の保管庫へ移しても、値段と、確かめていない印が付いていく', async () => {
    const library = await open();
    expect(await library.move(entryIn(library), personal.id)).toBeNull();
    await device.idle();
    // 元の保管庫を開けない人にも見える
    const second = await open([personal], new FakeDevice(mine, ['hanako']));
    for (const each of [library, second]) {
      expect(pricesIn(each)).toEqual(BOTH);
      expect(uncheckedItems(productIn(each))).toEqual(['quote:2027-01-15']);
    }
    const seen = productIn(second).quotes?.at(-1) ?? expect.fail();
    expect(await second.entries.removeQuote(entryIn(second).id, seen)).toBeNull();
    // 元の保管庫を開ける人にも、戻らない
    expect(pricesIn(await elsewhere(second))).toEqual([BOTH[0]]);
  });

  it('前の版の画面が、写さずに移したものは、元の ID をたどって合わせる', async () => {
    const productId = crypto.randomUUID();
    await write(personal, productId, 1, STOCK);
    const movedTo = { vaultId: personal.id, productId };
    const left = { id: ID, version: 2, changedAt: NOW, record: null, movedTo };
    shared.place(left);
    const library = await open();
    expect(entryIn(library).id).toBe(productId);
    expect(pricesIn(library)).toEqual(BOTH);
  });

  it('完全に消えたものを登録し直しても、見えていた値段が残る', async () => {
    const library = await open();
    const editor = library.edit(ID);
    const gone = { id: ID, version: 2, changedAt: NOW, record: null, deletedAt: 1 };
    shared.place(gone);
    await library.sync({ fresh: true });
    const entered = { ...toInput(editor.start), note: 'メモ' };
    expect(await editor.save(entered)).toEqual({ status: 'gone' });
    expect(await editor.save(entered, undefined, household.id)).toMatchObject({ status: 'saved' });
    expect(entryIn(library).id).not.toBe(ID);
    expect(pricesIn(await elsewhere(library))).toEqual(BOTH);
  });

  it('送っていない変更を「登録し直す」と、見えていた値段が残る', async () => {
    const library = await open();
    shared.offline = true;
    const editor = library.edit(ID);
    await editor.save({ ...toInput(editor.start), note: 'メモ' });
    await device.idle();
    shared.offline = false;
    const gone = { id: ID, version: 2, changedAt: NOW, record: null, deletedAt: 1 };
    shared.place(gone);
    await flush(library);
    const { waiting } = entryIn(library);
    expect(waiting?.step).toBe('gone');
    expect(await library.registerAgain(ID, waiting?.seen ?? '')).toBeNull();
    expect(entryIn(library).id).not.toBe(ID);
    expect(pricesIn(await elsewhere(library))).toEqual(BOTH);
  });

  it('「見るだけ」になって送れない変更を、自分の保管庫に入れても、値段が残る', async () => {
    const library = await open();
    shared.offline = true;
    const editor = library.edit(ID);
    await editor.save({ ...toInput(editor.start), note: 'メモ' });
    await device.idle();
    library.follow(accessOf({ canChange: false, isOwned: false }));
    const { waiting } = entryIn(library);
    expect(await library.takeOut(ID, waiting?.seen ?? '')).toBeNull();
    const taken = library.state().entries.find(({ vaultId }) => vaultId === personal.id);
    expect((taken?.product as Product).quotes?.map(({ price }) => price)).toEqual([2600, 2700]);
  });
});

it('鍵を入れ替えた後、オーナーの端末が、値段の記録も中身のまま書き直す', async () => {
  const next: OpenedVault = {
    ...{ id: household.id, keyVersion: 2, key: await importVaultKey(generateVaultKey()) },
    previous: [{ keyVersion: 1, key: household.key }],
  };
  shared.keyVersion = 2;
  const library = await open([personal, next]);
  await flush(library);
  expect(shared.products.get(SHEET)).toMatchObject({ keyVersion: 2, version: 2 });
  expect(shared.products.get(ID)).toMatchObject({ keyVersion: 2, version: 2 });
  expect(pricesIn(library)).toEqual(BOTH);
  // 前の鍵を持たない人にも読める
  account = { ...account, vaults: [personal, { ...next, previous: [] }] };
  expect(pricesIn(await elsewhere(library))).toEqual(BOTH);
});
