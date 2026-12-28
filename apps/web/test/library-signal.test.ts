// リマインダーの記録と一緒に、合図の決まりを送ること。中身は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import { LibraryError, type LibraryErrorCode } from '../src/contexts/library/application/ports.ts';
import { newInput } from '../src/contexts/library/application/product-input.ts';
import { type Library, type LibraryAccount } from '../src/contexts/library/index.ts';
import type { CalendarDate } from '@torisetsu/domain/library';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';

const TODAY = '2026-12-28' as CalendarDate;

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let accepts: boolean | LibraryErrorCode;
let written: [string, unknown][];
let refusals: number;
/** 送った要求ごとの、合図が付いていたか */
let sent: { id: string; signed: boolean; writeId: string }[];
let refuse: (signed: boolean) => LibraryErrorCode | null;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  [accepts, written, refusals, sent, refuse] = [true, [], 0, [], () => null];
  device.signals = {
    accepts: () =>
      typeof accepts === 'string'
        ? Promise.reject(new LibraryError(accepts))
        : Promise.resolve(accepts),
    written: (_vault, id, schedule) => written.push([id, schedule]),
    unavailable: () => (refusals += 1),
  };
});

async function open(): Promise<Library> {
  const library = device.tab({
    api: {
      ...server.api,
      put: (vaultId, write) => {
        const signed = write.signal !== undefined;
        sent.push({ id: write.productId, signed, writeId: write.writeId });
        const code = refuse(signed);
        return code ? Promise.reject(new LibraryError(code)) : server.api.put(vaultId, write);
      },
    },
  });
  library.open(hanako);
  await library.sync();
  return library;
}

const todo = {
  ...newInput('todo', TODAY),
  name: '植木に水をやる',
};
const watering = {
  ...todo,
  schedule: { ...todo.schedule, repeat: 'daily', time: '07:15', to: ['hanako'] },
} as const;

async function add(library: Library, what = watering as ReturnType<typeof input>) {
  expect(await library.edit().save(what)).toMatchObject({ status: 'saved' });
  await flush(library);
}

describe('合図を付ける', () => {
  it('リマインダーだけに付け、文は渡さない。消したら、合図もなくなる', async () => {
    const library = await open();
    await add(library);
    await add(library, input());
    expect(sent.map(({ signed }) => signed)).toEqual([true, false]);
    expect(written).toHaveLength(1);
    expect(JSON.stringify(written)).not.toContain('植木');
    const entry = library.state().entries.find(({ product }) => product.kind === 'todo');
    if (!entry) throw new Error('ない');
    await library.remove(entry);
    await flush(library);
    expect(written.at(-1)).toEqual([entry.id, null]);
  });

  it('使えないと分かっていれば、付けずに送る', async () => {
    accepts = false;
    const library = await open();
    await add(library);
    expect(sent).toMatchObject([{ signed: false }]);
    expect(only(library).waiting).toBeNull();
  });

  it('使えるかを聞けなければ、まだ送らず、聞けたら送る', async () => {
    accepts = 'unreachable';
    const library = await open();
    await library.edit().save(watering);
    await device.idle();
    expect(sent).toEqual([]);
    accepts = true;
    await device.retry();
    expect(sent).toMatchObject([{ signed: true }]);
  });

  it.each<LibraryErrorCode>(['signal-unavailable', 'rejected'])(
    '%s で断られたら、合図を外して、同じ送信の ID で届ける',
    async (code) => {
      refuse = (signed) => (signed ? code : null);
      const library = await open();
      await add(library);
      expect(sent.map(({ signed }) => signed)).toEqual([true, false]);
      expect(sent[0]?.writeId).toBe(sent[1]?.writeId);
      expect(only(library)).toMatchObject({ waiting: null, version: 1 });
      expect(refusals).toBe(code === 'rejected' ? 0 : 1);
    },
  );

  it('数の上限なら、記録ごと脇に置いて伝える', async () => {
    refuse = (signed) => (signed ? 'too-many-reminders' : null);
    const library = await open();
    await library.edit().save(watering);
    await device.idle();
    expect(only(library).waiting).toMatchObject({ step: 'refused', reason: 'too-many-reminders' });
  });

  it('合図の 1 日の上限に達しても、ほかの記録は送る', async () => {
    const library = await open();
    refuse = (signed) => (signed ? 'daily-limit' : null);
    await library.edit().save(watering);
    await library.edit().save({ ...watering, name: 'ごみを出す' });
    await library.edit().save(input());
    await device.idle();
    const { entries } = library.state();
    expect(entries.filter(({ waiting }) => waiting).map(({ product }) => product.kind)).toEqual([
      'todo',
      'todo',
    ]);
  });
});

describe('リマインダーの記録', () => {
  it('戻すと、いまから先の回だけにする', async () => {
    const library = await open();
    await add(library);
    const from = only(library).product.schedule?.from ?? Infinity;
    await library.remove(only(library));
    await flush(library);
    device.skew += 60_000;
    await library.restore(only(library));
    expect(only(library).product.schedule?.from).toBeGreaterThan(from);
  });

  it('「もう一度知らせる」は、始まりをいまにする', async () => {
    const library = await open();
    await add(library);
    server.time += 86_400_000;
    expect(await library.signalAgain(only(library))).toBeNull();
    expect(only(library).product.schedule?.from).toBe(server.time);
  });

  it('もう先の回がない 1 回だけのものは、「もう一度知らせる」でも回を残す', async () => {
    const library = await open();
    const date = new Date(server.time + 9 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
    const once = { ...watering, schedule: { ...watering.schedule, repeat: 'once', date } } as const;
    await add(library, once);
    const { from } = only(library).product.schedule ?? {};
    server.time += 3 * 86_400_000;
    expect(await library.signalAgain(only(library))).toBeNull();
    expect(only(library).product.schedule?.from).toBe((from ?? 0) - 1);
    // 合図を付けて書き直す
    await flush(library);
    expect(sent.map(({ signed }) => signed)).toEqual([true, true]);
    expect(only(library).waiting).toBeNull();
  });

  it('時刻を変えたときだけ、始まりをいまにする', async () => {
    const library = await open();
    await add(library);
    const from = only(library).product.schedule?.from ?? Infinity;
    device.skew += 60_000;
    const save = async (part: object) => {
      const editor = library.edit(only(library).id);
      const schedule = { ...watering.schedule, ...part };
      expect(await editor.save({ ...watering, schedule })).toMatchObject({ status: 'saved' });
      return only(library).product.schedule;
    };
    expect(await save({ again: 3, showsText: false })).toMatchObject({
      ...{ from, again: 3, hidesText: true },
    });
    expect((await save({ time: '08:00' }))?.from).toBeGreaterThan(from);
  });

  it('送り終えたものだけを、合図と比べる相手にする', async () => {
    const library = await open();
    await add(library);
    const { id } = only(library);
    const vaultId = hanako.vaults[0]?.id ?? '';
    expect(library.sentReminders()).toMatchObject([{ id, vaultId, version: 1 }]);
    expect(library.recordState(vaultId, id)).toBe('sent');
    expect(library.recordState(vaultId, 'none')).toBe('gone');
    accepts = 'unreachable';
    await library.edit(id).save({ ...watering, name: '花に水をやる' });
    expect(library.sentReminders()).toEqual([]);
    expect(library.recordState(vaultId, id)).toBe('waiting');
  });

  it('CSV には出さず、ZIP の JSON には入れる', async () => {
    const library = await open();
    await add(library);
    await add(library, input());
    const { csv, json } = await exportedBy(library.exportAll());
    expect(csv).toContain('ほしぞら炊飯器');
    expect(csv).not.toContain('植木');
    expect(JSON.stringify(json)).toContain('植木');
  });
});
