import type { OpenSession } from '../../identity/index.ts';

/** 書く操作に付ける、本人の証し。合うかどうかは、書く文の条件で確かめる */
export interface Proven {
  readonly session: OpenSession;
  readonly authKeyHash: string;
  readonly now: number;
}

/** 本人の鍵の組 */
export interface KeyPair {
  readonly publicKey: string;
  readonly wrap: string;
}

/** 書き直すたびに版を進める暗号文 */
export interface Versioned {
  readonly version: number;
  readonly content: string;
}

export interface NewHousehold {
  /** 家族の保管庫の ID。家族の ID を兼ねる */
  readonly id: string;
  readonly keyWrap: string;
  readonly keyPair: KeyPair;
  readonly name: string;
  readonly memberName: string;
  readonly notes: string;
}

export interface NewInvite {
  readonly id: string;
  readonly keyVersion: number;
  readonly lookup: string;
  readonly content: string;
  readonly secret: string;
}

export interface JoinRequest {
  readonly inviteId: string;
  readonly lookup: string;
  readonly keyPair: KeyPair;
  readonly content: string;
  readonly notes: Versioned;
}

export interface Approval {
  readonly inviteId: string;
  readonly keyVersion: number;
  /** 画面で見た申し込みの中身 */
  readonly request: string;
  readonly keyWrap: string;
  readonly memberName: Versioned;
  readonly notes: Versioned;
  readonly event: { readonly id: string; readonly content: string };
}

export interface Rewrap {
  readonly keyVersion: number;
  readonly keyWrap: string;
}

export type Refusal =
  | 'unauthenticated'
  /** 切り離したアカウント */
  | 'read-only'
  | 'proof-rejected'
  /** ない・入っていない・切れた・使った・相手が参加できない。どれなのかは分けない */
  | 'not-found'
  /** 自分の家族では、管理者だけができる */
  | 'not-allowed'
  | 'id-taken'
  | 'already-in-household'
  | 'key-pair-changed'
  | 'vault-key-changed'
  | 'invite-taken'
  | 'too-many-invites'
  | 'household-full'
  | 'household-changed'
  | 'daily-limit';

/** 同じ内容の送り直しで、もう書けていれば、何も書かずに `done` を返す */
export type Outcome = 'done' | Refusal;

export interface OpenedInvite {
  readonly id: string;
  readonly householdId: string;
  readonly keyVersion: number;
  readonly content: string;
  readonly expiresAt: number;
  readonly members: number;
  readonly requested: boolean;
  readonly notesVersion: number;
}

interface StoredName extends Versioned {
  readonly keyVersion: number;
}

export interface Household {
  readonly id: string;
  readonly keyVersion: number;
  readonly managerId: string | null;
  readonly term: number;
  readonly name: StoredName;
  readonly keyWrap: { readonly kind: 'account' | 'member'; readonly wrap: string };
  readonly notes: Versioned & { readonly term: number };
  readonly members: readonly {
    readonly accountId: string;
    readonly name: StoredName;
    readonly joinedAt: number;
  }[];
  readonly invites: readonly {
    readonly id: string;
    readonly keyVersion: number;
    readonly secret: string;
    readonly expiresAt: number;
    readonly request: {
      readonly accountId: string;
      readonly content: string;
      readonly requestedAt: number;
      readonly nameVersion: number;
    } | null;
  }[];
  readonly events: readonly {
    readonly id: string;
    readonly kind: 'joined';
    readonly accountId: string;
    readonly createdAt: number;
    readonly keyVersion: number;
    readonly content: string;
  }[];
}

/**
 * どの操作も、開いたセッションが続いていて、アカウントが無効でも切り離されてもいないことと、
 * その人ができることかを、書く文 (読むだけなら読む文) の条件で確かめる。
 */
export interface HouseholdStore {
  /** @param since この日時か、それより後の知らせだけを返す */
  find(
    session: OpenSession,
    since: number,
    now: number,
  ): Promise<{ readonly household: Household | null } | { readonly refusal: Refusal }>;
  create(household: NewHousehold, proven: Proven): Promise<Outcome>;
  /** 管理者から届いた包みを、自分の鍵の包みに替える。もう替わっていれば、何もしない */
  rewrap(rewrap: Rewrap, proven: Proven): Promise<Outcome>;
}

export interface InviteStore {
  create(invite: NewInvite, proven: Proven): Promise<Outcome>;
  /** 招待を消す。申し込みがあれば、断ったことになる */
  cancel(session: OpenSession, inviteId: string, now: number): Promise<Outcome>;
  open(
    session: OpenSession,
    lookup: string,
    now: number,
  ): Promise<{ readonly invite: OpenedInvite } | { readonly refusal: Refusal }>;
  request(request: JoinRequest, proven: Proven): Promise<Outcome>;
  approve(approval: Approval, proven: Proven): Promise<Outcome>;
}

export interface HouseholdDependencies {
  readonly households: HouseholdStore;
  readonly invites: InviteStore;
  /** 新しく作る・招く・参加することができるか */
  readonly enabled: boolean;
  readonly now: () => number;
}
