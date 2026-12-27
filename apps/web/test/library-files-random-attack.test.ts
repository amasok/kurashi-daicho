// 書類の足し引き・消す・戻すと、通信の失敗を無作為に混ぜて、写真が黙って消えないことを確かめる。
// 製品は架空のもの
import { documentsInUse, type ProductDocument } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import type { LibraryErrorCode } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';
import { jpeg } from './support/photos.ts';

function randomOf(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  return {
    chance: (probability: number) => next() < probability,
    pick: <T>(items: readonly T[]): T => {
      const item = items[Math.floor(next() * items.length)];
      if (item === undefined) throw new Error('選べるものがない');
      return item;
    },
  };
}

class World {
  readonly server = new FakeLibraryServer();
  readonly devices: { device: FakeDevice; tab: Library }[] = [];
  /** 足せた書類 */
  readonly made = new Set<string>();
  /** 本人が消したか、捨てた書類 */
  readonly given = new Set<string>();
  readonly log: string[] = [];
  readonly #random: ReturnType<typeof randomOf>;
  readonly #account: LibraryAccount;

  constructor(seed: number, account: LibraryAccount) {
    this.#random = randomOf(seed);
    this.#account = account;
  }

  async start() {
    for (let count = 0; count < 2; count += 1) {
      const device = new FakeDevice(this.server, [this.#account.accountId]);
      this.devices.push({ device, tab: await device.open(this.#account) });
      if (count === 0) {
        const [first] = this.devices;
        await first?.tab.edit().save(input());
        if (first) await flush(first.tab);
      }
    }
  }

  /** 起こさないまま残った失敗を、使い切る */
  async #drain() {
    const { api } = this.server;
    for (let count = 0; count < 40; count += 1) {
      await Promise.allSettled([
        api.registerFile('', { id: 'drain', bytes: -1 }),
        api.arrivedChunks('none'),
        api.putChunk('none', 0, new Uint8Array()),
        api.chunk('none', 0, 0),
        api.removeFile('none'),
        api.put('', {
          ...{ productId: 'none', generation: -1, writeId: 'none', baseVersion: 0 },
          ...{ keyVersion: 1, record: new Uint8Array(), fileIds: [], deleted: false },
        }),
      ]);
    }
    // 上の呼び出しで置いたものは、なくす
    this.server.files.delete('drain');
    this.server.sent.splice(
      0,
      this.server.sent.length,
      ...this.server.sent.filter(({ productId }) => productId !== 'none'),
    );
  }

  async idle() {
    for (const { device } of this.devices) await device.idle();
  }

  #documents = (tab: Library): readonly ProductDocument[] =>
    tab.state().entries[0]?.product.documents ?? [];

  async #add(tab: Library, picture: boolean) {
    const id = tab.state().entries[0]?.id;
    if (!id) return;
    const before = new Set(this.#documents(tab).map((found) => found.id));
    const replaced = tab.state().entries[0]?.product.picture?.documentId;
    const length = this.#random.pick([64, 200, 300]);
    const problem = await tab.addDocument(id, {
      type: 'warranty',
      name: '保証書',
      pages: Array.from({ length: this.#random.pick([1, 2]) }, () => jpeg(800, 600, length)),
      ...(picture && { thumbnail: jpeg(96, 96, length) }),
    });
    if (problem !== null) return;
    for (const found of this.#documents(tab)) if (!before.has(found.id)) this.made.add(found.id);
    // 写真を撮り直すと、前の写真は消したことになる
    if (picture && replaced) this.given.add(replaced);
  }

  async #decide(tab: Library): Promise<void> {
    const entry = tab.state().entries[0];
    if (!entry?.waiting || entry.waiting.step === 'send') return;
    const { id, waiting } = entry;
    const documents = entry.product.documents.map((found) => found.id);
    if (waiting.step === 'choose') {
      const side = this.#random.pick(['mine', 'theirs'] as const);
      const choices = Object.fromEntries(waiting.conflicts.map(({ key }) => [key, side]));
      const lost = waiting.conflicts.flatMap(({ key }) =>
        key.startsWith('document:') ? [key.slice('document:'.length)] : [],
      );
      if ((await tab.choose(id, waiting.seen, choices)) === null) {
        for (const found of lost) this.given.add(found);
      }
    } else if (waiting.step === 'refused') {
      if (this.#random.chance(0.7)) await tab.retry(id, waiting.seen);
      else if ((await tab.sendWithoutFiles(id, waiting.seen)) === null) {
        for (const found of documents) this.given.add(found);
      }
    } else throw new Error(`思わぬ待ち: ${waiting.step}`);
  }

  async step() {
    const { server } = this;
    const random = this.#random;
    const place = random.pick(this.devices);
    const { tab, device } = place;
    const id = tab.state().entries[0]?.id ?? '';
    const inUse = () => {
      const entry = tab.state().entries[0];
      return entry ? documentsInUse(entry.product) : [];
    };
    const removed = () => this.#documents(tab).filter(({ deletedAt }) => deletedAt !== undefined);
    const steps: Record<string, () => unknown> = {
      add: () => this.#add(tab, false),
      picture: () => this.#add(tab, true),
      remove: async () => {
        if (inUse().length === 0) return;
        const found = random.pick(inUse());
        if ((await tab.removeDocument(id, found.id)) === null) this.given.add(found.id);
      },
      restore: async () => {
        if (removed().length > 0) await tab.restoreDocument(id, random.pick(removed()).id);
      },
      purge: async () => {
        if (removed().length > 0) await tab.purgeDocument(id, random.pick(removed()).id);
      },
      rename: async () => {
        if (!id) return;
        const editor = tab.edit(id);
        if (editor.start)
          await editor.save({ ...toInput(editor.start), note: String(this.log.length) });
      },
      sync: () => tab.sync(),
      retry: () => device.retry(),
      decide: () => this.#decide(tab),
      'go offline': () => (server.offline = true),
      'come back': async () => {
        server.offline = false;
        await tab.sync();
      },
      fail: () => {
        const method = random.pick([
          'registerFile',
          'arrivedChunks',
          'putChunk',
          'put',
          'removeFile',
          'chunk',
        ] as const);
        const codes: LibraryErrorCode[] = ['unreachable', 'trouble', 'too-many-requests'];
        if (random.chance(0.5)) server.lose(method);
        else server.fail(method, random.pick(codes));
      },
      reload: async () => {
        tab.close();
        device.timers.clear();
        place.tab = await device.open(this.#account);
      },
      read: async () => {
        const file = inUse()[0]?.files[0];
        if (file) await tab.openFile(id, file);
      },
    };
    const name = random.pick(Object.keys(steps));
    this.log.push(`${String(this.devices.indexOf(place))} ${name}`);
    await steps[name]?.();
    if (random.chance(0.6)) await this.idle();
  }

  async settle() {
    this.server.offline = false;
    await this.#drain();
    for (let round = 0; round < 60; round += 1) {
      let busy = false;
      for (const { tab, device } of this.devices) {
        await device.retry();
        await flush(tab);
        await this.idle();
        await this.#decide(tab);
        busy = tab.state().unsent > 0 || busy;
      }
      if (!busy && round > 1) return;
    }
    const waiting = this.devices.map(({ tab }) => only(tab).waiting?.step);
    throw new Error(`いつまでも片付かない: ${JSON.stringify(waiting)}`);
  }
}

const SEEDS = Array.from({ length: 150 }, (_, index) => index + 1);

describe('写真を混ぜた無作為の操作', () => {
  it.each(SEEDS)('種 %i', { timeout: 60_000 }, async (seed) => {
    const account = await newAccount('hanako');
    const world = new World(seed, account);
    await world.start();
    const why = () => world.log.join(', ');
    for (let count = 0; count < 40; count += 1) {
      try {
        await world.step();
      } catch (error) {
        throw new Error(`${String(error)}\n${why()}`, { cause: error });
      }
    }
    await world.settle().catch((error: unknown) => {
      throw new Error(`${String(error)}\n${why()}`, { cause: error });
    });
    const [first, second] = world.devices.map(({ tab }) => tab);
    if (!first || !second) throw new Error('タブがない');
    const { product } = only(first);
    expect(only(second).product.documents, why()).toEqual(product.documents);
    const kept = new Set(product.documents.map((found) => found.id));
    const lost = [...first.state().lost, ...second.state().lost];
    const silently = [...world.made].filter((id) => !kept.has(id) && !world.given.has(id));
    // 外した知らせを出したものは、黙って消えたのではない
    if (lost.length === 0) expect(silently, why()).toEqual([]);
    // 別の端末で、残った書類がすべて開ける
    const fresh = await new FakeDevice(world.server, ['hanako']).open(account);
    for (const found of documentsInUse(only(fresh).product)) {
      for (const file of found.files) {
        const result = await fresh.openFile(only(fresh).id, file);
        const state = world.server.files.get(file.id);
        const found = state ? [state.chunks.size, state.bytes, state.product !== null] : 'none';
        expect(result, `${JSON.stringify(found)} ${why()}`).toMatchObject({ status: 'opened' });
      }
    }
    for (const { device } of world.devices) {
      expect(device.store.pending(), why()).toEqual([]);
    }
  });
});
