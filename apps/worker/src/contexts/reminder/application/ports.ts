import type { CalendarDate } from '@torisetsu/domain/library';
import type { OpenSession } from '../../identity/index.ts';

/**
 * 通知を送った結果
 * - `sent`: 通知のサービスが受け取った
 * - `gone`: 宛先がもうない。消してよい
 * - `retry`: 混んでいる、止まっている、時間切れ。後で送り直す
 * - `refused`: 要求か署名が断られた。鍵の設定まちがいのこともある
 */
export type PushOutcome = 'sent' | 'gone' | 'retry' | 'refused';

export interface PushSender {
  /** 中身のない通知を 1 つ送る。失敗しても例外にしない */
  readonly send: (endpoint: string) => Promise<PushOutcome>;
}

/** サーバーの鍵で暗号化した、通知の宛先 */
export interface SealedEndpoint {
  readonly ciphertext: string;
  readonly keyVersion: number;
}

export interface EndpointProtector {
  readonly seal: (endpoint: string, deviceId: string) => Promise<SealedEndpoint>;
  /** 鍵を替えた後などで開けなければ undefined */
  readonly open: (sealed: SealedEndpoint, deviceId: string) => Promise<string | undefined>;
}

export type Refusal =
  | 'unauthenticated'
  | 'read-only'
  | 'not-found'
  | 'view-only'
  | 'version-conflict'
  | 'not-wanted'
  | 'daily-limit';

/** 覚えた端末の、開いたセッション */
export type DeviceSession = OpenSession & { readonly deviceId: string };

export interface ReminderDays {
  readonly vaultId: string;
  readonly generation: number;
  readonly change: number;
  readonly days: readonly CalendarDate[];
}

export interface ReminderVault {
  readonly id: string;
  readonly wanted: boolean;
  readonly current: { readonly generation: number; readonly change: number } | null;
}

export interface ReminderStore {
  /** この端末の、切った保管庫。宛先がなければ undefined */
  readonly findMuted: (session: DeviceSession, now: number) => Promise<string[] | undefined>;
  /** 書ける保管庫ごとの、知らせる日が要るかと、いまの番号 */
  readonly listVaults: (session: OpenSession, now: number) => Promise<ReminderVault[]>;
  readonly putSubscription: (
    session: DeviceSession,
    subscription: { readonly endpoint: SealedEndpoint; readonly mutedVaultIds: readonly string[] },
    now: number,
  ) => Promise<Refusal | 'done'>;
  readonly removeSubscription: (session: DeviceSession, now: number) => Promise<void>;
  readonly putDays: (
    session: OpenSession,
    days: ReminderDays,
    now: number,
  ) => Promise<Refusal | 'done'>;
}

export interface ReminderDependencies {
  readonly store: ReminderStore;
  readonly protector: EndpointProtector;
  /** 通知を使えるときの公開鍵。止めているか、鍵がないか壊れていれば null */
  readonly publicKey: () => Promise<string | null>;
  /** 記録の、いまの世代 */
  readonly generation: number;
  readonly now: () => number;
}

/** 今日、通知を送る宛先 */
export interface DuePush {
  readonly deviceId: string;
  readonly endpoint: SealedEndpoint;
  readonly failures: number;
}

export interface PushQueue {
  /** 試した日時の古い順に、`limit` 台まで */
  readonly due: (now: number, limit: number) => Promise<DuePush[]>;
  /** 送った結果を、まとめて書く */
  readonly record: (
    results: readonly { readonly push: DuePush; readonly outcome: PushOutcome }[],
    now: number,
  ) => Promise<void>;
}
