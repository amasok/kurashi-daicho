import { addDays, type CalendarDate, dateInJapan } from '@torisetsu/domain/library';
import { isPushEndpoint, reminderDays } from '@torisetsu/domain/reminder';
import {
  blankView,
  type DeadlineIndex,
  type Kept,
  type PushView,
  type RecordPosition,
  ReminderError,
  type ReminderErrorCode,
  type ReminderPorts,
  type ServerReminder,
  type SettledProduct,
  type SettledVault,
} from './ports.ts';
import { signalKey, vaultOfKey } from './progress.ts';
import { CLOSED, receivesNotices, type ReminderProblem, type ReminderState } from './state.ts';

/** 続けて計算してよい長さ (ミリ秒)。超えたら、画面に順番を譲る */
const SLICE = 8;
/**
 * 期限の名前を出すために、何日先まで、1 日にいくつまで、記録の ID を端末に置くか。
 * 通知に出すのは 3 つまで。ほかにもあることが分かるように、1 つ多く置く (app/push/compose.ts)
 */
const NAMED_AHEAD_DAYS = 90;
const NAMED_A_DAY = 4;

export interface ReminderAccount {
  readonly accountId: string;
  /** この端末を覚えている。覚えなければ、端末には何も置かず、通知も受けられない */
  readonly remembered: boolean;
}

/** 開いているアカウント。閉じたら、待っていた処理の結果は使わない */
interface Opened {
  readonly account: ReminderAccount;
  publicKey: string | null;
  vaults: Map<string, { readonly wanted: boolean; readonly current: RecordPosition | null }>;
  /** 端末に置けないときに、開いている間だけ覚える */
  kept: Kept | null;
  /** 上限に達した日 (UTC)。次の日まで、宛先を自動では書かない */
  fullOn: string | null;
  /** 保管庫の ID ごとの、上限に達した日 (UTC) */
  readonly fullVaults: Map<string, string>;
  /** 保管庫の ID ごとの、比べ終わった記録の番号と日付 */
  readonly compared: Map<string, string>;
  delivering: boolean;
  deliverAgain: boolean;
  /** 押したが、まだ書いていない切り替え。保管庫の ID ごとの、切るか */
  readonly switches: Map<string, boolean>;
  saving: boolean;
  /** 保管庫の ID ごとの、知らせる日と記録。期限の名前を出すときだけ計算する */
  readonly named: Map<
    string,
    { readonly place: string; readonly days: ReadonlyMap<CalendarDate, readonly string[]> }
  >;
  naming: boolean;
  nameAgain: boolean;
}

export type Reminder = ReturnType<typeof createReminder>;

/** 期限の通知の、端末の側。宛先の登録と、知らせる日を送ること */
export function createReminder(ports: ReminderPorts) {
  const { api, push, memory } = ports;
  const listeners = new Set<() => void>();
  let state = CLOSED;
  let opened: Opened | null = null;
  let refreshing: Promise<void> | null = null;

  const update = (change: Partial<ReminderState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
    const { muted } = change;
    // 通知を受けた Service Worker は、localStorage を読めない
    if (muted && opened) void changeView(opened, (view) => ({ ...view, muted }));
  };
  const today = () => new Date(ports.now()).toISOString().slice(0, 10);

  function read({ account: { accountId, remembered }, kept }: Opened): Kept {
    const found = kept ?? (remembered ? memory.load() : null);
    return found?.accountId === accountId ? found : { accountId, device: null, sent: {} };
  }

  /** @returns 端末に覚えられたら true */
  function write(mine: Opened, change: Partial<Kept>): boolean {
    const next = { ...read(mine), ...change };
    const saved = mine.account.remembered && memory.save(next);
    mine.kept = saved ? null : next;
    return saved;
  }

  /** 切った保管庫に、まだ書いていない切り替えを足す。ほかのタブで切ったものを、消さないため */
  function mutedWith({ switches }: Opened, muted: readonly string[]): readonly string[] {
    const others = muted.filter((id) => !switches.has(id));
    return [...others, ...[...switches].filter(([, isMuted]) => isMuted).map(([id]) => id)];
  }

  function open(account: ReminderAccount): void {
    const before = opened?.account;
    if (before?.accountId === account.accountId && before.remembered === account.remembered) return;
    const mine: Opened = {
      account,
      publicKey: null,
      vaults: new Map(),
      kept: null,
      fullOn: null,
      fullVaults: new Map(),
      compared: new Map(),
      delivering: false,
      deliverAgain: false,
      switches: new Map(),
      saving: false,
      named: new Map(),
      naming: false,
      nameAgain: false,
    };
    opened = mine;
    refreshing = null;
    const { device } = read(mine);
    update({
      ...CLOSED,
      remembered: account.remembered,
      permission: push.permission(),
      on: device !== null,
      broken: device !== null && device.endpoint === null,
      muted: device?.muted ?? [],
      answered: memory.answered(),
    });
    void tidy();
    void readNames(mine);
  }

  function close(): void {
    if (!opened) return;
    opened = null;
    refreshing = null;
    update(CLOSED);
  }

  /** 鍵がこの端末から消えた人の宛先を捨てる。オフラインでログアウトしても、次の人に届かないように */
  const tidy = (): Promise<void> =>
    ports
      .exclusive(async () => {
        const kept = memory.load();
        if (!kept) return;
        const accountIds = await ports.remembered();
        if (!accountIds || accountIds.includes(kept.accountId)) return;
        // 捨てられなければ、印を残して、次の機会にまた捨てる
        await push.drop();
        memory.clear();
      })
      .catch(() => undefined);

  /** サーバーの様子を聞き、宛先が変わっていれば登録し直し、知らせる日を送る。開いたときに呼ぶ */
  function refresh(): Promise<void> {
    const mine = opened;
    if (!mine) return Promise.resolve();
    if (refreshing) return refreshing;
    void readNames(mine);
    const next = ports
      .exclusive(async () => {
        if (mine !== opened) return;
        const found = await api.load();
        // 待つ間に閉じたら、宛先にも触らない
        if (mine !== opened) return;
        await settle(mine, found);
      })
      .catch((error: unknown) => {
        const code = failed(error);
        if (mine !== opened) return;
        if (code === 'closed') update({ status: 'unavailable' });
        else if (state.status !== 'ready') update({ status: 'failed' });
      })
      .finally(() => {
        if (refreshing === next) refreshing = null;
        if (mine === opened) deliver();
      });
    refreshing = next;
    return next;
  }

  async function settle(mine: Opened, found: ServerReminder): Promise<void> {
    mine.publicKey = found.publicKey;
    mine.compared.clear();
    mine.vaults = new Map(found.vaults.map(({ id, ...vault }) => [id, vault]));
    forgetLost(mine);
    const permission = push.permission();
    if (found.publicKey === null) {
      update({ status: 'unavailable', permission });
      return;
    }
    if (!mine.account.remembered) {
      update({ status: 'ready', permission });
      return;
    }
    const { device } = read(mine);
    const current = await push.current().catch(() => null);
    if (!device) {
      // 途中で止まったか、前の人のもの。届かないようにする
      if (current) await push.drop().catch(() => undefined);
      if (found.subscription) await api.removeSubscription().catch(() => undefined);
      if (mine === opened) update({ status: 'ready', permission, on: false, broken: false });
      return;
    }
    const muted = found.subscription?.mutedVaultIds ?? device.muted;
    // 聞いている間に押したものは、この後に書く。画面では、もう変わっている
    const shown = () => mutedWith(mine, muted);
    if (permission !== 'granted') {
      if (found.subscription) await api.removeSubscription().catch(() => undefined);
      if (mine !== opened) return;
      write(mine, { device: { endpoint: null, muted } });
      update({ status: 'ready', permission, on: true, broken: true, muted: shown() });
      return;
    }
    // サーバーが宛先を消していたら、その宛先にはもう届かない。鍵が替わったときも作り直す
    const isUsable =
      found.subscription !== null &&
      current !== null &&
      (current.publicKey === null || current.publicKey === found.publicKey);
    if (isUsable && device.endpoint === (await markOf(current.endpoint))) {
      if (mine !== opened) return;
      write(mine, { device: { ...device, muted } });
      if (!device.signals && mine.fullOn !== today() && (await receivesSignals())) {
        if (mine !== opened) return;
        // 書けなくても、期限の通知は、前の宛先のまま届く
        if ((await register(mine, muted, false)) !== null) {
          write(mine, { device: { ...device, muted } });
        }
        if (mine !== opened) return;
      }
      update({
        status: 'ready',
        permission,
        on: true,
        broken: false,
        muted: shown(),
        problem: null,
      });
      return;
    }
    if (mine !== opened) return;
    if (mine.fullOn === today()) {
      update({ status: 'ready', permission, on: true, broken: true, muted: shown() });
      return;
    }
    const problem = await register(mine, muted, !isUsable);
    if (mine !== opened) return;
    update({
      ...{ status: 'ready', permission, on: true, broken: problem !== null },
      ...{ muted: shown(), problem },
    });
  }

  /**
   * サーバーから消えた分は、送った印も捨てて、送り直す。
   * 聞いた直後に捨てるので、この後に残っている印は、サーバーにあるものか、それより新しい
   */
  function forgetLost(mine: Opened): void {
    const { sent } = read(mine);
    const kept = Object.entries(sent).filter(([id, { change }]) => {
      const vault = mine.vaults.get(id);
      return !vault || (vault.current !== null && vault.current.change >= change);
    });
    if (kept.length < Object.keys(sent).length) write(mine, { sent: Object.fromEntries(kept) });
  }

  /** この端末は、リマインダーの合図も受けられる。切なら、Service Worker にも聞かない */
  const receivesSignals = async (): Promise<boolean> =>
    (await ports.acceptsSignals().catch(() => false)) &&
    (await push.receivesSignals().catch(() => false));

  /**
   * 宛先をサーバーに書く。済むまでは、書けていない印にしておく
   * @param fresh 前の宛先を使わずに、作り直す
   */
  async function register(
    mine: Opened,
    muted: readonly string[],
    fresh: boolean,
  ): Promise<ReminderProblem | null> {
    const { publicKey } = mine;
    if (publicKey === null) return 'closed';
    if (!write(mine, { device: { endpoint: null, muted } })) return 'not-kept';
    let endpoint: string;
    try {
      const current = fresh ? null : await push.current();
      ({ endpoint } = current ?? (await push.subscribe(publicKey)));
    } catch {
      return 'not-subscribed';
    }
    if (!isPushEndpoint(endpoint)) {
      await push.drop().catch(() => undefined);
      return 'unknown-service';
    }
    const mark = await markOf(endpoint);
    const signals = await receivesSignals();
    // 待つ間に閉じていたら、書かない
    if (mine !== opened) return 'trouble';
    try {
      await api.putSubscription(endpoint, muted, signals);
    } catch (error) {
      const code = failed(error);
      if (code === 'daily-limit') mine.fullOn = today();
      return code;
    }
    // 待つ間にログアウトしていたら、この後の片付けが、印を見て宛先を捨てる
    write(mine, { device: { endpoint: mark, muted, ...(signals && { signals }) } });
    for (const [id, vault] of mine.vaults) {
      if (!muted.includes(id)) mine.vaults.set(id, { ...vault, wanted: true });
    }
    mine.compared.clear();
    return null;
  }

  /** この端末に知らせる。許可を求めるので、人が押したときに、待たずに呼ぶ */
  async function turnOn(): Promise<void> {
    const mine = opened;
    if (!mine || state.busy || state.status !== 'ready' || !mine.account.remembered) return;
    const asked = push.ask();
    memory.answer();
    update({ busy: true, problem: null, answered: true });
    const permission = await asked.catch(() => push.permission());
    if (mine !== opened) return;
    if (permission !== 'granted') {
      update({
        ...{ busy: false, permission },
        problem: permission === 'default' ? 'dismissed' : null,
      });
      return;
    }
    const was = state.on;
    const problem = await ports
      .exclusive(async () => {
        if (mine !== opened) return null;
        const found = await register(mine, mutedWith(mine, read(mine).device?.muted ?? []), true);
        // はじめて入れられなかったときは、入れていないことにする。入れてあったものは、次にまた試す
        if (found !== null && !was) {
          await push.drop().catch(() => undefined);
          write(mine, { device: null });
        }
        return found;
      })
      .catch((): ReminderProblem => 'trouble');
    if (mine !== opened) return;
    const on = problem === null || was;
    const muted = mutedWith(mine, read(mine).device?.muted ?? []);
    update({ busy: false, permission, on, broken: on && problem !== null, muted, problem });
    deliver();
  }

  /** この端末に知らせない */
  async function turnOff(): Promise<void> {
    const mine = opened;
    if (!mine || state.busy) return;
    update({ busy: true, problem: null });
    const problem = await ports
      .exclusive(async () => {
        if (mine !== opened) return null;
        // どちらか片方でもできれば、もう届かない。残ったほうは、次に開いたときに片付ける
        const dropped = await push.drop().then(
          () => null,
          (): ReminderProblem => 'trouble',
        );
        const removed = await api.removeSubscription().then(() => null, failed);
        if (dropped !== null && removed !== null) return removed;
        write(mine, { device: null });
        return null;
      })
      .catch((): ReminderProblem => 'trouble');
    if (mine !== opened) return;
    if (problem === null) {
      mine.switches.clear();
      void changeView(mine, withoutNames);
    }
    update({
      ...{ busy: false, problem },
      ...(problem === null && { on: false, broken: false, muted: [], names: false }),
    });
  }

  /**
   * 試しの通知を、この端末だけで出す。サーバーは通さない
   * @returns 頼めなければ false
   */
  async function tryNotice(): Promise<boolean> {
    return receivesNotices(state) && (await push.tryNotice().catch(() => false));
  }

  /** 1 つの保管庫を、この端末で切るか入れる。続けて押したら、最後のものだけを書く */
  function mute(vaultId: string, muted: boolean): void {
    const mine = opened;
    if (!mine || state.busy || !state.on || state.broken) return;
    mine.switches.set(vaultId, muted);
    update({ muted: mutedWith(mine, state.muted), problem: null });
    if (!mine.saving) void saveMuted(mine);
  }

  async function saveMuted(mine: Opened): Promise<void> {
    mine.saving = true;
    while (mine === opened && mine.switches.size > 0) {
      const problem = await ports
        .exclusive(async () => {
          const { device } = read(mine);
          const muted = mutedWith(mine, device?.muted ?? []);
          mine.switches.clear();
          if (mine !== opened || !device) return null;
          const found = await register(mine, muted, false);
          if (found !== null) write(mine, { device });
          return found;
        })
        .catch((): ReminderProblem => 'trouble');
      if (mine !== opened) break;
      if (problem !== null) mine.switches.clear();
      const muted = mutedWith(mine, read(mine).device?.muted ?? []);
      update({ muted, ...(problem !== null && { problem }) });
    }
    mine.saving = false;
    if (mine === opened) deliver();
  }

  /**
   * 端末に置く、通知を受けたときに読むもの (`push-view`) を直す。同じなら書かない
   * @returns 置けなければ false
   */
  async function changeView(mine: Opened, next: (view: PushView) => PushView): Promise<boolean> {
    const { accountId, remembered } = mine.account;
    if (!remembered) return false;
    try {
      const stored = await ports.store.update(accountId, (found) => {
        const changed = next(found ?? blankView(accountId));
        const view = changed.deadlines
          ? { ...changed, deadlines: indexOf(mine, changed) }
          : changed;
        return found && JSON.stringify(found) === JSON.stringify(view) ? found : view;
      });
      return stored !== null;
    } catch {
      return false;
    }
  }

  /** 日ごとの、知らせる記録。まだ計算していない保管庫の分は、前のものを後ろに残す */
  function indexOf(mine: Opened, { muted = [], deadlines = {} }: PushView): DeadlineIndex {
    const first = dateInJapan(ports.now());
    const last = addDays(first, NAMED_AHEAD_DAYS);
    const found = new Map<string, string[]>();
    const add = (day: string, keys: readonly string[]) => {
      if (day < first || day > last) return;
      const known = found.get(day) ?? [];
      const shown = keys.filter((key) => !muted.includes(vaultOfKey(key)));
      const all = [...known, ...shown].slice(0, NAMED_A_DAY);
      if (all.length > 0) found.set(day, all);
    };
    for (const { days } of mine.named.values()) {
      for (const [day, keys] of days) add(day, keys);
    }
    for (const [day, keys] of Object.entries(deadlines)) {
      add(
        day,
        keys.filter((key) => !mine.named.has(vaultOfKey(key))),
      );
    }
    return Object.fromEntries([...found].sort(([a], [b]) => (a < b ? -1 : 1)));
  }

  /** 期限の名前を出すかを、端末から読む。ほかのタブで変えたかもしれない */
  async function readNames(mine: Opened): Promise<void> {
    if (!mine.account.remembered) return;
    const before = state.names;
    const view = await ports.store.load(mine.account.accountId).catch(() => null);
    const names = view?.deadlines !== undefined;
    // 読む間に押したものを、前の値に戻さない
    if (mine !== opened || state.names !== before) return;
    if (names !== before) update({ names });
    nameDeadlines();
  }

  /** 通知に、期限の名前を出すか。この端末だけの設定で、つながっていなくても変えられる */
  async function showNames(names: boolean): Promise<void> {
    const mine = opened;
    if (!mine || state.busy || !state.on || state.broken) return;
    update({ names, problem: null });
    const isKept = await changeView(mine, (view) =>
      names ? { ...view, deadlines: view.deadlines ?? {} } : withoutNames(view),
    );
    if (mine !== opened) return;
    if (isKept) nameDeadlines();
    else update({ names: !names, problem: 'not-kept' });
  }

  /** 記録か日付が変わった保管庫の、知らせる日ごとの記録を計算し直す */
  function nameDeadlines(): void {
    const mine = opened;
    if (!mine || !state.names) return;
    if (mine.naming) {
      mine.nameAgain = true;
      return;
    }
    const settled = ports.settled();
    if (settled.length === 0) return;
    // 抜けた保管庫の分が、ほかの保管庫の枠をふさがないように
    const gone = [...mine.named.keys()].filter((id) => !settled.some((vault) => vault.id === id));
    for (const id of gone) mine.named.delete(id);
    const changed = settled.filter((vault) => mine.named.get(vault.id)?.place !== placeOf(vault));
    if (changed.length + gone.length === 0) return;
    mine.naming = true;
    void (async () => {
      for (const vault of changed) {
        const place = placeOf(vault);
        const days = await recordsByDay(vault);
        if (mine !== opened) return;
        mine.named.set(vault.id, { place, days });
      }
      await changeView(mine, (view) => view);
    })().finally(() => {
      mine.naming = false;
      if (!mine.nameAgain) return;
      mine.nameAgain = false;
      nameDeadlines();
    });
  }

  async function recordsByDay({ id: vaultId, products }: SettledVault) {
    const found = new Map<CalendarDate, readonly string[]>();
    const last = addDays(dateInJapan(ports.now()), NAMED_AHEAD_DAYS);
    await eachDays(products(), (days, id) => {
      for (const day of days) {
        if (day > last) break;
        const known = found.get(day) ?? [];
        if (known.length < NAMED_A_DAY) found.set(day, [...known, signalKey(vaultId, id)]);
      }
    });
    return found;
  }

  /** 比べていない保管庫 */
  const waiting = (mine: Opened): readonly SettledVault[] =>
    mine.publicKey === null
      ? []
      : ports.settled().filter((vault) => {
          const known = mine.vaults.get(vault.id);
          return (
            known?.wanted === true &&
            mine.fullVaults.get(vault.id) !== today() &&
            mine.compared.get(vault.id) !== placeOf(vault)
          );
        });
  /** 日付が変わったときも、比べ直す */
  const placeOf = ({ generation, change }: RecordPosition) =>
    [generation, change, dateInJapan(ports.now())].join(' ');

  /** 知らせる日が前と違えば送る。記録を受け取り終えたときに呼ぶ */
  function deliver(): void {
    nameDeadlines();
    const mine = opened;
    // 聞いている間は、答えが届いてから送る
    if (!mine || refreshing) return;
    if (mine.delivering) {
      mine.deliverAgain = true;
      return;
    }
    if (waiting(mine).length === 0) return;
    mine.delivering = true;
    void ports
      .exclusive(async () => {
        for (const vault of waiting(mine)) {
          if (mine !== opened || !(await deliverOne(mine, vault))) return;
        }
      })
      .catch(() => undefined)
      .finally(() => {
        mine.delivering = false;
        if (!mine.deliverAgain) return;
        mine.deliverAgain = false;
        if (mine === opened) deliver();
      });
  }

  /** @returns 次の保管庫へ進んでよければ true */
  async function deliverOne(mine: Opened, vault: SettledVault): Promise<boolean> {
    const { id, generation, change } = vault;
    const known = mine.vaults.get(id);
    if (!known) return true;
    const { current } = known;
    // 送れなくても、記録か日付が変わるか、次に聞くまで、繰り返さない
    mine.compared.set(id, placeOf(vault));
    if (current?.generation === generation && current.change > change) return true;
    const days = await daysOf(vault.products());
    const mark = await markOf(JSON.stringify([generation, days]));
    // 計算の間に、ログアウトしたかもしれない
    if (mine !== opened) return false;
    const sent = read(mine).sent[id];
    const isSame = current?.generation === generation && current.change === change;
    // ほかの端末が、同じ記録から計算して送ってある。端末の数だけ書かないように、印だけを合わせる
    if (isSame && sent?.change !== change) {
      write(mine, { sent: { ...read(mine).sent, [id]: { mark, change } } });
      return true;
    }
    // ほかの端末が、間の記録で違う日を送っていることがある。
    // current が印より古いのは、ほかのタブが送ったとき (forgetLost)
    const isOvertaken = current !== null && sent !== undefined && current.change > sent.change;
    if (sent?.mark === mark && !isOvertaken) return true;
    try {
      await api.putDays(id, { generation, change }, days);
    } catch (error) {
      const code = failed(error);
      if (code === 'daily-limit') mine.fullVaults.set(id, today());
      return code === 'daily-limit' || code === 'outdated' || code === 'read-only';
    }
    // 待つ間に閉じても、送れたことは残す。ログアウトの片付けは、この後に動く
    write(mine, { sent: { ...read(mine).sent, [id]: { mark, change } } });
    mine.vaults.set(id, { ...known, current: { generation, change } });
    return true;
  }

  async function daysOf(products: readonly SettledProduct[]): Promise<readonly CalendarDate[]> {
    const found = new Set<CalendarDate>();
    await eachDays(products, (days) => {
      for (const day of days) found.add(day);
    });
    return [...found].sort();
  }

  /** 1 つの記録ごとに、知らせる日を渡す。数が多くても画面を止めないように、少しずつ計算する */
  async function eachDays(
    products: readonly SettledProduct[],
    use: (days: readonly CalendarDate[], id: string) => void,
  ): Promise<void> {
    const started = ports.now();
    let since = started;
    for (const { id, product } of products) {
      use(reminderDays([product], started), id);
      if (Math.abs(ports.now() - since) < SLICE) continue;
      await ports.pause();
      since = ports.now();
    }
  }

  function failed(error: unknown): ReminderErrorCode {
    const code = error instanceof ReminderError ? error.code : 'trouble';
    if (code === 'unauthenticated') ports.sessionLost();
    return code;
  }

  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: (): ReminderState => state,
    open,
    close,
    tidy,
    refresh,
    deliver,
    turnOn,
    turnOff,
    tryNotice,
    mute,
    showNames,
    /** 端末の設定で許可を変えて、戻ってきたかもしれない */
    recheck(): void {
      const permission = push.permission();
      if (opened && permission !== state.permission) update({ permission });
    },
    /** 「知らせを受け取りますか」を断った。もう出さない */
    decline: (): void => {
      memory.answer();
      update({ answered: true });
    },
  };
}

/** 記録の ID の並びも消す */
function withoutNames(view: PushView): PushView {
  const rest: { -readonly [Name in keyof PushView]: PushView[Name] } = { ...view };
  delete rest.deadlines;
  return rest;
}

async function markOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
