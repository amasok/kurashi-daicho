import type { AgentVaultSetting } from '@torisetsu/domain/agent';
import type { EndReason, HouseholdEventKind, MemberRole } from '@torisetsu/domain/household';
import type { Notice, OpenSession } from '../../identity/index.ts';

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

/** 作り直した名簿。`seals` は、人ごとの印 */
export interface NewRoster extends Versioned {
  readonly seals: readonly { readonly accountId: string; readonly seal: string }[];
  /** 名簿に書いた、あとを頼む人。なければ、選んだことが消える */
  readonly successor?: string | undefined;
}

/** 受け取る人に返す名簿 */
export interface StoredRoster extends Versioned {
  readonly term: number;
  readonly keyVersion: number;
  /** その人への印。印のない人には null */
  readonly seal: string | null;
}

export interface NewHousehold {
  /** 保管庫の ID */
  readonly id: string;
  readonly keyWrap: string;
  readonly keyPair: KeyPair;
  readonly name: string;
  readonly memberName: string;
  readonly notes: string;
  readonly roster?: NewRoster | undefined;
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
  readonly event: NewEvent;
  readonly roster?: NewRoster | undefined;
  /** 書き直した、本人の相手の控え */
  readonly contacts?: Versioned | undefined;
}

/** 名前の招待 */
export interface NewDirectInvite {
  readonly id: string;
  /** 宛先 */
  readonly accountId: string;
  readonly keyVersion: number;
  readonly role: MemberRole;
  readonly content: string;
  readonly keyWrap: string;
  readonly notes: Versioned;
  readonly roster: NewRoster;
}

export interface Acceptance {
  readonly inviteId: string;
  readonly keyVersion: number;
  readonly keyWrap: string;
  readonly memberName: Versioned;
  readonly notes: Versioned;
  readonly event: NewEvent;
}

export interface Rewrap {
  readonly keyVersion: number;
  readonly keyWrap: string;
  /** 書き直した控えと、それに書いた、いちばん新しいオーナーの代 */
  readonly notes: Versioned & { readonly term: number };
  readonly contacts?: Versioned | undefined;
  /** 譲り受けたオーナーが、はじめて作る名簿 */
  readonly roster?: NewRoster | undefined;
}

/** オーナーを替える */
export interface Handover {
  /** 頼みの ID */
  readonly id: string;
  /** 新しいオーナー */
  readonly accountId: string;
  readonly keyVersion: number;
  /** 新しい代 */
  readonly term: number;
  /** いまのメンバー全員への伝言。自分も入れる */
  readonly messages: readonly { readonly accountId: string; readonly content: string }[];
  readonly event: NewEvent;
}

/** オーナーを引き継ぐ */
export type Takeover = Omit<Handover, 'accountId'>;

/** 暗号化した知らせ */
export interface NewEvent {
  readonly id: string;
  readonly content: string;
}

/** 人を外し、鍵を入れ替える */
export interface Removal {
  readonly keyVersion: number;
  readonly nextKeyVersion: number;
  readonly keyWrap: string;
  readonly previousKey: string;
  readonly name: Versioned;
  readonly memberName: Versioned;
  readonly notes: Versioned;
  /** 残る人のすべて。オーナーは入れない */
  readonly members: readonly {
    readonly accountId: string;
    readonly keyWrap: string;
    readonly memberName: Versioned;
  }[];
  readonly removed: readonly { readonly accountId: string; readonly event: NewEvent }[];
  readonly roster?: NewRoster | undefined;
}

export interface Rename {
  readonly keyVersion: number;
  readonly name: Versioned;
}

/** `authKey` は、上げるときだけ要る */
export type RoleChange = { readonly event: NewEvent & { readonly keyVersion: number } } & (
  { readonly role: 'view' } | { readonly role: 'edit'; readonly authKeyHash: string }
);

/** エージェントの設定の 1 つの、変えた後の値。`authKeyHash` は、許すときだけ要る */
export type AgentChange = { readonly event: NewEvent & { readonly keyVersion: number } } & (
  { readonly allowed: false } | { readonly allowed: true; readonly authKeyHash: string }
);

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
  /** ほかの人が残っている */
  | 'household-has-members'
  /** 中身が残っている */
  | 'household-not-empty'
  | 'daily-limit';

/** 同じ内容の送り直しで、もう書けていれば、何も書かずに `done` を返す */
export type Outcome = 'done' | Refusal;

export interface OpenedInvite {
  readonly id: string;
  readonly householdId: string;
  /** オーナー */
  readonly managerId: string;
  readonly keyVersion: number;
  readonly content: string;
  readonly role: MemberRole;
  readonly expiresAt: number;
  readonly members: number;
  readonly agentAccess: boolean;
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
  readonly previousKeys: readonly PreviousKey[];
  /** 抜けた人がいて、鍵を入れ替えていない */
  readonly needsNewKey: boolean;
  /** D1 を前の時点に戻した後、オーナーが人を確かめ直していない */
  readonly needsCheck: boolean;
  readonly versionFloor: number;
  /** 鍵を入れ替えるまでの間の、抜けた人。オーナーにだけ返す */
  readonly left: readonly Pick<Member, 'accountId' | 'name'>[];
  readonly managerDetachedBy: 'reset' | 'withdrawal' | null;
  readonly members: readonly Member[];
  /** いちばん新しい変更の番号 */
  readonly latestChange: number;
  readonly products: number;
  /** エージェントに使わせるか */
  readonly agentAccess: boolean;
  /** 種類「人」を、エージェントに見せるか */
  readonly agentPeople: boolean;
  readonly invites: readonly LiveInvite[];
  readonly roster: StoredRoster | null;
  /** 名前で招いて、まだ受けていない人。オーナーにだけ返す */
  readonly directInvites: readonly {
    readonly id: string;
    readonly accountId: string;
    readonly role: MemberRole;
    readonly expiresAt: number;
  }[];
  /** 譲る頼み。オーナーと、頼まれた人にだけ返す */
  readonly handover: {
    readonly id: string;
    /** 頼まれた人 */
    readonly accountId: string;
    readonly expiresAt: number;
    /** 引き受けた日時 */
    readonly acceptedAt: number | null;
  } | null;
  /** 新しいオーナーを伝える、自分への伝言。代の順 */
  readonly handoverMessages: readonly {
    readonly term: number;
    /** 伝えた人 */
    readonly managerId: string;
    readonly keyVersion: number;
    readonly content: string;
    /** 引き継いだときだけ。前のオーナーの名簿と、そのときの自分の包み */
    readonly takeover: {
      readonly roster: StoredRoster & { readonly seal: string };
      readonly keyWrap: Household['keyWrap'];
    } | null;
  }[];
  /** あとを頼む人 */
  readonly successor: string | null;
  /** 引き継ぎの申し出 */
  readonly takeover: {
    /** 取りやめになったら null */
    readonly id: string | null;
    readonly requestedAt: number;
    readonly readyAt: number | null;
  } | null;
}

/** 自分に届いた、名前の招待 */
export interface ReceivedInvite {
  readonly id: string;
  readonly householdId: string;
  /** いまのオーナー */
  readonly managerId: string;
  readonly term: number;
  readonly role: MemberRole;
  readonly keyVersion: number;
  readonly content: string;
  readonly keyWrap: string;
  readonly expiresAt: number;
  readonly members: number;
  readonly agentAccess: boolean;
  readonly notesVersion: number;
  readonly nameVersion: number;
}

/** `keyVersion` の鍵で暗号化した、`previousVersion` の鍵 */
export interface PreviousKey {
  readonly keyVersion: number;
  readonly previousVersion: number;
  readonly key: string;
}

export interface Member {
  readonly accountId: string;
  readonly name: StoredName;
  readonly role: MemberRole;
  readonly joinedAt: number;
  /** その人のエージェントに使わせるか。オーナーの行では見ない */
  readonly agentAllowed: boolean;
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
  readonly kind: HouseholdEventKind;
  readonly accountId: string;
  readonly createdAt: number;
  readonly keyVersion: number;
  readonly content: string;
}

export interface Households {
  /** 参加した順 */
  readonly households: readonly Household[];
  readonly received: readonly ReceivedInvite[];
  /** 相手の控え */
  readonly contacts: Versioned | null;
  /** 前に入っていて、もう入っていないもの。新しいものから */
  readonly ended: readonly {
    readonly id: string;
    readonly endedAt: number;
    readonly reason: EndReason | null;
  }[];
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
  /**
   * 入っている保管庫のすべて。自分がオーナーの保管庫に、引き継ぎの申し出があれば、取りやめにしてから返す。
   * 切り離したアカウントは断るが、そのときも取りやめにする (docs/takeover.md)
   */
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

export interface DirectInviteStore {
  create(vaultId: string, invite: NewDirectInvite, proven: Proven): Promise<Outcome>;
  /** オーナーが取り消すか、宛先の人が断る。`replaceKey` は、鍵の入れ替えが要る印を付ける */
  cancel(
    session: OpenSession,
    vaultId: string,
    inviteId: string,
    options: { readonly replaceKey: boolean },
    now: number,
  ): Promise<Outcome>;
  accept(vaultId: string, acceptance: Acceptance, proven: Proven): Promise<Outcome>;
}

export interface HandoverStore {
  /** 頼む。まだ何も替わらない */
  request(
    session: OpenSession,
    vaultId: string,
    request: { readonly id: string; readonly accountId: string },
    now: number,
  ): Promise<Outcome>;
  /** オーナーが取り消すか、頼まれた人が断る */
  cancel(session: OpenSession, vaultId: string, id: string, now: number): Promise<Outcome>;
  accept(vaultId: string, id: string, proven: Proven): Promise<Outcome>;
  /** 伝言を置き、オーナーと代を替える */
  complete(vaultId: string, handover: Handover, proven: Proven): Promise<Outcome>;
}

/** オーナーの引き継ぎ (docs/takeover.md) */
export interface TakeoverStore {
  /** あとを頼む人を選ぶ。取り消すなら、`successor` のない名簿を渡す */
  choose(
    vaultId: string,
    choice: { readonly keyVersion: number; readonly roster: NewRoster },
    proven: Proven,
  ): Promise<Outcome>;
  /** 申し出る。まだ何も替わらない */
  request(
    vaultId: string,
    request: { readonly id: string; readonly event: NewEvent & { readonly keyVersion: number } },
    proven: Proven,
  ): Promise<TakeoverOutcome>;
  /** 伝言を置き、本人をオーナーにする */
  complete(vaultId: string, takeover: Takeover, proven: Proven): Promise<TakeoverOutcome>;
}

export interface TakeoverOutcome {
  readonly outcome: Outcome;
  /** いま書いた、オーナーへの知らせ。応答の後に送る */
  readonly notice?: Notice;
}

export interface MemberStore {
  /** 人を外し、鍵を入れ替える。抜けた人がいたときと、確かめ直すときは、外す人がいなくてもよい */
  remove(vaultId: string, removal: Removal, proven: Proven): Promise<Outcome>;
  /**
   * 最後の 1 人が抜けると、保管庫も消える
   * @param event いまの鍵を開けない人は、知らせを作れないので null
   */
  leave(
    session: OpenSession,
    vaultId: string,
    event: (NewEvent & { readonly keyVersion: number }) | null,
    now: number,
  ): Promise<Outcome>;
  changeRole(
    session: OpenSession,
    vaultId: string,
    memberId: string,
    change: RoleChange,
    now: number,
  ): Promise<Outcome>;
  /** 保管庫の名前を変える */
  rename(session: OpenSession, vaultId: string, rename: Rename, now: number): Promise<Outcome>;
  /** 自分の名札を変える */
  renameSelf(session: OpenSession, vaultId: string, rename: Rename, now: number): Promise<Outcome>;
  /** オーナーだけになった、空の保管庫をなくす */
  disband(vaultId: string, proven: Proven): Promise<Outcome>;
}

/** エージェントの設定。オーナーだけが変えられる。許すほうだけ、証しが要り、操作の重さを数える */
export interface AgentSettingStore {
  /** 保管庫の設定を変える */
  setVault(
    session: OpenSession,
    vaultId: string,
    setting: AgentVaultSetting,
    change: AgentChange,
    now: number,
  ): Promise<Outcome>;
  /** その人のエージェントに使わせるかを変える。オーナー自身は、いつも使える */
  setMember(
    session: OpenSession,
    vaultId: string,
    memberId: string,
    change: AgentChange,
    now: number,
  ): Promise<Outcome>;
}

export interface HouseholdDependencies {
  readonly households: HouseholdStore;
  readonly members: MemberStore;
  readonly invites: InviteStore;
  readonly directInvites: DirectInviteStore;
  readonly handovers: HandoverStore;
  readonly takeovers: TakeoverStore;
  readonly agents: AgentSettingStore;
  /** 新しく作る・招く・参加することができるか */
  readonly enabled: boolean;
  readonly now: () => number;
}
