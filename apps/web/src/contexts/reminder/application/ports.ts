import type { NewerProduct, Product } from '@torisetsu/domain/library';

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
  putSubscription(endpoint: string, mutedVaultIds: readonly string[]): Promise<void>;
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
}

/** 覚えた端末に置くもの。宛先と日付は置かず、比べるための印 (SHA-256) だけにする */
export interface Kept {
  readonly accountId: string;
  /** 本人が、この端末の通知を入れた。`endpoint` は、サーバーに書けた宛先の印 */
  readonly device: {
    readonly endpoint: string | null;
    readonly muted: readonly string[];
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

/** 受け取り終えた、1 つの保管庫の記録 */
export interface SettledVault extends RecordPosition {
  readonly id: string;
  /** サーバーにある版の中身。送信待ちは入らない */
  readonly products: () => readonly (Product | NewerProduct)[];
}

export interface ReminderPorts {
  readonly api: ReminderApi;
  readonly push: PushPort;
  readonly memory: ReminderMemory;
  /** 受け取り終えた保管庫 */
  readonly settled: () => readonly SettledVault[];
  /** この端末に鍵を置いているアカウント。だれが戻ってくるか分からなければ null */
  readonly remembered: () => Promise<readonly string[] | null>;
  /** ほかのタブと同時に動かさない */
  readonly exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  /** 画面に順番を譲る */
  readonly pause: () => Promise<void>;
  readonly sessionLost: () => void;
  readonly now: () => number;
}
