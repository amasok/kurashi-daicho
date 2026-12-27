// 端末を無作為に動かし、変更が黙って消えないことを確かめる。製品は架空のもの
import type { Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import type { LibraryErrorCode } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import { FakeDevice, FakeLibraryServer, flush, input, newAccount } from './support/library.ts';

const FIELDS = ['name', 'nickname', 'maker', 'model', 'note'] as const;
type Field = (typeof FIELDS)[number];

/** 同じ種なら、同じ操作列になる */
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

/**
 * 変更には 1 つずつ違う値を付ける。値が消えてよいのは、その値を見た人が別の値に替えたか、
 * 選んで捨てたときだけ。それ以外で消えたら失敗にする。
 */
class World {
  readonly server = new FakeLibraryServer();
  readonly devices: { device: FakeDevice; tabs: Library[] }[] = [];
  /** 本人が、見たうえで替えたか捨てた値 */
  readonly given = new Set<string>();
  readonly made = new Set<string>();
  readonly log: string[] = [];
  readonly #random: ReturnType<typeof randomOf>;
  readonly #account: LibraryAccount;
  #count = 0;
  #backup = new Map(this.server.products);

  constructor(seed: number, account: LibraryAccount) {
    this.#random = randomOf(seed);
    this.#account = account;
  }

  async start() {
    for (let count = 0; count < 2; count++) {
      const device = new FakeDevice(this.server, [this.#account.accountId]);
      this.devices.push({ device, tabs: [await device.open(this.#account)] });
    }
    await this.#add(this.#tab());
    await this.settle();
  }

  #tab = () => this.#random.pick(this.#random.pick(this.devices).tabs);

  #value(): string {
    const value = `値${String(++this.#count)}`;
    this.made.add(value);
    return value;
  }

  #giveUp(product: Pick<ProductEntry, 'product'>['product'], fields: readonly Field[] = FIELDS) {
    for (const field of fields) {
      const value = product[field];
      if (value !== undefined) this.given.add(value);
    }
  }

  async #add(tab: Library) {
    await tab.edit().save(input({ name: this.#value() }));
  }

  /** 開いてから保存するまでの間に、`between` を挟む */
  async #edit(tab: Library, between: () => Promise<void>) {
    const entries = tab
      .state()
      .entries.filter(({ product, locked }) => product.deletedAt === undefined && !locked);
    if (entries.length === 0) return this.#add(tab);
    const editor = tab.edit(this.#random.pick(entries).id);
    const start = editor.start;
    if (!start) return;
    const field = this.#random.pick(FIELDS);
    const entered = { ...toInput(start), [field]: this.#value() };
    await between();
    let result = await editor.save(entered);
    for (let count = 0; result.status !== 'saved'; count++) {
      if (count > 5) throw new Error('いつまでも保存できない');
      if (result.status === 'failed') throw new Error(`保存できない: ${result.problem}`);
      if (result.status === 'overlapped') {
        const { overlap } = result;
        const side = this.#random.pick(['mine', 'theirs'] as const);
        this.#record(overlap, side);
        const choices = Object.fromEntries(overlap.conflicts.map(({ key }) => [key, side]));
        result = await editor.save(entered, { choices, seen: overlap.seen });
      } else {
        // 完全に消えていたので、見えていた内容で登録し直す
        result = await editor.save(entered);
      }
    }
    this.#giveUp(start, [field]);
  }

  /** 選ばなかったほうの値は、消えてよい */
  #record(
    {
      conflicts,
      mine,
      theirs,
    }: { conflicts: readonly { key: string }[]; mine: Product; theirs: Product },
    side: 'mine' | 'theirs',
  ) {
    const [kept, lost] = side === 'mine' ? [mine, theirs] : [theirs, mine];
    const keys = conflicts.map(({ key }) => key);
    // 消すほうを選んだら、もう片方の変更はすべて捨てる
    if (keys.includes('deletion') && kept.deletedAt !== undefined) {
      this.#giveUp(mine);
      this.#giveUp(theirs);
    } else
      this.#giveUp(
        lost,
        FIELDS.filter((field) => keys.includes(field)),
      );
  }

  async #decide(tab: Library): Promise<boolean> {
    const entry = tab.state().entries.find(({ waiting }) => waiting && waiting.step !== 'send');
    if (!entry?.waiting) return false;
    const { id, waiting, product } = entry;
    if (waiting.step === 'choose') {
      const side = this.#random.pick(['mine', 'theirs'] as const);
      const choices = Object.fromEntries(waiting.conflicts.map(({ key }) => [key, side]));
      if ((await tab.choose(id, waiting.seen, choices)) === null) this.#record(waiting, side);
    } else if (waiting.step === 'gone') {
      if (this.#random.chance(0.7)) await tab.registerAgain(id, waiting.seen);
      else if ((await tab.discard(id, waiting.seen)) === null) this.#giveUp(product);
    } else if (waiting.step === 'refused') await tab.retry(id, waiting.seen);
    else throw new Error(waiting.step);
    return true;
  }

  async step() {
    const { server } = this;
    const random = this.#random;
    const tab = this.#tab();
    const other = this.#tab();
    const steps: Record<string, () => unknown> = {
      add: () => this.#add(tab),
      edit: () => this.#edit(tab, () => Promise.resolve()),
      'edit during a sync': () =>
        this.#edit(tab, async () => {
          await other.sync();
        }),
      'edit during another edit': () =>
        this.#edit(tab, () => this.#edit(other, () => Promise.resolve())),
      'edit during a send': async () => {
        const gate = server.hold('put');
        await this.#edit(tab, () => Promise.resolve());
        await this.#edit(tab, () => Promise.resolve());
        server.before = null;
        gate.release();
      },
      sync: () => tab.sync(),
      'go offline': () => (server.offline = true),
      'come back': async () => {
        server.offline = false;
        await tab.sync();
      },
      'lose a response': () => {
        server.lose('put');
      },
      'fail a request': () => {
        const codes: LibraryErrorCode[] = [
          'unreachable',
          'too-many-requests',
          'trouble',
          'unauthenticated',
          'storage-full',
        ];
        server.fail(random.pick(['put', 'list']), random.pick(codes));
      },
      'open a tab': async () => {
        const place = random.pick(this.devices);
        if (place.tabs.length < 3) place.tabs.push(await place.device.open(this.#account));
      },
      reload: async () => {
        const place = random.pick(this.devices);
        place.tabs.shift()?.close();
        place.tabs.push(await place.device.open(this.#account));
      },
      remove: async () => {
        const entry = tab.state().entries.find(({ product }) => product.deletedAt === undefined);
        // まだ送っていない編集は、消すときに捨てると伝えてある
        if (entry && (await tab.remove(entry)) === null) this.#giveUp(entry.product);
      },
      restore: async () => {
        const entry = tab.state().entries.find(({ product }) => product.deletedAt !== undefined);
        if (entry) await tab.restore(entry);
      },
      retry: () => random.pick(this.devices).device.retry(),
      decide: () => this.#decide(tab),
      'keep a backup': () => {
        this.#backup = new Map(server.products);
      },
      'roll back': () => {
        if (random.chance(0.3)) server.rollBack(this.#backup);
      },
    };
    const name = random.pick(Object.keys(steps));
    this.log.push(name);
    await steps[name]?.();
    if (random.chance(0.5)) await this.idle();
  }

  async idle() {
    for (const { device } of this.devices) await device.idle();
  }

  /** つながった状態で、人が選ぶものがなくなるまで進める */
  async settle() {
    this.server.offline = false;
    for (let round = 0; round < 60; round++) {
      let busy = false;
      for (const { tabs } of this.devices) {
        for (const tab of tabs) {
          await flush(tab);
          await this.idle();
          busy = (await this.#decide(tab)) || tab.state().unsent > 0 || busy;
        }
      }
      if (!busy && round > 0) return;
    }
    throw new Error('いつまでも片付かない');
  }

  values = (tab: Library) =>
    new Set(
      tab.state().entries.flatMap(({ product }) => FIELDS.flatMap((field) => product[field] ?? [])),
    );
}

const SEEDS = Array.from({ length: 30 }, (_, index) => index + 1);

describe('無作為の操作', () => {
  it.each(SEEDS)('変更が黙って消えない: 種 %i', { timeout: 60_000 }, async (seed) => {
    const world = new World(seed, await newAccount('hanako'));
    await world.start();
    for (let count = 0; count < 40; count++) {
      try {
        await world.step();
      } catch (error) {
        throw new Error(`${String(error)}\n${world.log.join(', ')}`, { cause: error });
      }
    }
    await world.settle();
    const tabs = world.devices.flatMap((place) => place.tabs);
    const [first] = tabs;
    if (!first) throw new Error('タブがない');
    const kept = world.values(first);
    const lost = [...world.made].filter((value) => !kept.has(value) && !world.given.has(value));
    expect(lost, world.log.join(', ')).toEqual([]);
    // 送り終われば、どの端末のどのタブでも同じものが見える
    const seen = tabs.map((tab) => [...world.values(tab)].sort());
    for (const values of seen) expect(values, world.log.join(', ')).toEqual(seen[0]);
    expect(world.devices.flatMap(({ device }) => device.store.pending())).toEqual([]);
  });
});
