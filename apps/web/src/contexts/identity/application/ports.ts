import type { AccountKey, AuthKey, Bytes, PrfOutput } from '@torisetsu/crypto';
import type {
  AgentAssetScope,
  AgentIdleDays,
  AgentLoosening,
  AgentPermissions,
  AgentVaultSetting,
} from '@torisetsu/domain/agent';
import type { MemberRole } from '@torisetsu/domain/household';
import type { DetachReason, EmailAddress, ResetPhase } from '@torisetsu/domain/identity';
import type { HouseholdKeys, OpenedVault, VaultKeyWrap } from '../../vault/index.ts';

export type ApiErrorCode =
  /** 届かなかったか、応答が返らなかった。サーバーで済んでいるかは分からない */
  | 'unreachable'
  | 'too-many-requests'
  /** アプリ全体で、1 日に受け付ける数に達した。UTC の次の日まで断られる */
  | 'daily-limit'
  /** ログインの機能が切になっている */
  | 'closed'
  /** セッションがない・切れた。端末のデータは消さない */
  | 'unauthenticated'
  | 'forbidden'
  | 'code-rejected'
  | 'proof-rejected'
  /** パスキーで入れない・足せない。理由は分からない */
  | 'passkey-rejected'
  | 'already-registered'
  /** 作り直しを申し込めない・確定できない */
  | 'reset-refused'
  /** 足そうとした人は、もう使える */
  | 'already-listed'
  /** 使える人の数が、上限に達した */
  | 'people-full'
  /** もうアカウントがあるので、外せない */
  | 'person-in-use'
  /** 使えるようにしようとした人は、もう待機リストにいない */
  | 'not-waiting'
  | 'trouble';

/** 種類だけを持つ。送った値や、応答の中身は入れない */
export class ApiError extends Error {
  readonly code: ApiErrorCode;

  constructor(code: ApiErrorCode) {
    super(code);
    this.name = 'ApiError';
    this.code = code;
  }
}

export interface OpenSession {
  readonly state: 'open';
  readonly sessionId: string;
  readonly accountId: string;
  /** 覚えない端末では null */
  readonly deviceId: string | null;
}

export interface KeyPendingSession {
  readonly state: 'key-pending';
  readonly sessionId: string;
  readonly accountId: string;
}

export type Session = { readonly state: 'registration' } | KeyPendingSession | OpenSession;

export interface NewDevice {
  readonly id: string;
  readonly publicKey: Bytes;
}

/** 端末で作った、新しいアカウント */
export interface NewAccountRequest {
  readonly registrationId: string;
  readonly accountId: string;
  readonly authKey: AuthKey;
  readonly recoveryKeyWrap: Bytes;
  readonly vault: VaultKeyWrap;
  readonly device: NewDevice | null;
}

export interface RegistrationRequest extends NewAccountRequest {
  readonly email: EmailAddress;
}

/** 切り離したアカウント。`restore` は、付け戻しで切り離したもので、見ることだけができる */
export interface Detached {
  readonly reason: DetachReason;
  /** 消える日時 */
  readonly deletedAt: number;
}

/** 同じアドレスの、鍵を開けばよいアカウント */
export interface OpenableAccount {
  readonly accountId: string;
  readonly detached: Detached | null;
}

/** 作り直しの申し込みの様子 */
export type ResetStatus =
  | ResetPhase
  /** 切り離したアカウントを選んでいる */
  | { readonly phase: 'not-applicable' }
  /** パスキーだけで入っている */
  | { readonly phase: 'email-code-required' };

/** 自分のアカウントの、切り離しと作り直しの様子 */
export interface AccountStanding {
  readonly detached: Detached | null;
  /** 作り直す前のアカウントが消える日時 */
  readonly previousDeletedAt: number | null;
  readonly reset:
    | { readonly state: 'requested' }
    | { readonly state: 'cancelled'; readonly cancelledAt: number }
    | null;
}

export interface DeviceStatus {
  readonly status: 'active' | 'removed';
  readonly standing: AccountStanding | null;
}

export interface DeviceProof {
  readonly deviceId: string;
  readonly challenge: Bytes;
  readonly signature: Bytes;
}

/** 使い捨ての値と、パスキーを使う場所。どちらもサーバーが決める */
export interface PasskeyChallenge {
  readonly challenge: Bytes;
  readonly rpId: string;
}

/** 認証器の応答のうち、サーバーに送るもの。中身は見ないので、受け取った文字列のまま渡す */
export interface PasskeyAttestation {
  readonly id: string;
  readonly clientDataJSON: string;
  readonly attestationObject: string;
}

export interface PasskeyAssertion {
  readonly id: string;
  readonly clientDataJSON: string;
  readonly authenticatorData: string;
  readonly signature: string;
  readonly userHandle: string;
}

/** 操作した端末の中にあるか、外 (ほかの端末、セキュリティキー) にあるか */
export type PasskeyPlace = 'this-device' | 'external';

export interface NewPasskey {
  readonly attestation: PasskeyAttestation;
  readonly place: PasskeyPlace;
  /** PRF の出力で包んだ AK。PRF が使えなければ null */
  readonly keyWrap: Bytes | null;
}

export interface PasskeySummary {
  readonly id: string;
  readonly label: string;
  readonly createdAt: number;
  /** false なら、ログインだけに使える */
  readonly opensKeys: boolean;
}

export interface PasskeyKeyWrap {
  readonly id: string;
  readonly keyWrap: Bytes;
}

export interface PasskeyKeyWraps {
  readonly rpId: string;
  readonly passkeys: readonly PasskeyKeyWrap[];
}

/** 覚えた端末 */
export interface DeviceSummary {
  readonly id: string;
  readonly label: string;
  /** 最後に鍵を開いた日時 */
  readonly lastUsedAt: number;
  readonly signedIn: boolean;
}

/** 設定画面に出す、復旧キーと端末 */
export interface SecuritySummary {
  readonly recoveryKey: { readonly createdAt: number };
  readonly devices: readonly DeviceSummary[];
}

/** 自分のアカウント */
export interface OwnAccount {
  readonly email: string;
  /** 「使える人」を足す・外すことができる */
  readonly isOperator: boolean;
}

/** 運営者が見る「使える人」の 1 人 */
export interface AllowedPerson {
  readonly email: string;
  /** コマンドで入れた人・画面から足した人・許可から外れているのに、まだアカウントがある人 */
  readonly addedBy: 'command' | 'screen' | 'none';
  /** まだ登録していない・使っている・退会などで消えるのを待っている・運営者が止めた */
  readonly state: 'waiting' | 'using' | 'leaving' | 'stopped';
  /** 外すときに送る ID。外せない人では null */
  readonly removableId: string | null;
}

export interface AllowedPeople {
  readonly people: readonly AllowedPerson[];
  /** 人数の上限 */
  readonly limit: number;
}

/** 使えるようになるのを待っている 1 人 */
export interface WaitingPerson {
  readonly id: string;
  readonly email: string;
  readonly requestedAt: number;
}

export interface WaitingPeople {
  /** `people` に出していない人も入れた数 */
  readonly count: number;
  /** 申し込みの古い順 */
  readonly people: readonly WaitingPerson[];
  /** ここから使えるようにしたが、知らせのメールをまだ送れていない人。`AllowedPerson` の `removableId` */
  readonly unsent: readonly string[];
  /** 合計の上限に達していて、新しい申し込みを断っている */
  readonly full: boolean;
}

/** 失敗はすべて ApiError */
export interface IdentityApi {
  /** セッションがなければ null */
  session(): Promise<Session | null>;
  /** 申し込みの ID を返す。メールを送ったかどうかは分からない */
  requestEmailCode(email: EmailAddress): Promise<string>;
  verifyEmailCode(requestId: string, code: string): Promise<Session>;
  register(request: RegistrationRequest): Promise<Session>;
  /** 作り直しを確定し、新しいアカウントで開く。アドレスは、前のアカウントのものを使う */
  confirmReset(request: NewAccountRequest): Promise<Session>;
  resetStatus(): Promise<ResetStatus>;
  requestReset(): Promise<void>;
  /** 鍵を開く相手に選べるアカウント。切り離していないものが先 */
  openableAccounts(): Promise<OpenableAccount[]>;
  selectAccount(accountId: string): Promise<Session>;
  standing(): Promise<AccountStanding>;
  recoveryKeyWrap(): Promise<{ version: number; wrap: Bytes }>;
  vaultKeyWraps(): Promise<VaultKeyWrap[]>;
  unlockChallenge(): Promise<Bytes>;
  unlockWithDevice(proof: DeviceProof): Promise<Session>;
  /** @param cancelWithdrawal 退会したアカウントを、取り消して開く */
  unlockWithAuthKey(
    authKey: AuthKey,
    device: NewDevice | null,
    cancelWithdrawal: boolean,
  ): Promise<Session>;
  passkeys(): Promise<{ rpId: string; passkeys: PasskeySummary[] }>;
  /** 鍵を開けるパスキーだけ */
  passkeyKeyWraps(): Promise<PasskeyKeyWraps>;
  passkeyRegistrationChallenge(): Promise<PasskeyChallenge & { registeredIds: string[] }>;
  addPasskey(authKey: AuthKey, challenge: Bytes, passkey: NewPasskey): Promise<void>;
  /** 申し込みの ID を返す。メールを送ったかどうかは分からない */
  requestEmailChangeCode(email: EmailAddress): Promise<string>;
  /** 使い捨てにはしない。もう使われているアドレスなら 'already-registered' */
  checkEmailChangeCode(requestId: string, code: string): Promise<void>;
  /** ここから 7 つは、その場で開いた鍵の証しが要る */
  removePasskey(authKey: AuthKey, id: string): Promise<void>;
  /** @param version いまの版。`wrap` は、その次の版として包む */
  replaceRecoveryKey(authKey: AuthKey, version: number, wrap: Bytes): Promise<void>;
  removeDevice(authKey: AuthKey, id: string): Promise<void>;
  endOtherSessions(authKey: AuthKey): Promise<void>;
  /** 付け戻す前に、メールのコードで入り直すことが要るか。パスキーで入っていると要る */
  restoreNeedsEmailCode(): Promise<boolean>;
  /** 作り直しで切り離されたアカウントに、アドレスを付け戻す。メールのコードで入ったときだけできる */
  restoreAccount(authKey: AuthKey): Promise<void>;
  /** 確かめたコードで、メールアドレスを変える */
  changeEmail(
    authKey: AuthKey,
    change: { readonly requestId: string; readonly code: string; readonly email: string },
  ): Promise<void>;
  /** 退会する。すべてのセッションが切れる */
  withdraw(authKey: AuthKey): Promise<void>;
  security(): Promise<SecuritySummary>;
  passkeyLoginChallenge(): Promise<PasskeyChallenge>;
  logInWithPasskey(challenge: Bytes, assertion: PasskeyAssertion): Promise<Session>;
  deviceStatusChallenge(): Promise<Bytes>;
  deviceStatus(accountId: string, proof: DeviceProof): Promise<DeviceStatus>;
  logOut(): Promise<void>;
  email(): Promise<string>;
  account(): Promise<OwnAccount>;
  /** 待機リストに申し込めるか */
  waitlistOpen(): Promise<boolean>;
  /** もう載っているか、もう使えるかは分からない。受け付けていなければ 'closed'、数の上限なら 'daily-limit' */
  joinWaitlist(email: EmailAddress): Promise<void>;
  /** ここから下は、運営者だけができる。ほかの人では 'forbidden' になる */
  people(): Promise<AllowedPeople>;
  addPerson(authKey: AuthKey, email: string): Promise<void>;
  /** もういない人でも、成功にする */
  removePerson(id: string): Promise<void>;
  waitingPeople(): Promise<WaitingPeople>;
  waitingCount(): Promise<number>;
  /** 待っている人を使えるようにし、本人に知らせのメールを送る */
  approveWaiting(authKey: AuthKey, id: string): Promise<void>;
  /** もういない人でも、成功にする */
  dismissWaiting(id: string): Promise<void>;
}

/** 覚えた端末に置くもの。鍵はどちらも取り出せない */
export interface RememberedDevice {
  readonly accountId: string;
  readonly deviceId: string;
  readonly privateKey: CryptoKey;
  /** 自分だけの保管庫。共有の保管庫は、混ぜずに `households` に置く */
  readonly vaults: readonly OpenedVault[];
  /** 共有の保管庫ごとの鍵。参加を待っているものも入る */
  readonly households?: readonly HouseholdKeys[];
}

/** 外された端末に、まだ送っていない変更を書き出すためだけに残す鍵。端末の署名はもうできない */
export interface LeftKeys {
  readonly accountId: string;
  /** 共有の保管庫も入る */
  readonly vaults: readonly OpenedVault[];
}

export interface StoredDevices {
  /** 開けることを確かめた端末。オフラインでも使える */
  readonly current: RememberedDevice | null;
  /** 登録か「開く」を送ったが、通ったことをまだ確かめていない端末 */
  readonly candidate: RememberedDevice | null;
  readonly left: readonly LeftKeys[];
  /** ログアウトしたが、サーバーにまだ伝えていない */
  readonly logoutPending: boolean;
  /** 「使わないときは鍵を閉じる」を選んでいなければ null */
  readonly idleLock: {
    readonly lastUsedAt: number;
    /** 使わない間に鍵を消し、まだ新しい鍵を置いていない */
    readonly locked: boolean;
  } | null;
}

/**
 * - `outdated`: 新しい版の画面が書いたデータがある。消さずに、更新を促す
 * - `storage`: 読み書きできない
 */
export type StorageErrorCode = 'outdated' | 'storage';

export class StorageError extends Error {
  readonly code: StorageErrorCode;

  constructor(code: StorageErrorCode) {
    super(code);
    this.name = 'StorageError';
    this.code = code;
  }
}

/** 端末の保存場所。どの操作も、全部できるか、何も変えないか。失敗はすべて StorageError */
export interface DeviceStore {
  load(): Promise<StoredDevices>;
  /** ログアウトをサーバーに伝えるまでは、新しい鍵を置かせない */
  saveCandidate(device: RememberedDevice): Promise<void>;
  /**
   * この端末で開けた。candidate なら、いまの current と置き換え、`left` の同じアカウントの分を消す。
   * 待つ間にログアウトして消えていたら、何もしない。
   */
  settle(deviceId: string): Promise<void>;
  /**
   * 覚えた端末に、共有の保管庫の鍵を置く。渡していない保管庫の鍵と、ほかのタブが置いた新しい版の鍵は残す
   * @returns 端末にある鍵のすべて。待つ間にログアウトして消えていたら、何もせずに null
   */
  saveHouseholds(
    deviceId: string,
    keys: readonly HouseholdKeys[],
  ): Promise<readonly HouseholdKeys[] | null>;
  /**
   * もう入っていないと印を付けた保管庫の鍵を消す
   * @returns 端末にある鍵のすべて。待つ間にログアウトして消えていたら、何もせずに null
   */
  dropHouseholds(
    deviceId: string,
    ids: readonly string[],
  ): Promise<readonly HouseholdKeys[] | null>;
  /** この端末の分だけを消す */
  forget(deviceId: string): Promise<void>;
  /** この端末の分を消し、中身を開く鍵だけを `left` に残す */
  leave(deviceId: string): Promise<void>;
  /** `leave` で残した鍵を消す */
  forgetLeft(accountId: string): Promise<void>;
  /** 鍵をすべて消す */
  clear(): Promise<void>;
  /** 鍵をすべて消し、サーバーにまだ伝えていないことを残す */
  signOut(): Promise<void>;
  /** 使わないまま時間がたったので、鍵をすべて消し、その理由を残す */
  lockIdle(): Promise<void>;
  /** サーバーに伝え終わった */
  logoutSent(): Promise<void>;
  /** 「使わないときは鍵を閉じる」を選ぶ。やめるなら null。鍵を消しても、この設定は残す */
  setIdleLock(lastUsedAt: number | null): Promise<void>;
  /** 使ったことを残す。「使わないときは鍵を閉じる」を選んでいなければ、何もしない */
  markUsed(at: number): Promise<void>;
}

export type PasskeyErrorCode =
  /** やめた・時間が切れた・使えるパスキーがない。ブラウザはどれなのかを教えない */
  | 'passkey-cancelled'
  /** この認証器には、もうパスキーがある */
  | 'passkey-exists'
  /** 数の上限に達している */
  | 'passkey-limit'
  | 'passkey-failed';

export class PasskeyError extends Error {
  readonly code: PasskeyErrorCode;

  constructor(code: PasskeyErrorCode) {
    super(code);
    this.name = 'PasskeyError';
    this.code = code;
  }
}

/**
 * 端末の認証器。本人確認 (指紋や PIN) は必ず求める。失敗はすべて PasskeyError。
 * `get` が返すのは、渡した `challenge` への、このサイトの、本人確認を済ませた応答だけ。
 * PRF の出力は応答から分けて返し、受け取った側が使い終わったら消す。
 */
export interface Authenticator {
  readonly supported: boolean;
  /** `prf` は、使えれば出力、作った直後の認証でなら受け取れそうなら 'ask-again'、使えなければ null */
  create(options: {
    readonly challenge: Bytes;
    readonly rpId: string;
    readonly accountId: string;
    /** 認証器の一覧に出る名前 */
    readonly name: string;
    readonly registeredIds: readonly string[];
  }): Promise<{
    attestation: PasskeyAttestation;
    place: PasskeyPlace;
    prf: PrfOutput | 'ask-again' | null;
  }>;
  /** @param ids 使ってよいパスキー。空なら、端末にあるものから本人が選ぶ */
  get(options: {
    readonly challenge: Bytes;
    readonly rpId: string;
    readonly ids: readonly string[];
  }): Promise<{ assertion: PasskeyAssertion; prf: PrfOutput | null }>;
  /** サーバーにないパスキーを、端末から消すよう伝える。対応していない端末では何もしない */
  forgetUnknown(rpId: string, id: string): void;
  /** 認証器の一覧に出る名前を変えるよう伝える。対応していない端末では何もしない */
  rename(rpId: string, accountId: string, name: string): void;
}

export type TabMessage = 'signed-in' | 'signed-out';

/** つなぐエージェントの、名前と許可 */
export interface NewAgent extends AgentPermissions {
  readonly name: string;
  /** 何日使わなかったら止めるか */
  readonly idleDays: AgentIdleDays;
  /** 資産を見せる範囲 */
  readonly assetScope: AgentAssetScope;
  /** 一緒に使う、共有の保管庫の ID */
  readonly shared: readonly string[];
}

/** 鍵を開いてからする、共有の保管庫の操作。招待の秘密は入れない */
export type HouseholdChange =
  | { readonly kind: 'create'; readonly name: string; readonly memberName: string }
  | { readonly kind: 'invite'; readonly household: string; readonly role: MemberRole }
  /** 前に確かめた人を、名前で招く。`member` は、その人のアカウントの ID */
  | {
      readonly kind: 'invite-by-name';
      readonly household: string;
      readonly member: string;
      readonly role: MemberRole;
    }
  /** 届いた名前の招待を開いて、受ける用意をする。`household` は、招かれた保管庫 */
  | { readonly kind: 'open-invite'; readonly household: string }
  /** 開いてある招待に申し込む */
  | { readonly kind: 'join'; readonly memberName: string }
  /** 申し込みを開いて、認める用意をする */
  | { readonly kind: 'review'; readonly household: string; readonly inviteId: string }
  /**
   * 鍵を入れ替える。画面で見せた人のうち、`keep` にだけ新しい鍵を渡し、`remove` を外す。
   * いまの人の並びと違えば、行わない
   */
  | {
      readonly kind: 'rotate';
      readonly household: string;
      readonly keep: readonly string[];
      readonly remove: readonly string[];
    }
  /** 「編集できる」に上げる。下げるのは、鍵を開かずにできる */
  | { readonly kind: 'raise'; readonly household: string; readonly member: string }
  /** 保管庫か、1 人の、エージェントを許す。止めるのは、鍵を開かずにできる */
  | {
      readonly kind: 'allow-agents';
      readonly household: string;
      readonly target: { readonly setting: AgentVaultSetting } | { readonly member: string };
    }
  | { readonly kind: 'disband'; readonly household: string }
  /** オーナーを譲り受ける頼みを、引き受ける。`request` は、画面で見た頼みの ID */
  | { readonly kind: 'take-over'; readonly household: string; readonly request: string }
  /** 引き受けた人に、オーナーを替える。`member` は、画面で見た、引き受けた人 */
  | {
      readonly kind: 'hand-over';
      readonly household: string;
      readonly member: string;
      readonly request: string;
    }
  /** あとを頼む人を選ぶ。取り消すなら `member` は null */
  | {
      readonly kind: 'choose-successor';
      readonly household: string;
      readonly member: string | null;
    }
  /** オーナーの引き継ぎを申し出る。まだ何も替わらない */
  | { readonly kind: 'offer-takeover'; readonly household: string }
  /** オーナーを引き継ぐ。`request` と `people` は、画面で見た申し出の ID と、鍵を配る相手 */
  | {
      readonly kind: 'complete-takeover';
      readonly household: string;
      readonly request: string;
      readonly people: readonly {
        readonly accountId: string;
        readonly isListed: boolean;
        readonly name: string | null;
      }[];
    }
  /** この端末で、共有の保管庫の鍵を開く */
  | { readonly kind: 'open' };

export interface IdentityPorts {
  readonly api: IdentityApi;
  readonly store: DeviceStore;
  readonly authenticator: Authenticator;
  /** ほかのタブも含めて、1 つずつ行う */
  readonly exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  /** ほかのタブに知らせる */
  readonly tabs: {
    announce(message: TabMessage): void;
    listen(listener: (message: TabMessage) => void): void;
  };
  /** 端末のデータを消されにくくするよう、ブラウザに求める */
  readonly keepStorage: () => void;
  /** まだサーバーに送っていない変更が、この端末に残っているアカウント */
  readonly unsentAccounts: () => Promise<readonly string[]>;
  /** まだ送っていない変更のうち、消してよいと決めてもらった分を消す */
  readonly discardUnsent: (accountId: string, revisions: readonly string[]) => Promise<void>;
  /**
   * 開いてもらった AK で、エージェントに渡す文字列を作る。セッションを確かめた後に呼ぶ。
   * 失敗は、エージェントの画面が伝えるので、例外にしない
   * @param accountKey 呼び出し側が消す
   */
  readonly connectAgent: (
    accountId: string,
    accountKey: AccountKey,
    agent: NewAgent,
  ) => Promise<void>;
  /** 開いてもらった AK で、自分だけの保管庫の、エージェントの設定を許す。失敗は、保管庫の画面が伝える */
  readonly allowAgents: (
    accountId: string,
    accountKey: AccountKey,
    setting: AgentVaultSetting,
  ) => Promise<void>;
  /** 開いてもらった AK で、エージェントを再開するか、止まるまでを長くする。失敗は、エージェントの画面が伝える */
  readonly loosenAgent: (
    accountId: string,
    accountKey: AccountKey,
    id: string,
    change: AgentLoosening,
  ) => Promise<void>;
  /**
   * 開いてもらった AK を使う、共有の保管庫のこと。どちらも、サーバーのセッションが開いているときに呼ぶ。
   * 失敗は、保管庫の画面が伝えるので、例外にしない。AK は呼び出し側が消す
   * @returns 端末に置く鍵。変わらなければ空
   */
  readonly household: {
    /** ほかの操作のついでに、入っている保管庫の鍵を開き、届いた包みを自分の鍵で包み直す。することがなければ聞かない */
    open(
      accountId: string,
      accountKey: AccountKey,
      /** 自分だけの保管庫の ID */
      personal?: string,
    ): Promise<readonly HouseholdKeys[]>;
    change(
      accountId: string,
      accountKey: AccountKey,
      change: HouseholdChange,
    ): Promise<readonly HouseholdKeys[]>;
  };
  readonly now: () => number;
}
