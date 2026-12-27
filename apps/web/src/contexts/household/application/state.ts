import type { HouseholdRole, MemberRole } from '@torisetsu/domain/household';
import type { HouseholdErrorCode } from './ports.ts';

export interface Member {
  readonly accountId: string;
  /** 開けなければ null */
  readonly name: string | null;
  readonly role: HouseholdRole;
  readonly isSelf: boolean;
  readonly joinedAt: number;
}

/** 使える招待。オーナーにだけ見える */
export interface Invite {
  readonly id: string;
  readonly role: MemberRole;
  readonly expiresAt: number;
  /** 申し込みがあれば、その日時。名前は、鍵を開くまで分からない */
  readonly requestedAt: number | null;
}

/** 知らせ */
export interface Notice {
  readonly id: string;
  /** 参加した人の名前。開けなければ null */
  readonly name: string | null;
  readonly createdAt: number;
  /** まだ見ていない */
  readonly isNew: boolean;
}

/**
 * 保管庫の鍵の様子。`open` でなくても、前の鍵がこの端末にあれば、使い続ける
 * - `open`: この端末で開いている
 * - `locked`: パスキーか復旧キーで、1 度だけ開いてもらう
 * - `missing`: いまの版の鍵が、まだ届いていない
 * - `unverified`: 届いた鍵が、確かめたオーナーからのものではない
 * - `owner-changed`: サーバーの言うオーナーが、確かめたオーナーと違う
 * - `went-back`: 見たことのある版より古いものが届いた
 */
export type KeyState = 'open' | 'locked' | 'missing' | 'unverified' | 'owner-changed' | 'went-back';

/** 1 つの共有の保管庫 */
export interface Household {
  readonly id: string;
  /** 開けなければ null */
  readonly name: string | null;
  /** 自分の役割 */
  readonly role: HouseholdRole;
  readonly keys: KeyState;
  readonly members: readonly Member[];
  readonly invites: readonly Invite[];
}

export interface HouseholdList {
  /** 新しく作る・招く・参加することができるか */
  readonly enabled: boolean;
  /** 入っている共有の保管庫。参加した順 */
  readonly households: readonly Household[];
  /** 参加を申し込んで、認められるのを待っている数 */
  readonly waiting: number;
}

/** 開いた招待 */
export type Joining =
  /** まだ開いていない。つながったら開く */
  | { readonly step: 'ready' }
  | { readonly step: 'opening' }
  | { readonly step: 'failed'; readonly problem: HouseholdErrorCode }
  | {
      readonly step: 'opened';
      readonly household: string | null;
      readonly manager: string | null;
      readonly role: MemberRole;
      readonly members: number;
      readonly expiresAt: number;
      /** もう自分が申し込んだ */
      readonly requested: boolean;
    };

export type JobKind = 'create' | 'invite' | 'join' | 'approve';

/** 送った要求の行き先 */
export interface Sending {
  readonly kind: JobKind;
  /** どの保管庫のことか */
  readonly household: string;
  /** `unknown` は、送ったが、済んだかどうかが分からない。同じ内容で送り直せる */
  readonly step: 'sending' | 'unknown';
  readonly problem: HouseholdErrorCode | null;
}

/** 開いた申し込み。確かめて、認めるか断る */
export interface Review {
  readonly household: string;
  readonly inviteId: string;
  /** 招いたときに選んだ、できること */
  readonly role: MemberRole;
  readonly requestedAt: number;
  /** 申し込んだ人の名前。招待のリンクを持つ人のものと確かめられなければ null で、認められない */
  readonly name: string | null;
}

export interface HouseholdState {
  /** 前に聞けたものは、聞き直せなくても出し続ける */
  readonly list: HouseholdList | 'loading' | 'failed';
  /** 画面で見ている保管庫の知らせ。新しい順。まだ聞けていなければ null */
  readonly notices: { readonly household: string; readonly found: readonly Notice[] } | null;
  readonly sending: Sending | null;
  readonly joining: Joining | null;
  readonly review: Review | null;
  /** 作った招待の秘密 (リンクの `#` の後ろ)。画面を閉じるまでの間だけ */
  readonly invite: { readonly household: string; readonly secret: string } | null;
  /** 最後の操作ができなかった理由 */
  readonly problem: HouseholdErrorCode | null;
  /** 最後の操作でできたこと */
  readonly done: {
    readonly kind: Exclude<JobKind, 'invite'>;
    readonly household: string;
  } | null;
}

export const CLOSED: HouseholdState = {
  list: 'loading',
  notices: null,
  sending: null,
  joining: null,
  review: null,
  invite: null,
  problem: null,
  done: null,
};
