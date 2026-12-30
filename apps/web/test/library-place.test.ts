// 製品の設置場所。製品も場所も架空のもの
import type { Kind, Product } from '@torisetsu/domain/library';
import { beforeEach, expect, it } from 'vitest';
import { applyInput, toInput } from '../src/contexts/library/application/product-input.ts';
import { placesIn, type ProductEntry } from '../src/contexts/library/application/state.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { itemName, sideText } from '../src/contexts/library/ui/messages.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
});

const edit = (library: Library, place: string) => {
  const editor = library.edit(only(library).id);
  return editor.save({ ...toInput(editor.start), place });
};

it('製品に入れて、直して、空にできる', () => {
  const product = applyInput(null, input({ place: ' キッチン ' }), 5);
  expect(product).toMatchObject({ place: 'キッチン' });
  expect(toInput(product).place).toBe('キッチン');
  expect(applyInput(product, { ...toInput(product), place: ' ' }, 6)).not.toHaveProperty('place');
  expect(applyInput(null, input({ place: 'あ'.repeat(101) }), 5)).toBeNull();
});

it.each(['car', 'home', 'contract', 'person', 'supply'] satisfies Kind[])(
  '%s には、渡されても入れず、前から入っていれば残す',
  (kind) => {
    const added = applyInput(null, input({ kind, place: '車庫', warranties: [] }), 5);
    if (!added) throw new Error('入らない');
    expect(added).not.toHaveProperty('place');
    const before: Product = { ...added, place: '前の場所' };
    expect(toInput(before).place).toBe('');
    expect(applyInput(before, { ...toInput(before), place: '別の場所' }, 6)).toMatchObject({
      place: '前の場所',
    });
  },
);

it('候補は、同じ保管庫の、消していない製品の設置場所だけ。重なりは 1 つにする', () => {
  const entry = (place: string | undefined, part: Partial<ProductEntry> = {}, also: object = {}) =>
    ({
      ...{ vaultId: 'v1', deletedAt: null, waiting: null },
      product: { ...(place && { place }), ...also },
      ...part,
    }) as ProductEntry;
  const entries = [
    ...[entry('寝室'), entry('キッチン'), entry('寝室'), entry(undefined)],
    entry('ほかの保管庫', { vaultId: 'v2' }),
    entry('消したもの', {}, { deletedAt: 1 }),
    entry('車庫', {}, { kind: 'car' }),
  ];
  expect([...placesIn(entries, 'v1')].sort()).toEqual(['キッチン', '寝室'].sort());
  expect(placesIn(entries, 'v1')).toHaveLength(2);
  expect(placesIn(entries, undefined)).toEqual([]);
});

it('書き出しの JSON と CSV に入る', async () => {
  const library = await device.open(hanako);
  await library.edit().save(input({ place: '=2 階の寝室' }));
  await flush(library);
  const { json, csv } = await exportedBy(library.exportAll());
  expect(JSON.parse(json)).toMatchObject({ products: [{ place: '=2 階の寝室' }] });
  const [header = '', row = ''] = csv.split('\r\n');
  expect(header).toContain(',"設置場所","解約したときのメモ",');
  expect(row.endsWith(`,"'=2 階の寝室",,"","","","","","","",""`)).toBe(true);
});

it('同時に別の場所にしたら、見比べて選んでもらう', async () => {
  const first = await device.open(hanako);
  await first.edit().save(input());
  await flush(first);
  const second = await new FakeDevice(server, ['hanako']).open(hanako);
  server.offline = true;
  await edit(first, 'キッチン');
  await device.idle();
  server.offline = false;
  await edit(second, '寝室');
  await flush(second);
  await flush(first);
  const { id, waiting } = only(first);
  if (waiting?.step !== 'choose') throw new Error('重なっていない');
  const [conflict] = waiting.conflicts;
  if (conflict?.item !== 'place') throw new Error('設置場所ではない');
  expect(itemName(conflict.item, 'product')).toBe('設置場所');
  expect([sideText(conflict, 'mine'), sideText(conflict, 'theirs')]).toEqual(['キッチン', '寝室']);
  expect(await first.choose(id, waiting.seen, { place: 'mine' })).toBeNull();
  expect(only(first).product.place).toBe('キッチン');
});
