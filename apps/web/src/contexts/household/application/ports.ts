import type { AuthKey, Bytes } from '@torisetsu/crypto';
import type { EndReason, HouseholdEventKind, MemberRole } from '@torisetsu/domain/household';
import type { AgentTarget } from './agent-settings.ts';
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
  /** サーバーを前の時点に戻したので、前のオーナーに戻っている。確かめてもらうまで使わない */
  | 'owner-returned'
  /** 取り消すか断る前に、オーナーが替わっていた */
  | 'handed-over'
  /** いまの版の鍵が、まだ届いていない */
  | 'key-missing'
  /** 見たことのある版より古い鍵や控えが届いた */
  | 'key-went-back'
  /** 名前で招く相手か、名前で招いた人が、相手の控えにいない */
  | 'contact-missing'
  /** 取り消す前に、招いた人が受けていた */
  | 'accepted-first'
  /** 届いた招待が、だれからのものかを確かめられない */
  | 'sender-unknown'
  /** 新しい鍵を渡してよいかを、控えで確かめられない人がいる */
  | 'member-unverified'
  /** ほかの人がいる間は、なくせない */
  | 'has-members'
  /** 「消したもの」のほかに、中身が残っている */
  | 'not-empty'
  /** 前に外れたときの、送っていない変更が残っている */
  | 'unsettled'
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

/** 残す人のうち、新しい鍵を渡せない人がいる */
export class UnverifiedMembers extends HouseholdError {
  readonly members: readonly string[];

  constructor(members: readonly string[]) {
    super('member-unverified');
    this.members = members;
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

/** 作り直した名簿 */
export interface NewRoster extends Versioned {
  /** 自分のほかの全員の印。あとを頼む人を選んでいる間は、自分の分も */
  readonly seals: readonly { readonly accountId: string; readonly seal: Bytes }[];
  /** 名簿に書いた、あとを頼む人。渡さなければ、サーバーは選んだことを消す */
  readonly successor?: string;
}

export interface StoredRoster extends Versioned {
  /** 作ったオーナーの代 */
  readonly term: number;
  readonly keyVersion: number;
  /** 自分への印。オーナーの分は、1 つ前の画面が書いた名簿にはないことがある */
  readonly seal: Bytes | null;
}

export interface StoredName extends Versioned {
  /** 暗号化した鍵の版 */
  readonly keyVersion: number;
}

export interface StoredEvent {
  readonly id: string;
  readonly kind: HouseholdEventKind;
  /** 参加した・抜けた・外された・権限が変わった人か、新しいオーナーか、エージェントの持ち主 */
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
  /** 1 つ新しい版の鍵で暗号化した、前の版の鍵 */
  readonly previousKeys: readonly PreviousKey[];
  /** 抜けた人がいて、まだ鍵を入れ替えていない */
  readonly needsNewKey: boolean;
  /** サーバーを前の時点に戻した。オーナーが人を確かめ直すまで、ほかの人は開けない */
  readonly needsCheck: boolean;
  /** 次に書く版は、どれもこの数より大きくする */
  readonly versionFloor: number;
  /** 鍵を入れ替えるまでの間の、抜けた人。オーナーにだけ見える */
  readonly left: readonly { readonly accountId: string; readonly name: StoredName }[];
  /** オーナーのアカウントが切り離されていれば、その理由 */
  readonly managerDetachedBy: 'reset' | 'withdrawal' | null;
  /** `term` は、控えに書いた、いちばん新しいオーナーの代 */
  readonly notes: Versioned & { readonly term: number };
  readonly members: readonly {
    readonly accountId: string;
    readonly name: StoredName;
    readonly role: MemberRole;
    readonly joinedAt: number;
    readonly agentAllowed: boolean;
  }[];
  /** 記録の、いちばん新しい変更の番号。まだなければ 0 */
  readonly latestChange: number;
  readonly invites: readonly StoredInvite[];
  /** まだなければ null */
  readonly roster: StoredRoster | null;
  /** 名前で招いて、まだ受けていない人。オーナーにだけ見える */
  readonly directInvites: readonly StoredDirectInvite[];
  /** 譲る頼み。オーナーと、頼まれた人にだけ見える */
  readonly handover: {
    readonly id: string;
    /** 頼まれた人 */
    readonly accountId: string;
    readonly expiresAt: number;
    /** 引き受けた日時 */
    readonly acceptedAt: number | null;
  } | null;
  /** サーバーの言う、あとを頼む人。名簿を開いた中身と同じときだけ使う */
  readonly successor: string | null;
  /** オーナーの引き継ぎの申し出。申し出ていなければ null */
  readonly takeover: StoredTakeover | null;
  /** 新しいオーナーを伝える、自分への伝言 */
  readonly handoverMessages: readonly HandoverMessage[];
  readonly agentAccess: boolean;
  readonly agentPeople: boolean;
}

export interface StoredTakeover {
  /** 取りやめになったら null */
  readonly id: string | null;
  readonly requestedAt: number;
  /** 替えられる日時。オーナーに知らせを送れるまで null */
  readonly readyAt: number | null;
}

export interface HandoverMessage {
  /** 新しい代 */
  readonly term: number;
  /** サーバーの言う、伝えた人。本当にその人が書いたかは、開いて確かめる */
  readonly managerId: string;
  /** 譲ったか、引き継いだときの、鍵の版 */
  readonly keyVersion: number;
  readonly content: Bytes;
  /** 引き継いだときだけ。前のオーナーの名簿と、そのときの鍵の、自分の包み。譲ったときは null */
  readonly takeover: {
    readonly roster: StoredRoster & { readonly seal: Bytes };
    readonly keyWrap: StoredHousehold['keyWrap'];
  } | null;
}

export interface StoredDirectInvite {
  readonly id: string;
  /** 宛先 */
  readonly accountId: string;
  readonly role: MemberRole;
  readonly expiresAt: number;
}

/** 自分に届いた、名前の招待 */
export interface ReceivedInvite {
  readonly id: string;
  readonly householdId: string;
  /** サーバーの言うオーナーと代と権限。中身と違えば使わない */
  readonly managerId: string;
  readonly term: number;
  readonly role: MemberRole;
  readonly keyVersion: number;
  readonly content: Bytes;
  /** 「2 人だけの鍵」で包んだ、共有の VK */
  readonly keyWrap: Bytes;
  readonly expiresAt: number;
  readonly members: number;
  readonly agentAccess: boolean;
  /** 前にいたときの、自分の控えと名札の版。なければ 0 */
  readonly notesVersion: number;
  readonly nameVersion: number;
}

export interface NewDirectInvite {
  readonly id: string;
  /** 宛先 */
  readonly accountId: string;
  readonly keyVersion: number;
  readonly role: MemberRole;
  readonly content: Bytes;
  readonly keyWrap: Bytes;
  readonly notes: Versioned;
  readonly roster: NewRoster;
}

export interface Acceptance {
  readonly keyVersion: number;
  readonly keyWrap: Bytes;
  readonly memberName: Versioned;
  readonly notes: Versioned;
  readonly event: NewEvent;
}

export interface PreviousKey {
  readonly keyVersion: number;
  readonly previousVersion: number;
  readonly key: Bytes;
}

/** もう入っていない保管庫 */
export interface EndedHousehold {
  readonly id: string;
  readonly endedAt: number;
  /** 知らない理由なら null */
  readonly reason: EndReason | null;
}

export interface NewHousehold {
  readonly id: string;
  readonly keyWrap: Bytes;
  readonly keyPair: StoredKeyPair;
  readonly name: Bytes;
  readonly memberName: Bytes;
  readonly notes: Bytes;
  readonly roster: NewRoster;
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
  readonly agentAccess: boolean;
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
  readonly roster: NewRoster;
  /** 申し込んだ人を足した、相手の控え。前のものを開けなければ送らない */
  readonly contacts?: Versioned;
}

export interface NewEvent {
  readonly id: string;
  readonly content: Bytes;
}
export interface KeyedEvent extends NewEvent {
  readonly keyVersion: number;
}

/** 人を外し、保管庫の鍵を入れ替える */
export interface Removal {
  readonly keyVersion: number;
  readonly nextKeyVersion: number;
  readonly keyWrap: Bytes;
  readonly previousKey: Bytes;
  readonly name: Versioned;
  readonly memberName: Versioned;
  readonly notes: Versioned;
  /** 残る人のすべて。自分は入れない */
  readonly members: readonly {
    readonly accountId: string;
    readonly keyWrap: Bytes;
    readonly memberName: Versioned;
  }[];
  readonly removed: readonly { readonly accountId: string; readonly event: NewEvent }[];
  readonly roster: NewRoster;
}

/** 包み直した鍵と、書き直した控え */
export interface Rewrap {
  readonly keyVersion: number;
  readonly keyWrap: Bytes;
  readonly notes: Versioned & { readonly term: number };
  /** 確かめたオーナーを足した、相手の控え。足す人がいるときだけ */
  readonly contacts?: Versioned;
  /** 譲り受けたオーナーが、はじめて作る名簿 */
  readonly roster?: NewRoster;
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
  readonly messages: readonly { readonly accountId: string; readonly content: Bytes }[];
  readonly event: NewEvent;
}

/** あとを頼む人を選ぶか、取り消す */
export interface Choice {
  readonly keyVersion: number;
  /** 取り消すなら null。名簿にも同じ人を書く */
  readonly accountId: string | null;
  readonly roster: NewRoster;
}

/** あとを頼まれた人が、オーナーになる */
export interface Takeover extends Omit<Handover, 'accountId'> {
  /** 申し出の ID */
  readonly id: string;
}

/** サーバーにある、いまの様子 */
export interface Listed {
  readonly enabled: boolean;
  readonly households: readonly StoredHousehold[];
  readonly ended: readonly EndedHousehold[];
  readonly received: readonly ReceivedInvite[];
  /** 相手の控え。まだなければ null */
  readonly contacts: Versioned | null;
}

/** 失敗はすべて HouseholdError。書くものは、同じ内容なら何度送っても 1 回だけ効く */
export interface HouseholdApi {
  /** 入っている共有の保管庫のすべて */
  list(): Promise<Listed>;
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
  inviteDirectly(vaultId: string, invite: NewDirectInvite, authKey: AuthKey): Promise<void>;
  /**
   * 名前の招待を、オーナーが取り消すか、宛先の人が断る
   * @param replaceKey 鍵の入れ替えが要る印も付ける。オーナーだけ
   */
  endDirectInvite(vaultId: string, id: string, replaceKey: boolean): Promise<void>;
  acceptInvite(
    vaultId: string,
    id: string,
    acceptance: Acceptance,
    authKey: AuthKey,
  ): Promise<void>;
  remove(vaultId: string, removal: Removal, authKey: AuthKey): Promise<void>;
  /** @param event いまの版の鍵を開けなければ null。知らせは残らない */
  leave(vaultId: string, event: KeyedEvent | null): Promise<void>;
  /** @param authKey 「編集できる」に上げるときだけ渡す */
  changeRole(
    vaultId: string,
    member: string,
    event: KeyedEvent,
    authKey: AuthKey | null,
  ): Promise<void>;
  /**
   * エージェントに使わせるかを変える
   * @param authKey 許すときだけ渡す。null なら止める
   */
  setAgents(
    vaultId: string,
    target: AgentTarget,
    event: KeyedEvent,
    authKey: AuthKey | null,
  ): Promise<void>;
  rename(vaultId: string, name: StoredName): Promise<void>;
  renameSelf(vaultId: string, name: StoredName): Promise<void>;
  disband(vaultId: string, authKey: AuthKey): Promise<void>;
  /** オーナーを譲り受けてほしいと頼む */
  askHandover(vaultId: string, id: string, member: string): Promise<void>;
  /** 頼みを、オーナーが取り消すか、相手が断る */
  cancelHandover(vaultId: string, id: string): Promise<void>;
  acceptHandover(vaultId: string, id: string, authKey: AuthKey): Promise<void>;
  completeHandover(vaultId: string, handover: Handover, authKey: AuthKey): Promise<void>;
  chooseSuccessor(vaultId: string, choice: Choice, authKey: AuthKey): Promise<void>;
  /** オーナーの引き継ぎを申し出る。まだ何も替わらない */
  requestTakeover(vaultId: string, id: string, event: KeyedEvent, authKey: AuthKey): Promise<void>;
  completeTakeover(vaultId: string, takeover: Takeover, authKey: AuthKey): Promise<void>;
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
