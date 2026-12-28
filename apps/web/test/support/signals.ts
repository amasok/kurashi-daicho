// リマインダーの端末の側を試す、偽のサーバーと端末。中身は架空のもの
import type { Schedule } from '@torisetsu/domain/library';
import { completeSignal, readSignalSchedule } from '@torisetsu/domain/reminder';
import {
  type PushView,
  ReminderError,
  type ReminderErrorCode,
  type SentReminder,
  type Signal,
} from '../../src/contexts/reminder/application/ports.ts';
import { createSignals } from '../../src/contexts/reminder/index.ts';

export const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;
/** 月曜の朝 */
export const NOW = Date.parse('2026-12-28T09:00:00+09:00');
export const HANAKO = { accountId: 'hanako', remembered: true };

export const daily: Schedule = {
  ...{ repeat: 'daily', time: '08:00', from: NOW - 3 * DAY, again: 1, to: ['hanako'] },
};

export const signalOf = (schedule: Schedule, doneThrough: number | null = null): Signal => ({
  schedule: readSignalSchedule(schedule) ?? null,
  doneThrough,
});

/** サーバーと、1 つの端末 */
export class SignalServer {
  time = NOW;
  enabled = true;
  accountId = 'hanako';
  readonly signals = new Map<string, Signal>();
  /** 受け付けた「やった」 */
  readonly completed: [string, number][] = [];
  calls = 0;
  loads = 0;
  refusal: ReminderErrorCode | null = null;
  loadRefusal: ReminderErrorCode | null = null;
  /** 聞かれた答えを、手で放すまで止める */
  gate: Promise<void> | null = null;
  /** 「やった」の答えを、手で放すまで止める */
  sending: Promise<void> | null = null;
  sessionsLost = 0;
  reminders: SentReminder[] | null = [];
  states: Record<string, 'sent' | 'waiting' | 'gone'> = {};
  /** 端末に鍵を置いている人 */
  remembered = ['hanako'];
  view: PushView | null = null;
  /** 端末に書けない */
  full = false;
  readonly timers: { delay: number; work: () => void }[] = [];
  #queue: Promise<unknown> = Promise.resolve();

  /** 送り終えたリマインダーを足す */
  add(id: string, schedule: Schedule, signal: Signal | null = signalOf(schedule), version = 1) {
    const others = (this.reminders ?? []).filter((each) => each.id !== id);
    this.reminders = [...others, { vaultId: 'home', id, version, schedule }];
    if (signal) this.signals.set(id, signal);
    else this.signals.delete(id);
  }

  tab() {
    return createSignals({
      api: {
        load: async () => {
          this.loads += 1;
          const { enabled, accountId } = this;
          const signals = [...this.signals].map(([id, signal]) => ({ id, ...signal }));
          await this.gate;
          if (this.loadRefusal) throw new ReminderError(this.loadRefusal);
          return { enabled, accountId, vaults: enabled ? [{ id: 'home', signals }] : [] };
        },
        complete: async (_vaultId, id, through) => {
          this.calls += 1;
          await this.sending;
          const signal = this.signals.get(id);
          if (this.refusal) throw new ReminderError(this.refusal);
          if (!signal?.schedule) throw new ReminderError('closed');
          const found = completeSignal(signal.schedule, { nextAt: null }, through);
          const doneThrough = Math.max(signal.doneThrough ?? 0, found?.doneThrough ?? 0);
          this.signals.set(id, { ...signal, doneThrough });
          this.completed.push([id, through]);
        },
      },
      store: {
        load: (accountId) =>
          Promise.resolve(
            this.remembered.includes(accountId) && this.view?.accountId === accountId
              ? this.view
              : null,
          ),
        update: (accountId, change) => {
          if (this.full) return Promise.reject(new Error('空きがない'));
          if (!this.remembered.includes(accountId)) return Promise.resolve(null);
          this.view = change(this.view?.accountId === accountId ? this.view : null);
          return Promise.resolve(this.view);
        },
      },
      reminders: () => this.reminders,
      recordState: (_vaultId, id) => this.states[id] ?? 'sent',
      exclusive: (work) => {
        const turn = this.#queue.then(work);
        this.#queue = turn.catch(() => undefined);
        return turn;
      },
      later: (delay, work) => {
        const timer = { delay, work };
        this.timers.push(timer);
        return () => {
          const index = this.timers.indexOf(timer);
          if (index >= 0) this.timers.splice(index, 1);
        };
      },
      sessionLost: () => (this.sessionsLost += 1),
      now: () => this.time,
    });
  }

  async open(account = HANAKO) {
    const signals = this.tab();
    signals.open(account);
    await signals.refresh();
    await this.idle();
    return signals;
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

  /** 送り直しの時刻が来た */
  async retry() {
    for (const { work } of this.timers.splice(0)) work();
    await this.idle();
  }
}
