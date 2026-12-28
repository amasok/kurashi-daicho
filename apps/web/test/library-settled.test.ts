// 通知の日を計算するために、受け取り終えた記録だけを渡す。中身は架空のもの
import { beforeEach, expect, it } from 'vitest';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { FakeDevice, FakeLibraryServer, flush, input, newAccount } from './support/library.ts';

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
});

const settled = (library: Library) =>
  library.settled().map(({ generation, change, products }) => ({
    ...{ generation, change },
    names: products().map(({ product }) => product.name),
  }));
const add = (library: Library, name: string) => library.edit().save(input({ name }));

it('サーバーにある版だけを、その番号と一緒に渡す。送信待ちは入れない', async () => {
  const library = await device.open(hanako);
  await add(library, '架空の炊飯器');
  await flush(library);
  const [before] = settled(library);
  expect(before).toMatchObject({ generation: 1, names: ['架空の炊飯器'] });
  expect(before?.change).toBeGreaterThan(0);

  server.offline = true;
  await add(library, '架空の扇風機');
  await device.idle();
  expect(library.state().unsent).toBe(1);
  expect(settled(library)).toEqual([before]);

  server.offline = false;
  await flush(library);
  const [after] = settled(library);
  expect(after?.names).toHaveLength(2);
  expect(after?.change).toBeGreaterThan(before?.change ?? 0);
});

it('受け取っている途中と、閉じた後と、読めない版があるときは、渡さない', async () => {
  const library = await device.open(hanako);
  await add(library, '架空の炊飯器');
  await flush(library);
  const held = server.hold('list');
  const receiving = library.sync({ fresh: true });
  await held.reached;
  expect(library.settled()).toEqual([]);
  held.release();
  await receiving;
  await device.idle();
  expect(library.settled()).toHaveLength(1);

  // この端末が知らない形の版。日付を落としたまま送らない
  await server.write(hanako, crypto.randomUUID(), 1, '{"format":1}');
  await library.sync({ fresh: true });
  await device.idle();
  expect(library.state().unread).toBe(1);
  expect(library.settled()).toEqual([]);
  library.close();
  expect(library.settled()).toEqual([]);
});
