import type { AuthKey, Bytes } from '@torisetsu/crypto';
import type { EmailAddress } from '@torisetsu/domain/identity';
import type { OpenedVault, VaultKeyWrap } from '../../vault/index.ts';

export type ApiErrorCode =
  /** 届かなかったか、応答が返らなかった。サーバーで済んでいるかは分からない */
  | 'unreachable'
  | 'too-many-requests'
  /** ログインの機能が切になっている */
  | 'closed'
  /** セッションがない・切れた。端末のデータは消さない */
  | 'unauthenticated'
  | 'forbidden'
  | 'code-rejected'
  | 'proof-rejected'
  | 'already-registered'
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

export interface RegistrationRequest {
  readonly registrationId: string;
  readonly email: EmailAddress;
  readonly accountId: string;
  readonly authKey: AuthKey;
  readonly recoveryKeyWrap: Bytes;
  readonly vault: VaultKeyWrap;
  readonly device: NewDevice | null;
}

export interface DeviceProof {
  readonly deviceId: string;
  readonly challenge: Bytes;
  readonly signature: Bytes;
}

/** 失敗はすべて ApiError */
export interface IdentityApi {
  /** セッションがなければ null */
  session(): Promise<Session | null>;
  /** 申し込みの ID を返す。メールを送ったかどうかは分からない */
  requestEmailCode(email: EmailAddress): Promise<string>;
  verifyEmailCode(requestId: string, code: string): Promise<Session>;
  register(request: RegistrationRequest): Promise<Session>;
  recoveryKeyWrap(): Promise<{ version: number; wrap: Bytes }>;
  vaultKeyWraps(): Promise<VaultKeyWrap[]>;
  unlockChallenge(): Promise<Bytes>;
  unlockWithDevice(proof: DeviceProof): Promise<Session>;
  unlockWithAuthKey(authKey: AuthKey, device: NewDevice | null): Promise<Session>;
  deviceStatusChallenge(): Promise<Bytes>;
  deviceStatus(accountId: string, proof: DeviceProof): Promise<'active' | 'removed'>;
  logOut(): Promise<void>;
  email(): Promise<string>;
}

/** 覚えた端末に置くもの。鍵はどちらも取り出せない */
export interface RememberedDevice {
  readonly accountId: string;
  readonly deviceId: string;
  readonly privateKey: CryptoKey;
  readonly vaults: readonly OpenedVault[];
}

export interface StoredDevices {
  /** 開けることを確かめた端末。オフラインでも使える */
  readonly current: RememberedDevice | null;
  /** 登録か「開く」を送ったが、通ったことをまだ確かめていない端末 */
  readonly candidate: RememberedDevice | null;
  /** ログアウトしたが、サーバーにまだ伝えていない */
  readonly logoutPending: boolean;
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
   * この端末で開けた。candidate なら、いまの current と置き換える。
   * 待つ間にログアウトして消えていたら、何もしない。
   */
  settle(deviceId: string): Promise<void>;
  /** この端末の分だけを消す */
  forget(deviceId: string): Promise<void>;
  /** 鍵をすべて消す */
  clear(): Promise<void>;
  /** 鍵をすべて消し、サーバーにまだ伝えていないことを残す */
  signOut(): Promise<void>;
  /** サーバーに伝え終わった */
  logoutSent(): Promise<void>;
}

export type TabMessage = 'signed-in' | 'signed-out';

export interface IdentityPorts {
  readonly api: IdentityApi;
  readonly store: DeviceStore;
  /** ほかのタブも含めて、1 つずつ行う */
  readonly exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  /** ほかのタブに知らせる */
  readonly tabs: {
    announce(message: TabMessage): void;
    listen(listener: (message: TabMessage) => void): void;
  };
  /** 端末のデータを消されにくくするよう、ブラウザに求める */
  readonly keepStorage: () => void;
  readonly now: () => number;
}
