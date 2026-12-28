// 合図を断られたときや、聞けないときに、記録がなくならないこと。中身は架空のもの
import type { CalendarDate } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import { LibraryError, type LibraryErrorCode } from '../src/contexts/library/application/ports.ts';
import { newInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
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
let accepts: boolean | LibraryErrorCode;
let sent: { signed: boolean; deleted: boolean }[];
let refuse: (signed: boolean) => LibraryErrorCode | null;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  [accepts, sent, refuse] = [true, [], () => null];
  device.signals = {
    accepts: () =>
      typeof accepts === 'string'
        ? Promise.reject(new LibraryError(accepts))
        : Promise.resolve(accepts),
    written: () => undefined,
    unavailable: () => undefined,
  };
});

async function open(): Promise<Library> {
  const library = device.tab({
    api: {
      ...server.api,
      put: (vaultId, write) => {
        const signed = write.signal !== undefined;
        sent.push({ signed, deleted: write.deleted });
        const code = refuse(signed);
        return code ? Promise.reject(new LibraryError(code)) : server.api.put(vaultId, write);
      },
    },
  });
  library.open(hanako);
  await library.sync();
  return library;
}

const todo = { ...newInput('todo', '2026-12-28' as CalendarDate), name: '植木に水をやる' };
const watering = {
  ...todo,
  schedule: { ...todo.schedule, repeat: 'daily', time: '07:15', to: ['hanako'] },
} as const;

async function add(library: Library) {
  expect(await library.edit().save(watering)).toMatchObject({ status: 'saved' });
  await flush(library);
}

describe('合図を断られる', () => {
  it('外しても断られる記録は、2 回で脇に置き、送り続けない', async () => {
    refuse = () => 'rejected';
    const library = await open();
    await library.edit().save(watering);
    await device.idle();
    expect(sent.map(({ signed }) => signed)).toEqual([true, false]);
    expect(only(library).waiting).toMatchObject({ step: 'refused', reason: 'rejected' });
  });

  it.each<LibraryErrorCode>(['unreachable', 'too-many-requests'])(
    '使えるかを聞けなくても (%s)、消すことは届く',
    async (code) => {
      const library = await open();
      await add(library);
      accepts = code;
      await library.remove(only(library));
      await flush(library);
      expect(sent.at(-1)).toEqual({ signed: false, deleted: true });
    },
  );

  it('合図の 1 日の上限に達していても、リマインダーは消せる', async () => {
    const library = await open();
    await add(library);
    const [first] = library.state().entries;
    refuse = (signed) => (signed ? 'daily-limit' : null);
    await library.edit().save({ ...watering, name: 'ごみを出す' });
    await device.idle();
    if (!first) throw new Error('ない');
    await library.remove(first);
    await device.idle();
    expect(sent).toContainEqual({ signed: false, deleted: true });
    const removed = library.state().entries.find(({ id }) => id === first.id);
    expect(removed?.waiting).toBeNull();
  });

  it('合図の上限で止まった後ろにある「消す」も、同じ回で送る', async () => {
    const library = await open();
    await add(library);
    await library.edit().save({ ...watering, name: 'ごみを出す' });
    await flush(library);
    const [first, second] = library.state().entries;
    if (!first || !second) throw new Error('ない');
    const inOrder = first.product.name === watering.name ? [first, second] : [second, first];
    const [older, newer] = inOrder as [typeof first, typeof first];
    accepts = 'unreachable';
    await library.edit(older.id).save({ ...watering, name: '花に水をやる' });
    await library.remove(newer);
    await device.idle();
    refuse = (signed) => (signed ? 'daily-limit' : null);
    accepts = true;
    sent = [];
    await device.retry();
    expect(sent).toContainEqual({ signed: false, deleted: true });
  });

  it('消す要求を送っている間に戻したら、合図を付けて送る', async () => {
    const library = await open();
    await add(library);
    const entry = only(library);
    const restored: Promise<unknown>[] = [];
    refuse = () => {
      if (restored.length === 0) restored.push(library.restore(only(library)));
      return null;
    };
    await library.remove(entry);
    await device.idle();
    await Promise.all(restored);
    await flush(library);
    expect(sent.slice(1)).toEqual([
      { signed: false, deleted: true },
      { signed: true, deleted: false },
    ]);
  });

  it('聞けない間も、ほかの種類の記録は送る', async () => {
    accepts = 'too-many-requests';
    const library = await open();
    await library.edit().save(input());
    await library.edit().save(watering);
    await device.idle();
    expect(sent).toEqual([{ signed: false, deleted: false }]);
  });
});
