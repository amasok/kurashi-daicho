// 期限の通知の端末の側を試す、偽のサーバーとブラウザ。製品は架空のもの
import type { CalendarDate, Product } from '@torisetsu/domain/library';
import {
  type Kept,
  type Permission,
  type PushTarget,
  type PushView,
  type RecordPosition,
  ReminderError,
  type ReminderErrorCode,
  type ReminderPorts,
  type SettledVault,
} from '../../src/contexts/reminder/application/ports.ts';
import { createReminder } from '../../src/contexts/reminder/index.ts';
import { reminderMemory } from '../../src/contexts/reminder/infrastructure/reminder-memory.ts';

export type Step = 'load' | 'put' | 'remove' | 'days' | 'subscribe' | 'drop';

export const DAY = 24 * 60 * 60_000;
export const NOW = Date.parse('2026-12-28T12:00:00+09:00');
export const [MINE, SHARED] = ['vault-mine', 'vault-shared'];
export const HANAKO = { accountId: 'hanako', remembered: true };

export const product = (dueOn: string, notice = [7]): Product => ({
  ...{ format: 1, name: '架空の浄水器', warranties: [], documents: [], editedAt: 1 },
  deadlines: [{ id: 'due', name: '交換', action: 'renew', dueOn: dueOn as CalendarDate, notice }],
});

/** 1 つの端末と、そのサーバー */
export class Device {
  time = NOW;
  permission: Permission = 'default';
  /** 許可を求めたときの答え */
  answer: Permission = 'granted';
  asked = 0;
  target: PushTarget | null = null;
  made = 0;
  host = 'https://fcm.googleapis.com/fcm/send/';
  readonly values = new Map<string, string>();
  remembered: string[] | null = ['hanako', 'taro'];
  sessionsLost = 0;

  publicKey: string | null = 'key-1';
  row: { endpoint: string; muted: readonly string[]; signals?: true } | null = null;
  /** サーバーと、動いている Service Worker が、リマインダーの合図を扱える */
  signals = { server: false, worker: false };
  readonly wanted = new Set<string>();
  readonly current = new Map<string, RecordPosition>();
  readonly sent: [string, number, readonly string[]][] = [];
  loads = 0;
  dayCalls = 0;
  dropFails = false;
  trials = 0;
  trial = () => Promise.resolve(true);
  puts = 0;
  /** 次からの要求を断る理由 */
  readonly refusals: Partial<Record<'load' | 'put' | 'remove' | 'days', ReminderErrorCode>> = {};
  vaults: SettledVault[] = [this.vault(MINE, 5, product('2027-03-31'))];

  readonly memory = reminderMemory({
    localStorage: {
      getItem: (key: string) => this.values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (this.full) throw new DOMException('いっぱい', 'QuotaExceededError');
        this.values.set(key, value);
      },
      removeItem: (key: string) => void this.values.delete(key),
    } as Storage,
  });
  full = false;
  /** 端末の、鍵と同じ所にあるもの */
  view: PushView | null = null;
  viewWrites = 0;
  #queue: Promise<unknown> = Promise.resolve();

  /** 次の呼び出しを、手で放すまで止める場所 */
  readonly #gates = new Map<Step, { reach: () => void; wait: Promise<void> }>();
  /** サーバーは受け付けるが、答えが届かない要求 */
  readonly lost = new Set<Step>();

  hold(step: Step) {
    let reach = () => {};
    let release = () => {};
    const reached = new Promise<void>((resolve) => (reach = resolve));
    const wait = new Promise<void>((resolve) => (release = resolve));
    this.#gates.set(step, { reach, wait });
    return { reached, release };
  }

  async #pass(step: Step) {
    const gate = this.#gates.get(step);
    if (!gate) return;
    this.#gates.delete(step);
    gate.reach();
    await gate.wait;
  }

  #answer(step: Step) {
    if (this.lost.has(step)) throw new ReminderError('unreachable');
  }

  vault(id: string, change: number, ...products: Product[]): SettledVault {
    return {
      ...{ id, generation: 1, change },
      products: () =>
        products.map((one, index) => ({ id: `${id}-${String(index)}`, product: one })),
    };
  }

  /** タブを開く */
  tab(overrides: Partial<ReminderPorts> = {}) {
    const fail = (kind: keyof typeof this.refusals) => {
      const code = this.refusals[kind];
      if (code) throw new ReminderError(code);
    };
    return createReminder({
      api: {
        load: async () => {
          this.loads += 1;
          await this.#pass('load');
          fail('load');
          return {
            publicKey: this.publicKey,
            subscription: this.row && { mutedVaultIds: this.row.muted },
            vaults:
              this.publicKey === null
                ? []
                : [MINE, SHARED].map((id) => ({
                    ...{ id, wanted: this.isWanted(id) },
                    current: this.current.get(id) ?? null,
                  })),
          };
        },
        putSubscription: async (endpoint, muted, signals) => {
          this.puts += 1;
          await this.#pass('put');
          fail('put');
          this.row = { endpoint, muted, ...(signals && { signals }) };
          this.#answer('put');
        },
        removeSubscription: async () => {
          await this.#pass('remove');
          fail('remove');
          this.row = null;
          this.#answer('remove');
        },
        putDays: async (id, position, days) => {
          this.dayCalls += 1;
          await this.#pass('days');
          fail('days');
          this.sent.push([id, position.change, days]);
          this.current.set(id, position);
          this.#answer('days');
        },
      },
      push: {
        permission: () => this.permission,
        ask: () => {
          this.asked += 1;
          this.permission = this.answer;
          return Promise.resolve(this.answer);
        },
        current: () => Promise.resolve(this.target),
        subscribe: async (publicKey) => {
          this.made += 1;
          await this.#pass('subscribe');
          this.target = { endpoint: `${this.host}${String(this.made)}`, publicKey };
          return this.target;
        },
        drop: async () => {
          await this.#pass('drop');
          if (this.dropFails) throw new Error('宛先を捨てられない');
          this.target = null;
        },
        receivesSignals: () => Promise.resolve(this.signals.worker),
        tryNotice: () => {
          this.trials += 1;
          return this.trial();
        },
      },
      acceptsSignals: () => Promise.resolve(this.signals.server),
      memory: this.memory,
      store: {
        load: (accountId) => Promise.resolve(this.view?.accountId === accountId ? this.view : null),
        update: (accountId, change) => {
          if (!this.remembered?.includes(accountId)) return Promise.resolve(null);
          const found = this.view?.accountId === accountId ? this.view : null;
          const next = change(found);
          if (next !== found) this.viewWrites += 1;
          this.view = next;
          return Promise.resolve(next);
        },
      },
      settled: () => this.vaults,
      remembered: () => Promise.resolve(this.remembered),
      exclusive: (work) => {
        const turn = this.#queue.then(work);
        this.#queue = turn.catch(() => undefined);
        return turn;
      },
      pause: () => Promise.resolve(),
      sessionLost: () => (this.sessionsLost += 1),
      now: () => this.time,
      ...overrides,
    });
  }

  isWanted(id: string) {
    return this.wanted.has(id) || (this.row !== null && !this.row.muted.includes(id));
  }

  /** 待っている処理が、すべて終わるまで */
  async idle() {
    for (let quiet = 0; quiet < 3; quiet += 1) {
      const turn = this.#queue;
      await turn;
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (turn !== this.#queue) quiet = -1;
    }
  }

  async open(account = HANAKO) {
    const reminder = this.tab();
    reminder.open(account);
    await reminder.refresh();
    await this.idle();
    return reminder;
  }

  async subscribed() {
    const reminder = await this.open();
    await reminder.turnOn();
    await this.idle();
    return reminder;
  }

  get kept() {
    return JSON.parse(this.values.get('torisetsu-reminder') ?? 'null') as Kept | null;
  }
}
