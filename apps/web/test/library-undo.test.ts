// エージェントの変更を、前の内容に戻して保存する。オフライン・2 台・途中の書き換え。中身は架空のもの
import {
  addTrade,
  editedByAgent,
  keysOfGroups,
  type Product,
  uncheckedItems,
  undoGroups,
  undone,
  undoPlan,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { UNDO_PROBLEMS } from '../src/contexts/library/ui/messages.ts';
import { FakeDevice, FakeLibraryServer, flush, newAccount, only } from './support/library.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const LOT = '000000000001';
const AT = 1_799_000_000_000;
const NAME = '架空のお手伝いさん';
const BEFORE = {
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ asset: { type: 'stock-jp' }, note: '人のメモ', editedAt: 1 },
  lots: [{ id: LOT, holder: 'はると', quantity: 100, cost: 2000 }],
} as unknown as Product;
const byAgent = (from: Product, change: object, at = AT): Product =>
  editedByAgent(from, { ...from, ...change }, NAME, at);
const EDITED = byAgent(BEFORE, {
  note: '係のメモ',
  lots: [{ id: LOT, holder: 'はると', quantity: 200, cost: 2000 }],
});

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let other: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  other = new FakeDevice(server, ['hanako']);
  await server.write(hanako, ID, 1, JSON.stringify(EDITED));
});

const shown = (library: Library) => only(library).product as Product;
/** 画面と同じに、見せている記録で確かめてから戻す */
function undo(library: Library, only?: string, seen = shown(library)) {
  const groups = undoGroups(seen).filter(
    ({ changes }) => !only || changes.some(({ key }) => key === only),
  );
  const keys = keysOfGroups(undoPlan(seen, groups, AT).groups);
  return library.entries.undo(ID, seen, (latest, priced, now) => undone(latest, priced, keys, now));
}

describe('元に戻す', () => {
  it('1 つだけ戻し、残りをまとめて戻すと、もう 1 台にも前の内容が伝わる', async () => {
    const library = await device.open(hanako);
    expect(await undo(library, 'note')).toBeNull();
    expect(shown(library)).toMatchObject({ note: '人のメモ', lots: [{ quantity: 200 }] });
    expect(uncheckedItems(shown(library))).toEqual([`lot:${LOT}`]);
    expect(await undo(library)).toBeNull();
    await flush(library);
    const { lots, note, agent } = shown(await other.open(hanako));
    expect({ lots, note }).toEqual({ lots: BEFORE.lots, note: BEFORE.note });
    expect(agent).toMatchObject({ unchecked: [] });
    expect(agent).not.toHaveProperty('before');
  });

  it('オフラインでも戻せて、つながったら届く', async () => {
    const library = await device.open(hanako);
    server.offline = true;
    expect(await undo(library)).toBeNull();
    expect(shown(library)).toMatchObject({ note: '人のメモ', lots: [{ quantity: 100 }] });
    server.offline = false;
    await flush(library);
    expect(shown(await other.open(hanako)).lots).toEqual(BEFORE.lots);
  });

  it('確かめを開いた後に、ほかの端末かエージェントが書いていたら、戻さずに見直してもらう', async () => {
    const library = await device.open(hanako);
    const seen = shown(library);
    const again = byAgent(EDITED, { model: 'X' }, AT + 1000);
    await server.write(hanako, ID, 2, JSON.stringify(again));
    await library.sync({ fresh: true });
    expect(await undo(library, undefined, seen)).toBe('changed');
    expect(shown(library)).toMatchObject({ note: '係のメモ', model: 'X' });
    // 見直した内容からなら、後から変えた分も戻せる
    expect(await undo(library)).toBeNull();
    expect(shown(library)).not.toHaveProperty('model');
  });

  it('戻した後に、もう 1 度エージェントが変えても、また戻せる', async () => {
    const library = await device.open(hanako);
    await undo(library);
    await flush(library);
    const now = shown(library);
    await server.write(hanako, ID, 3, JSON.stringify(byAgent(now, { note: '次' }, AT + 9000)));
    await library.sync({ fresh: true });
    expect(shown(library).note).toBe('次');
    expect(await undo(library)).toBeNull();
    expect(shown(library).note).toBe('人のメモ');
  });

  it.each([
    ['2 台とも戻す', (library: Library) => undo(library)],
    ['もう 1 台は「合っています」', (library: Library) => library.confirm(only(library))],
  ])('オフラインの 2 台が同時に押しても、前の内容になり、選ばせない (%s)', async (_, press) => {
    const library = await device.open(hanako);
    const second = await other.open(hanako);
    server.offline = true;
    expect(await undo(library)).toBeNull();
    expect(await press(second)).toBeNull();
    server.offline = false;
    for (const each of [library, second, library]) await flush(each);
    await library.sync({ fresh: true });
    for (const each of [library, second]) {
      expect(only(each).waiting).toBeNull();
      expect(shown(each)).toMatchObject({ note: '人のメモ', lots: [{ quantity: 100 }] });
      expect(uncheckedItems(shown(each))).toEqual([]);
    }
  });

  it('エージェントが売買を足した後に人が持ち分を直していたら、戻さない', async () => {
    const trade = { id: '000000000091', lotId: LOT, on: '2026-12-01', kind: 'buy' } as const;
    const bought = addTrade(BEFORE, { ...trade, quantity: 10, price: 3000 } as never, AT);
    if (typeof bought === 'string') throw new Error(bought);
    await server.write(hanako, ID, 2, JSON.stringify(byAgent(BEFORE, bought)));
    const library = await device.open(hanako);
    const [lot] = shown(library).lots ?? [];
    if (!lot) throw new Error('持ち分がない');
    expect(await library.entries.editLot(ID, lot, { ...lot, quantity: 110 })).toBeNull();
    const product = shown(library);
    expect(undoGroups(product).map(({ problem }) => problem)).toEqual(['moved']);
    expect(UNDO_PROBLEMS.moved).toContain('数が合わなくなる');
    const found = library.entries.undo(ID, product, (latest, priced, now) =>
      undone(latest, priced, [`trade:${trade.id}`], now),
    );
    expect(await found).toBe('not-undone');
    expect(shown(library)).toEqual(product);
  });
});
