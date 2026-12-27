import type { AuthKey, Bytes } from '@torisetsu/crypto';
import type { HouseholdEventKind, MemberRole } from '@torisetsu/domain/household';
import type { HouseholdKeys } from '../../vault/index.ts';

export type HouseholdErrorCode =
  /** 届かなかったか、応答が返らなかった。サーバーで済んでいるかは分からない */
  | 'unreachable'
  | 'too-many-requests'
  | 'unauthenticated'
  /** 今日、アプリ全体で受け付ける数に達した */
  | 'daily-limit'
  /** いまのアカウントか役割では、できない */
  | 'not-allowed'
  /** 使えない招待、もうない申し込み、切の機能 */
  | 'not-found'
  | 'already-in-household'
  /** 1 人が入れる数に達した */
  | 'too-many-joined'
  /** 1 人がオーナーになれる数に達した */
  | 'too-many-owned'
  /** ほかの端末が、先に鍵の組を作っていた */
  | 'key-pair-changed'
  | 'invite-taken'
  | 'too-many-invites'
  | 'household-full'
  /** 控えか名札が、読んだときから変わっている */
  | 'household-changed'
  | 'vault-key-changed'
  /** 送ったものが、いまの鍵や形に合わない */
  | 'rejected'
  /** 届いた鍵が、確かめたオーナーからのものではない */
  | 'unverified'
  /** サーバーの言うオーナーが、確かめたオーナーと違う */
  | 'owner-changed'
  /** いまの版の鍵が、まだ届いていない */
  | 'key-missing'
  /** 見たことのある版より古い鍵や控えが届いた */
  | 'key-went-back'
  /** 貼った文字が、招待のリンクではない */
  | 'not-an-invite'
  | 'trouble';

/** 種類だけを持つ。送った値や、応答の中身は入れない */
export class HouseholdError extends Error {
  readonly code: HouseholdErrorCode;

  constructor(code: HouseholdErrorCode) {
    super(code);
    this.name = 'HouseholdError';
    this.code = code;
  }
}

/** 本人の鍵の組の、サーバーに置く形 */
export interface StoredKeyPair {
  readonly publicKey: Bytes;
  /** AK から導いた鍵で包んだ秘密鍵 */
  readonly wrap: Bytes;
}

/** 版の付いた暗号文 */
export interface Versioned {
  readonly version: number;
  readonly content: Bytes;
}

export interface StoredName extends Versioned {
  /** 暗号化した鍵の版 */
  readonly keyVersion: number;
}

export interface StoredEvent {
  readonly id: string;
  readonly kind: HouseholdEventKind;
  /** 参加した・抜けた・外された・権限が変わった人 */
  readonly accountId: string;
  readonly createdAt: number;
  readonly keyVersion: number;
  readonly content: Bytes;
}

export interface StoredInvite {
  readonly id: string;
  readonly keyVersion: number;
  /** 控えの鍵で暗号化した、招待の秘密 */
  readonly secret: Bytes;
  readonly expiresAt: number;
  /** 参加した人ができること */
  readonly role: MemberRole;
  readonly request: {
    readonly accountId: string;
    readonly content: Bytes;
    readonly requestedAt: number;
    /** 前にいたときの、名札の版。なければ 0 */
    readonly nameVersion: number;
  } | null;
}

export interface StoredHousehold {
  readonly id: string;
  readonly keyVersion: number;
  /** オーナーのアカウントが消えていれば null */
  readonly managerId: string | null;
  /** オーナーの代 */
  readonly term: number;
  readonly name: StoredName;
  /** `member` はオーナーから届いたまま、`shared` は自分で包み直したもの。いまの版のものがなければ null */
  readonly keyWrap: { readonly kind: 'shared' | 'member'; readonly wrap: Bytes } | null;
  /** `term` は、控えに書いた、いちばん新しいオーナーの代 */
  readonly notes: Versioned & { readonly term: number };
  readonly members: readonly {
    readonly accountId: string;
    readonly name: StoredName;
    readonly role: MemberRole;
    readonly joinedAt: number;
  }[];
  /** 記録の、いちばん新しい変更の番号。まだなければ 0 */
  readonly latestChange: number;
  readonly invites: readonly StoredInvite[];
}

export interface NewHousehold {
  readonly id: string;
  readonly keyWrap: Bytes;
  readonly keyPair: StoredKeyPair;
  readonly name: Bytes;
  readonly memberName: Bytes;
  readonly notes: Bytes;
}

export interface NewInvite {
  readonly id: string;
  readonly keyVersion: number;
  /** 招待の秘密から導いた、探すための値。秘密は送らない */
  readonly lookup: Bytes;
  readonly content: Bytes;
  readonly secret: Bytes;
  readonly role: MemberRole;
}

/** 招かれた人に見える招待 */
export interface FoundInvite {
  readonly id: string;
  readonly householdId: string;
  /** サーバーの言うオーナーと権限。中身と違えば使わない */
  readonly managerId: string;
  readonly role: MemberRole;
  readonly keyVersion: number;
  readonly content: Bytes;
  readonly expiresAt: number;
  /** いまの人数。オーナーも入れる */
  readonly members: number;
  /** もう自分が申し込んだか */
  readonly requested: boolean;
  /** 前にいたときの、自分の控えの版。なければ 0 */
  readonly notesVersion: number;
}

export interface NewRequest {
  readonly lookup: Bytes;
  readonly keyPair: StoredKeyPair;
  readonly content: Bytes;
  readonly notes: Versioned;
}

export interface Approval {
  readonly keyVersion: number;
  /** 画面で見た申し込みの中身 */
  readonly request: Bytes;
  readonly keyWrap: Bytes;
  readonly memberName: Versioned;
  readonly notes: Versioned;
  readonly event: { readonly id: string; readonly content: Bytes };
}

/** 包み直した鍵と、書き直した控え */
export interface Rewrap {
  readonly keyVersion: number;
  readonly keyWrap: Bytes;
  readonly notes: Versioned & { readonly term: number };
}

/** 失敗はすべて HouseholdError。書くものは、同じ内容なら何度送っても 1 回だけ効く */
export interface HouseholdApi {
  /** 入っている共有の保管庫のすべて */
  list(): Promise<{
    readonly enabled: boolean;
    readonly households: readonly StoredHousehold[];
  }>;
  /** @param since この日時か、それより後の知らせだけを返す */
  events(vaultId: string, since: number): Promise<readonly StoredEvent[]>;
  /** まだ作っていなければ null */
  keyPair(): Promise<StoredKeyPair | null>;
  create(household: NewHousehold, authKey: AuthKey): Promise<void>;
  /** オーナーから届いた包みを、自分の鍵で包み直したものに替える */
  rewrap(vaultId: string, rewrap: Rewrap, authKey: AuthKey): Promise<void>;
  invite(vaultId: string, invite: NewInvite, authKey: AuthKey): Promise<void>;
  /** 取り消す。申し込みを断るのも同じ */
  cancelInvite(vaultId: string, id: string): Promise<void>;
  openInvite(lookup: Bytes): Promise<FoundInvite>;
  request(inviteId: string, request: NewRequest, authKey: AuthKey): Promise<void>;
  approve(vaultId: string, inviteId: string, approval: Approval, authKey: AuthKey): Promise<void>;
}

export interface HouseholdPorts {
  readonly api: HouseholdApi;
  /** サーバーのセッションが、開いているアカウントのものかを確かめてから聞く。ほかのタブとも 1 つずつ行う */
  readonly asOpened: <T>(question: () => Promise<T>) => Promise<T>;
  /** 渡した保管庫の鍵を端末に置く。`asOpened` の中では呼ばない */
  readonly keep: (accountId: string, keys: readonly HouseholdKeys[]) => Promise<void>;
  /** サーバーが「ログインしていない」と答えた */
  readonly sessionLost: () => void;
  readonly now: () => number;
}
