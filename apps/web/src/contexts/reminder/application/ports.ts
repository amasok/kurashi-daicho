import type { NewerProduct, Product, Schedule } from '@torisetsu/domain/library';
import type { SignalSchedule } from '@torisetsu/domain/reminder';

export type ReminderErrorCode =
  | 'unreachable'
  | 'too-many-requests'
  | 'unauthenticated'
  /** 今日、アプリ全体か、その保管庫に書ける回数に達した */
  | 'daily-limit'
  /** サーバーの機能が切か、もうない */
  | 'closed'
  /** 見ることだけができるか、「覚えない」端末 */
  | 'read-only'
  /** 記録が進んでいたか、通知を受ける人がいない。次に受け取った後に、また比べる */
  | 'outdated'
  /** リマインダーの機能が切 */
  | 'signals-off'
  /** 送った形を、サーバーが受け付けない。送り直しても変わらない */
  | 'rejected'
  | 'trouble';

/** サーバーの答え。送った値は持たない */
export class ReminderError extends Error {
  readonly code: ReminderErrorCode;

  constructor(code: ReminderErrorCode) {
    super(code);
    this.code = code;
  }
}

/** 記録を、どこまで受け取ったか */
export interface RecordPosition {
  readonly generation: number;
  readonly change: number;
}

export interface ServerReminder {
  /** 通知を使えなければ null */
  readonly publicKey: string | null;
  /** この端末の宛先。サーバーが消していても null */
  readonly subscription: { readonly mutedVaultIds: readonly string[] } | null;
  /** 書ける保管庫 */
  readonly vaults: readonly {
    readonly id: string;
    /** 通知を受ける人がいる */
    readonly wanted: boolean;
    /** サーバーにある、知らせる日の番号 */
    readonly current: RecordPosition | null;
  }[];
}

/** 失敗は ReminderError */
export interface ReminderApi {
  load(): Promise<ServerReminder>;
  /** @param signals この端末は、リマインダーの合図も受けられる */
  putSubscription(
    endpoint: string,
    mutedVaultIds: readonly string[],
    signals: boolean,
  ): Promise<void>;
  removeSubscription(): Promise<void>;
  putDays(vaultId: string, position: RecordPosition, days: readonly string[]): Promise<void>;
}

/** 通知を出してよいか。`unsupported` は、ブラウザに仕組みがない */
export type Permission = 'unsupported' | 'default' | 'granted' | 'denied';

export interface PushTarget {
  readonly endpoint: string;
  /** 宛先を作ったときの公開鍵。分からなければ null */
  readonly publicKey: string | null;
}

/** ブラウザの通知 */
export interface PushPort {
  permission(): Permission;
  /** 許可を求める。人が押したときに、待たずに呼ぶ。後から呼ぶと、断るブラウザがある */
  ask(): Promise<Permission>;
  current(): Promise<PushTarget | null>;
  /** 前の宛先を捨てて、新しく作る */
  subscribe(publicKey: string): Promise<PushTarget>;
  /** 宛先を捨てる。サーバーが送っても、もう届かない */
  drop(): Promise<void>;
  /** 動いている Service Worker が、リマインダーの合図も受けられる新しいものか。答えがなければ false */
  receivesSignals(): Promise<boolean>;
  /** Service Worker に、数秒後に試しの通知を出すように頼む。古いもので、答えがなければ false */
  tryNotice(): Promise<boolean>;
}

/** 覚えた端末に置くもの。宛先と日付は置かず、比べるための印 (SHA-256) だけにする */
export interface Kept {
  readonly accountId: string;
  /** 本人が、この端末の通知を入れた。`endpoint` は、サーバーに書けた宛先の印 */
  readonly device: {
    readonly endpoint: string | null;
    readonly muted: readonly string[];
    /** リマインダーの合図も受けられると、サーバーに書いた。1 つ前の画面が書き直すと、消える */
    readonly signals?: true;
  } | null;
  /** 保管庫の ID ごとの、最後に送った知らせる日の印と、そのときの記録の番号 */
  readonly sent: Readonly<Record<string, { readonly mark: string; readonly change: number }>>;
}

export interface ReminderMemory {
  load(): Kept | null;
  /** @returns 覚えられなければ false */
  save(kept: Kept): boolean;
  clear(): void;
  /** 「知らせを受け取りますか」に、もう答えた */
  answered(): boolean;
  answer(): void;
}

export interface SettledProduct {
  readonly id: string;
  readonly product: Product | NewerProduct;
}

/** 受け取り終えた、1 つの保管庫の記録 */
export interface SettledVault extends RecordPosition {
  readonly id: string;
  /** サーバーにある版の中身。送信待ちは入らない */
  readonly products: () => readonly SettledProduct[];
}

export interface ReminderPorts {
  readonly api: ReminderApi;
  readonly push: PushPort;
  readonly memory: ReminderMemory;
  readonly store: PushViewStore;
  /** 受け取り終えた保管庫 */
  readonly settled: () => readonly SettledVault[];
  /** リマインダーを使えるか。サーバーに聞き終わるまで待つ */
  readonly acceptsSignals: () => Promise<boolean>;
  /** この端末に鍵を置いているアカウント。だれが戻ってくるか分からなければ null */
  readonly remembered: () => Promise<readonly string[] | null>;
  /** ほかのタブと同時に動かさない */
  readonly exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  /** 画面に順番を譲る */
  readonly pause: () => Promise<void>;
  readonly sessionLost: () => void;
  readonly now: () => number;
}

/** サーバーにある、1 つのリマインダーの合図 */
export interface Signal {
  /** 知らない決まりなら null */
  readonly schedule: SignalSchedule | null;
  /** どの回まで済んだか */
  readonly doneThrough: number | null;
}

export interface ServerSignals {
  /** リマインダーを使えるか */
  readonly enabled: boolean;
  readonly accountId: string;
  /** いま開ける保管庫 */
  readonly vaults: readonly {
    readonly id: string;
    readonly signals: readonly (Signal & { readonly id: string })[];
  }[];
}

/** 失敗は ReminderError */
export interface SignalsApi {
  load(): Promise<ServerSignals>;
  /** 「やった」。`through` は、どの回までか */
  complete(vaultId: string, recordId: string, through: number): Promise<void>;
}

/** 保管庫と記録の ID (`signalKey`) ごとの、回の日時 */
export type Rounds = Readonly<Record<string, number>>;

/** 端末に置く、リマインダーの様子。文は入れない */
export interface PushView {
  readonly accountId: string;
  /** 最後に聞いたとき、リマインダーを使えた。つながっていなくても、同じ画面を出すため */
  readonly enabled: boolean;
  /** 済んだ回 */
  readonly done: Rounds;
  /** 「やった」のうち、まだ送っていないもの */
  readonly unsent: Rounds;
  /** この端末で切った保管庫。1 つ前の画面が書いたものにはなく、そのときは分からない */
  readonly muted?: readonly string[];
  /** 日ごとの、知らせる期限のある記録 (`signalKey`)。期限の名前を出さない端末にはない */
  readonly deadlines?: DeadlineIndex;
}

/** 日本の日付ごとの、保管庫と記録の ID (`signalKey`)。近いうちの分だけで、1 日に 4 つまで */
export type DeadlineIndex = Readonly<Record<string, readonly string[]>>;

export const blankView = (accountId: string): PushView => ({
  ...{ accountId, enabled: false, done: {}, unsent: {} },
});

/** 端末の、鍵と同じ所。鍵がその人のものでなければ、読み書きしない。失敗したら例外 */
export interface PushViewStore {
  /** @returns その人の鍵がないか、その人のものがなければ null */
  load(accountId: string): Promise<PushView | null>;
  /**
   * 読んでから書くまでの間に、ほかのタブの書き込みを挟まない。読んだものをそのまま返したら、書かない
   * @returns 書いたもの。その人の鍵がなくて書けなければ null
   */
  update(accountId: string, change: (found: PushView | null) => PushView): Promise<PushView | null>;
}

/** 送り終えた、1 つのリマインダー */
export interface SentReminder {
  readonly vaultId: string;
  readonly id: string;
  readonly version: number;
  readonly schedule: Schedule | undefined;
}

export interface SignalsPorts {
  readonly api: SignalsApi;
  readonly store: PushViewStore;
  /** 送り終えたリマインダー。受け取っている途中か、受け取れていなければ null */
  readonly reminders: () => readonly SentReminder[] | null;
  /**
   * その記録の様子
   * - `sent`: サーバーにあるものと同じ
   * - `waiting`: 送っていない変更があるか、まだ分からない
   * - `gone`: もうない
   */
  readonly recordState: (vaultId: string, id: string) => 'sent' | 'waiting' | 'gone';
  /** ほかのタブと同時に送らない */
  readonly exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  /** @returns 取り消す関数 */
  readonly later: (delay: number, work: () => void) => () => void;
  readonly sessionLost: () => void;
  readonly now: () => number;
}
