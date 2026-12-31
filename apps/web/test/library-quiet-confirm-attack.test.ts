// 前の版の画面で直して `ask:` だけが残った記録を、「合っています」で確かめる。銘柄と人は架空のもの
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import {
  type CalendarDate,
  newPriceSheet,
  type PriceSheet,
  priceUnit,
  type Product,
  type Quote,
  withSheetPrices,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LibraryApi } from '../src/contexts/library/application/ports.ts';
import { isUnchecked, type ProductEntry } from '../src/contexts/library/application/state.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer } from './support/library.ts';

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

describe('前の版の画面が `ask:` を残した記録', () => {
  // 前の版の画面で値段を直すと、`quote:` だけが外れる。その後にエージェントが、同じ日を違う値段にする
  const LEFT = {
    ...STOCK,
    quotes: [OWN, quoteOf(2800, '2027-01-15', NOW - 2 * HOUR)],
    agent: {
      ...{ name: '架空のお手伝いさん', at: NOW - 3 * HOUR, action: 'edited' },
      unchecked: ['ask:quote:2027-01-15'],
    },
  };

  it('値段の記録に違う値段があっても、「合っています」で確かめられる', async () => {
    await write(household, ID, 2, LEFT);
    await write(household, SHEET, 2, put(sheet, quoteOf(9000, '2027-01-15', NOW), ID, true));
    const library = await open();
    expect(isUnchecked(entryIn(library))).toBe(true);
    expect(await library.confirm(entryIn(library))).toBeNull();
    expect(isUnchecked(entryIn(library))).toBe(false);
  });
});
