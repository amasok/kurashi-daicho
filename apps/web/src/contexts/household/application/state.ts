import type { HouseholdRole } from '@torisetsu/domain/household';
import type { HouseholdErrorCode } from './ports.ts';

export interface Member {
  readonly accountId: string;
  /** 開けなければ null */
  readonly name: string | null;
  readonly role: HouseholdRole;
  readonly isSelf: boolean;
}

/** 使える招待。管理者にだけ見える */
export interface Invite {
  readonly id: string;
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
 * 家族の鍵の様子
 * - `open`: この端末で開いている
 * - `locked`: パスキーか復旧キーで、1 度だけ開いてもらう
 * - `unverified`: 届いた鍵が、確かめた管理者からのものではない。あれば、前の鍵を使い続ける
 * - `went-back`: 見たことのある版より古い鍵が届いた。前の鍵を使い続ける
 */
export type KeyState = 'open' | 'locked' | 'unverified' | 'went-back';

export interface Household {
  readonly id: string;
  readonly name: string | null;
  readonly role: HouseholdRole;
  readonly keys: KeyState;
  readonly members: readonly Member[];
  readonly invites: readonly Invite[];
  /** 新しい順 */
  readonly notices: readonly Notice[];
}

export interface HouseholdList {
  /** 新しく作る・招く・参加することができるか */
  readonly enabled: boolean;
  /** 入っていなければ null */
  readonly household: Household | null;
  /** 参加を申し込んで、認められるのを待っている */
  readonly waiting: boolean;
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
      readonly members: number;
      readonly expiresAt: number;
      /** もう自分が申し込んだ */
      readonly requested: boolean;
    };

export type JobKind = 'create' | 'invite' | 'join' | 'approve';

/** 送った要求の行き先 */
export interface Sending {
  readonly kind: JobKind;
  /** `unknown` は、送ったが、済んだかどうかが分からない。同じ内容で送り直せる */
  readonly step: 'sending' | 'unknown';
  readonly problem: HouseholdErrorCode | null;
}

/** 開いた申し込み。確かめて、認めるか断る */
export interface Review {
  readonly inviteId: string;
  readonly requestedAt: number;
  /** 申し込んだ人の名前。招待のリンクを持つ人のものと確かめられなければ null で、認められない */
  readonly name: string | null;
}

export interface HouseholdState {
  /** 前に聞けたものは、聞き直せなくても出し続ける */
  readonly list: HouseholdList | 'loading' | 'failed';
  readonly sending: Sending | null;
  readonly joining: Joining | null;
  readonly review: Review | null;
  /** 作った招待の秘密 (リンクの `#` の後ろ)。画面を閉じるまでの間だけ */
  readonly invite: { readonly secret: string } | null;
  /** 最後の操作ができなかった理由 */
  readonly problem: HouseholdErrorCode | null;
  /** 最後の操作でできたこと */
  readonly done: Exclude<JobKind, 'invite'> | null;
}

export const CLOSED: HouseholdState = {
  list: 'loading',
  sending: null,
  joining: null,
  review: null,
  invite: null,
  problem: null,
  done: null,
};
