import type { AgentVaultSetting } from '@torisetsu/domain/agent';
import type {
  EndReason,
  HouseholdEventKind,
  HouseholdRole,
  MemberRole,
} from '@torisetsu/domain/household';
import type { HouseholdErrorCode } from './ports.ts';

export interface Member {
  readonly accountId: string;
  /** 開けなければ null */
  readonly name: string | null;
  readonly role: HouseholdRole;
  readonly isSelf: boolean;
  readonly joinedAt: number;
  /** オーナーが、この人のエージェントに使わせると決めたか。オーナー自身には使わない */
  readonly agentAllowed: boolean;
  /** 確かめ直すときだけ。この端末の新しい控えには、もういない */
  readonly wasRemoved: boolean;
  /**
   * オーナーが確かめた人の並びにいるか。`no` は、サーバーが混ぜて見せているかもしれない。`unknown` は、
   * オーナーの端末の控えが古く、鍵を開くまで分からない
   */
  readonly confirmed: 'yes' | 'no' | 'unknown';
  /**
   * 確かめたときの名前。`name` は、鍵を持つ人とサーバーが組めば、別の人のものと入れ替えられる。
   * 控えになければ null
   */
  readonly confirmedName: string | null;
  /** 自分で確かめた日時。前のオーナーから伝えられた名前なら null */
  readonly confirmedAt: number | null;
}

/** もう一覧にいない人 */
export type Gone = Pick<Member, 'accountId' | 'name' | 'confirmedName'>;

/** 名前で招いて、まだ受けていない人。オーナーにだけ見える */
export interface Invited {
  readonly id: string;
  readonly accountId: string;
  /** 相手の控えにある名前。この端末になければ null */
  readonly name: string | null;
  readonly role: MemberRole;
  readonly expiresAt: number;
}

/** リンクで確かめたことのある人。名前で招ける */
export interface KnownPerson {
  readonly accountId: string;
  readonly name: string;
  readonly confirmedAt: number;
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
  readonly kind: HouseholdEventKind;
  /**
   * 参加した・抜けた・外された・権限が変わった人か、記録を外へ移した人か、新しいオーナーか、
   * エージェントの持ち主の名前。開けなければ null
   */
  readonly name: string | null;
  /** エージェントが書いたときだけ。記録の名前は、開けないか、種類「人」なら null */
  readonly agent: { readonly name: string | null; readonly record: string | null } | null;
  /** エージェントに使わせるかを変えたとき */
  readonly setting: AgentVaultSetting | null;
  readonly allowed: boolean | null;
  readonly isSelf: boolean;
  /** 変わった後の、できること。開けなければ null */
  readonly role: MemberRole | null;
  /** 外へ移した記録の名前。ほかの知らせか、開けなければ null */
  readonly title: string | null;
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
 * - `owner-returned`: サーバーを前の時点に戻したので、前のオーナーに戻っている。本人に確かめてもらう
 * - `went-back`: 見たことのある版より古いものが届いた
 * - `check`: サーバーを前の時点に戻したので、オーナーの自分が、人を確かめ直す
 * - `checking`: オーナーが確かめ直すのを待っている
 */
export type KeyState =
  | 'open'
  | 'locked'
  | 'missing'
  | 'unverified'
  | 'owner-changed'
  | 'owner-returned'
  | 'went-back'
  | 'check'
  | 'checking';

/** オーナーを譲る頼み */
export interface Handover {
  readonly id: string;
  /** 頼まれた人 */
  readonly accountId: string;
  /** 開けなければ null */
  readonly name: string | null;
  readonly expiresAt: number;
  /** 引き受けた。オーナーが替えるまでは、まだ替わらない */
  readonly isAccepted: boolean;
}

/** オーナーが選んだ、あとを頼む人。名前は名札ではなく、オーナーが名簿に書いた、確かめたときのもの */
export interface Successor {
  readonly accountId: string;
  /** 出せる文字がなければ null */
  readonly name: string | null;
  readonly isSelf: boolean;
  /** この人がオーナーになるときに、鍵を配る相手。自分も入る */
  readonly people: readonly {
    readonly accountId: string;
    /** オーナーの名簿にいる。いない人がいれば、替えられない */
    readonly isListed: boolean;
    /** オーナーが確かめたときの名前。なければ null */
    readonly name: string | null;
  }[];
}

/** オーナーの引き継ぎの申し出 */
export interface Offer {
  /** 取りやめになったら null */
  readonly id: string | null;
  /**
   * - `notifying`: オーナーに知らせを送っている
   * - `waiting`: `at` から替えられる
   * - `ready`: `at` まで替えられる
   * - `cancelled`: オーナーが開いた。`at` から、もう一度申し出られる。null なら、もう申し出られる
   * - `unsent`: 知らせを送れずに終わった
   * - `expired`: 替えないまま終わった
   */
  readonly step: 'notifying' | 'waiting' | 'ready' | 'cancelled' | 'unsent' | 'expired';
  readonly at: number | null;
  /** 申し出てから、まだ保管庫の画面を見ていない */
  readonly isNew: boolean;
}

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
  readonly invited: readonly Invited[];
  /** 鍵を入れ替えるまでの間の、抜けた人。オーナーにだけ見える */
  readonly left: readonly Gone[];
  /** オーナーの控えにいるのに、抜けた知らせもなく、一覧にいない人。サーバーが隠しているかもしれない */
  readonly missing: readonly Gone[];
  /** 抜けた人がいて、オーナーがまだ鍵を入れ替えていない */
  readonly needsNewKey: boolean;
  /** オーナーのアカウントが切り離されていれば、その理由 */
  readonly managerDetachedBy: 'reset' | 'withdrawal' | null;
  /** 譲る頼み。オーナーと、頼まれた人にだけ見える */
  readonly handover: Handover | null;
  /** あとを頼む人。選んでいないか、確かめられなければ null */
  readonly successor: Successor | null;
  /** `successor` の申し出。なければ null */
  readonly offer: Offer | null;
  /** 自分のすぐ後に、オーナーを引き継いだ人の名前。譲ったのではなく、引き継がれたときだけ */
  readonly takenOverBy: string | null;
  /** `owner-returned` のときの、オーナーに戻った人 */
  readonly returned: Gone | null;
  /** サーバーの様子が戻っている。確かめ直しが済むまで、記録を受け取りも送りもしない */
  readonly paused: boolean;
  /** この保管庫を、エージェントに使わせているか */
  readonly agentAccess: boolean;
  /** 種類「人」も、エージェントに見せているか */
  readonly agentPeople: boolean;
}

/** もう入っていないと分かった保管庫 */
export interface Departure {
  readonly id: string;
  /** 前に開けていなければ null */
  readonly name: string | null;
  readonly reason: EndReason | null;
}

export interface HouseholdList {
  /** 新しく作る・招く・参加することができるか */
  readonly enabled: boolean;
  /** 入っている共有の保管庫。参加した順 */
  readonly households: readonly Household[];
  /** 参加を申し込んで、認められるのを待っている数 */
  readonly waiting: number;
  /** 届いている、名前の招待。だれからのものかは、鍵を開くまで分からない */
  readonly received: readonly { readonly household: string; readonly expiresAt: number }[];
  /** リンクで確かめたことのある人。新しく確かめた順 */
  readonly people: readonly KnownPerson[];
  /** この端末の `people` が古い。鍵を開くと新しくなる */
  readonly hasNewPeople: boolean;
}

/** 開いた名前の招待。受けるか断る */
export interface Received {
  readonly household: string;
  /** 出せる名前でなければ null */
  readonly name: string | null;
  readonly manager: string | null;
  readonly role: MemberRole;
  readonly members: number;
  readonly expiresAt: number;
  readonly agentAccess: boolean;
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
      readonly agentAccess: boolean;
      /** もう自分が申し込んだ */
      readonly requested: boolean;
    };

export type JobKind =
  | 'create'
  | 'invite'
  | 'invite-by-name'
  | 'accept'
  | 'join'
  | 'approve'
  | 'rotate'
  | 'raise'
  | 'allow-agents'
  | 'disband'
  | 'take-over'
  | 'hand-over'
  | 'choose-successor'
  | 'offer-takeover'
  | 'complete-takeover';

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
  readonly received: Received | null;
  /** 作った招待の秘密 (リンクの `#` の後ろ)。画面を閉じるまでの間だけ */
  readonly invite: { readonly household: string; readonly secret: string } | null;
  /** 最後の操作ができなかった理由 */
  readonly problem: HouseholdErrorCode | null;
  /** 最後の操作でできたこと */
  readonly done: {
    /** `raise` は、下げたときも同じ */
    readonly kind: Exclude<JobKind, 'invite'>;
    readonly household: string;
    /** 外した人か、名前で招いた人か、新しいオーナーか、あとを頼む人の名前。開けなければ null */
    readonly people: readonly (string | null)[];
  } | null;
  /** 残すと決めたが、新しい鍵を渡してよいかを確かめられない人 */
  readonly unverified: { readonly household: string; readonly members: readonly string[] } | null;
  /** もう入っていないと分かり、まだ人に伝えていない保管庫 */
  readonly departed: readonly Departure[];
}

export const CLOSED: HouseholdState = {
  list: 'loading',
  notices: null,
  sending: null,
  joining: null,
  review: null,
  received: null,
  invite: null,
  problem: null,
  done: null,
  unverified: null,
  departed: [],
};
