import type { CalendarDate } from '@torisetsu/domain/library';
import type { SignalProgress, SignalSchedule } from '@torisetsu/domain/reminder';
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
    subscription: {
      readonly endpoint: SealedEndpoint;
      readonly mutedVaultIds: readonly string[];
      /** リマインダーの合図も受けられる */
      readonly signals: boolean;
    },
    now: number,
  ) => Promise<Refusal | 'done'>;
  readonly removeSubscription: (session: DeviceSession, now: number) => Promise<void>;
  readonly putDays: (
    session: OpenSession,
    days: ReminderDays,
    now: number,
  ) => Promise<Refusal | 'done'>;
}

/** いま開ける保管庫と、その合図 */
export interface VaultSignals<Signal> {
  readonly id: string;
  readonly signals: readonly Signal[];
}

export interface StoredSignal {
  /** 記録の ID */
  readonly id: string;
  readonly schedule: SignalSchedule | null;
  readonly doneThrough: number | null;
}

export interface SignalStore {
  readonly list: (session: OpenSession, now: number) => Promise<VaultSignals<StoredSignal>[]>;
  /** 自分あてで、いま知らせているもの。`deadlines` は、この端末にとって期限の通知の日か */
  readonly ringing: (
    session: OpenSession,
    now: number,
  ) => Promise<{
    readonly vaults: VaultSignals<{ readonly id: string; readonly version: number }>[];
    readonly deadlines: boolean;
  }>;
  /** `through` までの回を、済んだことにする。もう済んでいれば、何も書かずに 'done' を返す */
  readonly complete: (
    session: OpenSession,
    signal: { readonly vaultId: string; readonly recordId: string; readonly through: number },
    now: number,
  ) => Promise<Refusal | 'done'>;
}

export interface ReminderDependencies {
  readonly store: ReminderStore;
  /** リマインダーを止めていれば null */
  readonly signals: SignalStore | null;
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

/** 時刻の来た合図 */
export interface DueSignal extends SignalProgress {
  readonly vaultId: string;
  readonly recordId: string;
  /** 決まりの JSON。読んだ後に変わっていないかも、これで確かめる */
  readonly schedule: string;
}

export interface SignalKey {
  readonly vaultId: string;
  readonly recordId: string;
}

/** 合図を進めた後の形。`sends` なら、相手の端末に印を付ける */
export interface SignalStep extends SignalKey {
  readonly schedule: string;
  readonly from: number | null;
  readonly roundAt: number | null;
  readonly sent: number;
  readonly nextAt: number | null;
  readonly sends: boolean;
}

export interface SignalQueue extends Pick<PushQueue, 'record'> {
  /** 時刻の来た合図 (古い順に `limit` 個まで) と、いま知らせている合図と、まだ送れていない印があるか */
  readonly due: (
    now: number,
    limit: number,
  ) => Promise<{
    readonly signals: readonly DueSignal[];
    readonly ringing: readonly SignalKey[];
    readonly isWaiting: boolean;
    /** 今日、もう使った数 */
    readonly used: number;
  }>;
  /**
   * 合図を進め、相手の端末に印を付け、数を足して、送る宛先を返す。どれも 1 つの batch で行う
   * @param limit 送る台数
   */
  readonly advance: (
    steps: readonly SignalStep[],
    ringing: readonly SignalKey[],
    now: number,
    limit: number,
  ) => Promise<DuePush[]>;
}
