// 元に戻すと、ほかの端末やエージェントの書き込みが重なる場合と、金額を隠す表示。中身は架空のもの
import {
  editedByAgent,
  keysOfGroups,
  type Product,
  undoGroups,
  undone,
  undoPlan,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { changedRows } from '../src/contexts/library/ui/changed-text.ts';
import { FakeDevice, FakeLibraryServer, flush, newAccount, only } from './support/library.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const LOT = '000000000001';
const AT = 1_799_000_000_000;
const NAME = '架空のお手伝いさん';
const BEFORE = {
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ asset: { type: 'stock-jp' }, note: '人のメモ', editedAt: 1 },
  lots: [{ id: LOT, holder: 'はると', quantity: 123, cost: 4567 }],
  dividends: [{ id: '000000000011', amount: 89, month: 3, checkedAt: 1 }],
} as unknown as Product;
const byAgent = (from: Product, change: object, at = AT): Product =>
  editedByAgent(from, { ...from, ...change }, NAME, at);
const EDITED = byAgent(BEFORE, {
  note: '係のメモ',
  lots: [{ id: LOT, holder: 'はると', quantity: 7_654, cost: 3_210 }],
  dividends: [{ id: '000000000011', amount: 98, month: 3, checkedAt: AT }],
});

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  await server.write(hanako, ID, 1, JSON.stringify(EDITED));
});

const shown = (library: Library) => only(library).product as Product;
function undo(library: Library) {
  const seen = shown(library);
  const keys = keysOfGroups(undoPlan(seen, undoGroups(seen), AT).groups);
  return library.entries.undo(ID, seen, (latest, priced, now) => undone(latest, priced, keys, now));
}

describe('元に戻すと重なる書き込み', () => {
  it('送る前にエージェントがもう 1 度書いても、戻した値は残り、新しい変更は確かめてもらう', async () => {
    const library = await device.open(hanako);
    server.offline = true;
    expect(await undo(library)).toBeNull();
    const again = byAgent(EDITED, { model: 'X' }, AT + 5000);
    await server.write(hanako, ID, 2, JSON.stringify(again));
    server.offline = false;
    await flush(library);
    await library.sync({ fresh: true });
    expect(only(library).waiting).toBeNull();
    expect(shown(library)).toMatchObject({
      ...{ model: 'X', note: '人のメモ' },
      lots: [{ quantity: 123, cost: 4567 }],
      dividends: [{ amount: 89 }],
      agent: { unchecked: ['model'] },
    });
    expect(await undo(library)).toBeNull();
    expect(shown(library)).not.toHaveProperty('model');
  });
});

describe('金額を隠す設定', () => {
  it('戻す前の確かめに出す文に、数と額が入らない', () => {
    const { rows } = changedRows(EDITED, true);
    const text = rows
      .flatMap(({ title, before, now, notes }) => [title, before, now, ...notes])
      .join('\n');
    expect(rows.length).toBeGreaterThan(0);
    for (const amount of ['123', '4,567', '4567', '89', '7,654', '3,210', '98']) {
      expect(text).not.toContain(amount);
    }
  });
});
