import type { MemberRole } from '@torisetsu/domain/household';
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
  /** 保管庫の ID */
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
  /** 参加した人ができること */
  readonly role: MemberRole;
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
  /** 書き直した控えと、それに書いた、いちばん新しいオーナーの代。`/api/household` では送らない */
  readonly notes?: Versioned & { readonly term: number };
}

export type Refusal =
  | 'unauthenticated'
  /** 切り離したアカウント */
  | 'read-only'
  | 'proof-rejected'
  /** ない・入っていない・切れた・使った・相手が参加できない。どれなのかは分けない */
  | 'not-found'
  /** オーナーだけができる */
  | 'not-allowed'
  | 'id-taken'
  /** もうその保管庫に入っている */
  | 'already-in-household'
  /** 1 人が入れる数に達した */
  | 'too-many-households'
  /** 1 人がオーナーになれる数に達した */
  | 'too-many-owned'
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
  readonly role: MemberRole;
  readonly expiresAt: number;
  readonly members: number;
  readonly requested: boolean;
  readonly notesVersion: number;
}

interface StoredName extends Versioned {
  readonly keyVersion: number;
}

/** 入っている保管庫 */
export interface Household {
  readonly id: string;
  readonly keyVersion: number;
  /** オーナー。いなければ null */
  readonly managerId: string | null;
  readonly term: number;
  readonly name: StoredName;
  /** いまの版の鍵の、自分の包み */
  readonly keyWrap: { readonly kind: 'shared' | 'member'; readonly wrap: string } | null;
  readonly notes: Versioned & { readonly term: number };
  readonly members: readonly Member[];
  /** いちばん新しい変更の番号 */
  readonly latestChange: number;
  readonly products: number;
  readonly invites: readonly LiveInvite[];
}

export interface Member {
  readonly accountId: string;
  readonly name: StoredName;
  readonly role: MemberRole;
  readonly joinedAt: number;
}

export interface LiveInvite {
  readonly id: string;
  readonly keyVersion: number;
  readonly secret: string;
  readonly role: MemberRole;
  readonly expiresAt: number;
  readonly request: {
    readonly accountId: string;
    readonly content: string;
    readonly requestedAt: number;
    readonly nameVersion: number;
  } | null;
}

export interface HouseholdEvent {
  readonly id: string;
  readonly kind: 'joined';
  readonly accountId: string;
  readonly createdAt: number;
  readonly keyVersion: number;
  readonly content: string;
}

export interface Households {
  /** 参加した順 */
  readonly households: readonly Household[];
  /** 前に入っていて、もう入っていないもの。新しいものから */
  readonly ended: readonly { readonly id: string; readonly endedAt: number }[];
}

interface Refused {
  readonly refusal: Refusal;
}

/**
 * どの操作も、開いたセッションが続いていて、アカウントが無効でも切り離されてもいないことと、
 * その人ができることかを、書く文 (読むだけなら読む文) の条件で確かめる。
 * `vaultId` の保管庫に入っていなければ、ないものと同じに断る。
 */
export interface HouseholdStore {
  /** 入っている保管庫のすべて */
  list(session: OpenSession, now: number): Promise<Households | Refused>;
  /** @param since この日時か、それより後の知らせだけを返す */
  events(
    session: OpenSession,
    vaultId: string,
    since: number,
    now: number,
  ): Promise<{ readonly events: readonly HouseholdEvent[] } | Refused>;
  create(household: NewHousehold, proven: Proven): Promise<Outcome>;
  /** オーナーから届いた包みを、自分の鍵の包みに替える。することがなければ、何も書かない */
  rewrap(vaultId: string, rewrap: Rewrap, proven: Proven): Promise<Outcome>;
}

export interface InviteStore {
  create(vaultId: string, invite: NewInvite, proven: Proven): Promise<Outcome>;
  /** 招待を消す。申し込みがあれば、断ったことになる */
  cancel(session: OpenSession, vaultId: string, inviteId: string, now: number): Promise<Outcome>;
  open(
    session: OpenSession,
    lookup: string,
    now: number,
  ): Promise<{ readonly invite: OpenedInvite } | Refused>;
  request(request: JoinRequest, proven: Proven): Promise<Outcome>;
  approve(vaultId: string, approval: Approval, proven: Proven): Promise<Outcome>;
}

export interface HouseholdStores {
  readonly households: HouseholdStore;
  readonly invites: InviteStore;
}

export interface HouseholdDependencies extends HouseholdStores {
  /** 新しく作る・招く・参加することができるか */
  readonly enabled: boolean;
  /** 1 つ前の画面が使う `/api/household` の分。画面が `/api/shared` に移ったら消す (5-6) */
  readonly single: HouseholdStores & { readonly reader: SingleHouseholdReader };
  readonly now: () => number;
}

/** 1 人 1 つだったときの形で返すもの */
export interface SingleHousehold extends Pick<
  Household,
  'id' | 'keyVersion' | 'managerId' | 'term' | 'name' | 'notes'
> {
  readonly keyWrap: { readonly kind: 'account' | 'member'; readonly wrap: string };
  readonly members: readonly Omit<Member, 'role'>[];
  readonly invites: readonly Omit<LiveInvite, 'role'>[];
  readonly events: readonly HouseholdEvent[];
}

export interface SingleHouseholdReader {
  /** その人の 1 つの保管庫。`shared` の包みがあるものは、前の画面が開けないので、ないことにする */
  find(
    session: OpenSession,
    since: number,
    now: number,
  ): Promise<{ readonly household: SingleHousehold | null } | Refused>;
  /** `find` が返す保管庫の ID */
  current(accountId: string): Promise<string | undefined>;
}
