import type {
  AgentAssetScope,
  AgentIdleDays,
  AgentPause,
  AgentPermissions,
  AgentRestChange,
  AgentVaultSetting,
  AgentVaultSettings,
} from '@torisetsu/domain/agent';
import type { AgentEventKind } from '@torisetsu/domain/household';
import type { CalendarDate, ManualProblem } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import type { SignalSchedule } from '@torisetsu/domain/reminder';
import type { KeyChange, Notice, OpenSession } from '../../identity/index.ts';

/** サーバーに置くもの。トークンも名前も、サーバーには読めない形で届く */
interface SealedToken extends AgentPermissions {
  readonly id: string;
  /** 名前の暗号文 */
  readonly name: string;
  readonly vaultId: string;
  readonly keyVersion: number;
}

export interface NewAgentToken extends SealedToken {
  /** トークンから導いた、探すための値 */
  readonly lookup: string;
  readonly keyWrap: string;
  /** 一緒に使う、共有の保管庫 */
  readonly shared: readonly SharedVaultKey[];
  readonly idleDays: AgentIdleDays;
  /** null は、選んでいない */
  readonly assetScope: AgentAssetScope | null;
}

/** トークンから導いた鍵で包んだ、共有の VK */
interface SharedVaultKey {
  readonly vaultId: string;
  readonly keyVersion: number;
  readonly keyWrap: string;
}

export interface AgentToken extends SealedToken {
  readonly createdAt: number;
  readonly expiresAt: number;
  /** UTC の日付 */
  readonly lastUsedOn: string | null;
  /** いまの版の鍵を持っている、共有の保管庫 */
  readonly sharedVaultIds: readonly string[];
  /** 資産を見せる範囲。持ち主がまだ選んでいなければ null (見せない) */
  readonly assetScope: AgentAssetScope | null;
  readonly rest: {
    /** だれが止めたか。使えるなら null */
    readonly paused: AgentPause | null;
    readonly idleDays: AgentIdleDays;
    /** いま止まっている間に、最後に使おうとされた UTC の日付 */
    readonly triedOn: string | null;
    /** 保管庫の鍵が替わって、もう使えない */
    readonly isOutdated: boolean;
  };
  readonly places: {
    /** どの国からでも使える */
    readonly anywhere: boolean;
    /** いつもの国。まだ覚えていなければ null */
    readonly countries: string[] | null;
    /** 断った国と、その日のはじめの日時。新しい順。いまは使える国は入れない */
    readonly blocked: { readonly country: string; readonly at: number }[];
  };
}

/** 書けなかった理由 */
export type CreateRefusal =
  /** 確かめた後に、ログアウトなどで使えなくなった */
  | 'unauthenticated'
  /** 見ることだけができるアカウント */
  | 'read-only'
  | 'proof-rejected'
  /** 保管庫がないか、開けない */
  | 'not-found'
  | 'vault-key-changed'
  /** 違う中身で、同じ ID か同じ値が使われている。止めたものも同じ */
  | 'id-taken'
  | 'too-many-tokens'
  | 'daily-limit';

export interface AgentTokenStore {
  /** いま使えるもの。新しい順 */
  list(accountId: string, now: number): Promise<AgentToken[]>;
  /**
   * トークン・鍵の包み・知らせを、すべて書くか、どれも書かない。数の上限も、書く文の条件で確かめる。
   * 同じものがもう書けていれば、何も書かずに 'resumed' を返す。
   */
  create(token: NewAgentToken, change: KeyChange): Promise<'created' | 'resumed' | CreateRefusal>;
  /**
   * すぐに使えなくし、鍵の包みを消す。もう止まっていても 'stopped' を返す。
   * ほかの人のものは、ないのと同じにする。
   */
  stop(
    session: OpenSession,
    id: string,
    now: number,
  ): Promise<'stopped' | 'not-found' | 'unauthenticated'>;
}

/** 一時停止・資産を見せる範囲・使える国を変えられなかった理由 */
export type RestRefusal =
  | SettingRefusal
  | Extract<CreateRefusal, 'vault-key-changed'>
  /** いつもの国の数の上限 */
  | 'too-many-countries';

export interface AgentRestStore {
  /**
   * 一時停止・再開・止まるまでの日数・資産を見せる範囲・使える国を変える。もうそうなっていれば、何も書かずに 'done' を返す。
   * ほかの人のものは、ないのと同じにする
   * @param authKeyHash null なら、止めるほうの変更だけができる。渡せば、許すほうの変更として数える
   */
  change(
    session: OpenSession,
    id: string,
    change: AgentRestChange,
    authKeyHash: string | null,
    now: number,
  ): Promise<'done' | RestRefusal>;
}

/** 要求が来た場所。Cloudflare が付けた `request.cf` だけから作る。IP アドレスは持たない */
export interface AgentPlace {
  /** 2 文字の符号。分からなければ `XX`、Tor は `T1` */
  readonly country: string;
  /** ネットワークの番号。分からなければ 0 */
  readonly asn: number;
  /** ネットワークの名前。分からなければ空 */
  readonly network: string;
}

/** 1 回の呼び出しで、読んだ・足したか直した・消した数 */
export interface AgentUseCounts {
  readonly reads: number;
  readonly writes: number;
  readonly deletes: number;
}

/** 1 日の、1 つの場所からの利用 */
export interface AgentUse extends AgentUseCounts {
  /** 日本の日付 */
  readonly day: string;
  /** null は、1 日に残せる数を超えた分をまとめた「そのほか」 */
  readonly place: (AgentPlace & { readonly isNew: boolean }) | null;
  readonly lastAt: number;
}

export interface AgentUseStore {
  /** 新しい日が先。ほかの人のものと、もう使えないものは undefined */
  list(accountId: string, tokenId: string, now: number): Promise<AgentUse[] | undefined>;
}

/** 使った場所を残す。場所は、作るときに決まっている */
export interface AgentUseLog {
  /** 1 回の呼び出しにつき 1 行だけ書く */
  note(tokenId: string, counts: AgentUseCounts, now: number): Promise<void>;
  /**
   * 違う国からの利用を断ったことを残す。1 つのトークンにつき、国ごとに 1 日 1 行、合わせて 3 行まで
   * @param notice 前に知らせてから 7 日たっていれば、一緒に書く
   * @returns 知らせを書いたか
   */
  noteBlocked(tokenId: string, notice: Notice, now: number): Promise<boolean>;
}

/** 保管庫の設定を変えられなかった理由 */
export type SettingRefusal = Extract<
  CreateRefusal,
  'unauthenticated' | 'read-only' | 'proof-rejected' | 'not-found' | 'daily-limit'
>;

/** 自分だけの保管庫の、エージェントの設定 */
export interface AgentVaultStore {
  read(session: OpenSession, now: number): Promise<AgentVaultSettings | undefined>;
  /**
   * もうその値なら、何も書かずに 'done' を返す
   * @param authKeyHash 許すときだけ要る
   */
  set(
    session: OpenSession,
    setting: AgentVaultSetting,
    change: { readonly allowed: false } | { readonly allowed: true; readonly authKeyHash: string },
    now: number,
  ): Promise<'done' | SettingRefusal>;
}

/** 1 つの保管庫の鍵。トークンから導いた鍵で包んである */
export interface AgentVaultKey {
  readonly vaultId: string;
  readonly keyVersion: number;
  readonly keyWrap: string;
}

/** トークンから開いた、1 つの要求の間の権限と、使う保管庫。鍵は、包まれたまま */
export interface AgentSession extends AgentPermissions, AgentVaultKey {
  /** トークンの ID */
  readonly id: string;
  /** 名前の暗号文。`home` の鍵で開く */
  readonly name: string;
  readonly accountId: string;
  /** 持ち主が、アプリの運営者。1 日の回数の上限だけを変える。要求のたびに確かめ直す */
  readonly isOperator: boolean;
  /** トークンの、自分だけの保管庫 */
  readonly home: AgentVaultKey;
  readonly isShared: boolean;
  /** 持ち主が、使う保管庫に書ける。「見るだけ」の人なら false */
  readonly canWrite: boolean;
  /** 種類「人」を見せる。読む文と書く文も、いまも許しているかを確かめる */
  readonly showsPeople: boolean;
  /** 資産を見せる範囲。読む文と書く文も、いまも狭まっていないかを確かめる */
  readonly assetScope: AgentAssetScope;
  /** `keyVersion` の鍵で暗号化した、`previousVersion` の鍵。古い順。共有の保管庫だけ */
  readonly previousKeys: readonly PreviousKey[];
}

declare const COUNTED: unique symbol;
declare const REACHES_VAULT: unique symbol;
declare const WRITABLE: unique symbol;

/**
 * 1 日の回数に数えた呼び出し。印は型だけにあり、`session.ts` の関数を通ると付く。
 * 広げて写しても印は残るので、使う保管庫を替えるのは、数える前だけにする
 */
export type CountedCall = AgentSession & { readonly [COUNTED]: true };
/** 使う保管庫がいまも使えることも、数えるときに確かめた。鍵を開くのと、製品を読むのに要る */
export type CountedSession = CountedCall & { readonly [REACHES_VAULT]: true };
/** 持ち主がその保管庫に書けることも確かめた。書くのに要る */
export type WritingSession = CountedSession & { readonly [WRITABLE]: true };

export interface PreviousKey {
  readonly keyVersion: number;
  readonly previousVersion: number;
  readonly key: string;
}

/** 道具の見せ方。使う保管庫を選ぶ前に決まるもの */
export interface AgentReach {
  /** 共有の保管庫の包みがある。使えるかは、まだ分からない */
  readonly hasShared: boolean;
  /** いま使える保管庫のどれかで、「人」を許している */
  readonly reachesPeople: boolean;
}

/** `find` が返すもの。使う保管庫は、自分だけの保管庫 */
export type AgentLogin = AgentSession & AgentReach & { readonly held: null };

/** 正しいトークンだが、いまは使えない。鍵の包みも、保管庫も渡さない */
export interface HeldLogin extends AgentPermissions, AgentReach {
  /** 一時停止しているか、いつもと違う国から使われた。どちらもなら `paused` */
  readonly held: 'paused' | 'away';
  /** トークンの ID */
  readonly id: string;
  readonly accountId: string;
}

/** いま使える、共有の保管庫 */
export interface SharedVault extends AgentVaultKey {
  /** 名前の暗号文と、暗号化した鍵の版と、名前の版 */
  readonly name: {
    readonly content: string;
    readonly keyVersion: number;
    readonly version: number;
  };
  readonly canWrite: boolean;
  readonly showsPeople: boolean;
}

export type CallOutcome =
  | 'counted'
  | 'daily-limit'
  | 'unauthenticated'
  /** その保管庫は使えない。どの条件のせいかは分けない */
  | 'vault-unavailable'
  /** 要求の途中で、持ち主が資産を見せる範囲を狭めた */
  | 'assets-narrowed';

export interface AgentSessionStore {
  /** 止めた・切れた・切り離した・知らないトークンは、どれも undefined */
  find(lookup: string, now: number): Promise<AgentLogin | HeldLogin | undefined>;
  /** 止まっている間に使おうとされたことを残す。書くのは、1 つのトークンにつき 1 日 (UTC) 1 行まで */
  noteTried(tokenId: string, now: number): Promise<void>;
  /** 使う保管庫を、共有のものに替える。いま使えなければ undefined */
  choose(session: AgentSession, vaultId: string, now: number): Promise<AgentSession | undefined>;
  /** いま使える、共有の保管庫。自分だけの保管庫が使えるかも一緒に返す */
  vaults(
    session: AgentSession,
    now: number,
  ): Promise<{ readonly home: boolean; readonly shared: readonly SharedVault[] }>;
  /**
   * 道具を呼ぶ 1 回を数え、まだ国を覚えていなければ、いまの国を覚える。まだ使えることも、同じ文で
   * 確かめる。断るときは、1 行も書かない
   * @param needsVault 使う保管庫がまだ使えることも確かめるか
   */
  countCall(session: AgentSession, now: number, needsVault?: boolean): Promise<CallOutcome>;
  /** 読むか書く文が断ったときに、何が使えなくなったのかを確かめる */
  whyClosed(
    session: AgentSession,
    now: number,
  ): Promise<Extract<CallOutcome, 'unauthenticated' | 'vault-unavailable' | 'assets-narrowed'>>;
}

/** 書くときに残す知らせ。中身は、使う保管庫の鍵で暗号化してある。共有の保管庫だけ */
export interface AgentNotice {
  readonly kind: AgentEventKind;
  readonly id: string;
  readonly content: string;
}

/** 製品を書くエージェント */
export type AgentWriter = AgentSession & { readonly notice: AgentNotice | undefined };

/** 暗号文のままの製品。「消したもの」は入らない */
export interface SealedProduct {
  readonly id: string;
  readonly version: number;
  readonly keyVersion: number;
  /** 保管庫の中での、変更の番号 */
  readonly change: number;
  readonly record: string;
}

export interface SealedPage {
  readonly products: SealedProduct[];
  readonly more: boolean;
  /** 同じ時点の保管庫の、最後の変更の番号。「消したもの」の分も入る */
  readonly latest: number;
}

/** どちらも、トークンがもう使えなければ undefined */
// 引数の型を厳しく比べるように、どれもメソッドの形では書かない。書くと、`ToolDependencies` を受け取る所に、
// 数えていない session で読む道具を渡せてしまう
export interface ProductReader {
  /** `after` より後に変わったもの。1 回の要求で復号できる分だけ */
  readonly page: (
    session: AgentSession,
    after: number,
    now: number,
  ) => Promise<SealedPage | undefined>;
  /** 「消したもの」は `deleted` が true。完全に消したもの、ないもの、ほかの人のものは null */
  readonly find: (
    session: AgentSession,
    id: string,
    now: number,
  ) => Promise<(SealedProduct & { readonly deleted: boolean }) | null | undefined>;
  /** 渡した ID のものを、並びごとに読む。ないものは入らない。`latest` は `SealedPage` と同じ */
  readonly choose: (
    session: AgentSession,
    lists: readonly { readonly ids: readonly string[]; readonly recordBytes?: number }[],
    now: number,
  ) => Promise<
    { readonly lists: readonly (readonly ChosenProduct[])[]; readonly latest: number } | undefined
  >;
}

/** `record` は、完全に消していれば null、`recordBytes` を超えて読まなかったら `too-much` */
export interface ChosenProduct extends Omit<SealedProduct, 'record'> {
  readonly deleted: boolean;
  readonly record: string | null;
}

/** 新しい製品の暗号文。ID は、どちらもサーバーが作る */
export interface NewProduct {
  readonly productId: string;
  readonly writeId: string;
  readonly record: string;
  /** 似たものがないと確かめたときの、`SealedPage` の `latest` */
  readonly compared: number;
  /** リマインダーの合図の決まり。記録と一緒に書く */
  readonly signal?: SignalSchedule | undefined;
}

/** 足せなかった理由 */
export type AddRefusal =
  /** 確かめた後に、トークンか保管庫が使えなくなった */
  | 'unauthenticated'
  /** 追加の許可がない */
  | 'read-only'
  /** 持ち主が「見るだけ」の人 */
  | 'view-only'
  /** 確かめた後に、保管庫が変わった */
  | 'vault-changed'
  | 'too-many-products'
  /** 1 つの保管庫の、リマインダーの数 */
  | 'too-many-reminders'
  | 'storage-full'
  /** アプリ全体で、1 日に製品を書ける回数 */
  | 'daily-limit'
  /** 1 人が、1 日に足すか直せる回数。消すときは、消せる回数 */
  | 'account-daily-limit'
  /** 新しく作った ID が、もう使われていた、など。起きないはずのもの */
  | 'not-found'
  | 'version-conflict'
  | 'vault-key-changed'
  | 'write-id-reused';

export interface ProductAdder {
  /** トークンの許可・回数・`compared` のどれも、書く文の条件で確かめる。断るときは、1 行も書かない */
  readonly add: (
    writer: AgentWriter,
    product: NewProduct,
    now: number,
  ) => Promise<'done' | AddRefusal>;
}

/**
 * 書く文が確かめる許可と、数える回数を決める
 * - `edit`: 項目を足すか、書き換える
 * - `empty`: 項目を空にするか、保証かリンクを消す。`edit` と一緒でもよい
 * - `delete`: 製品を「消したもの」に移す
 */
export type EditAction = 'edit' | 'empty' | 'delete';

/** いまある製品の、新しい暗号文 */
export interface ProductEdit {
  readonly action: EditAction;
  readonly productId: string;
  readonly writeId: string;
  /** 読んだ版。書いた後は 1 つ進む */
  readonly baseVersion: number;
  readonly record: string;
  /** 記録が使っているファイル。ここから漏れたものは、製品から外れる */
  readonly fileIds: readonly string[];
  /** リマインダーの合図の決まり。なければ、いまの合図を変えない */
  readonly signal?: SignalSchedule | undefined;
}

/** 直すか消すことが、できなかった理由 */
export type EditRefusal =
  | Exclude<AddRefusal, 'vault-changed'>
  /** 使っているファイルが、サーバーにない */
  | 'files-refused';

export interface ProductEditor {
  /** トークンの許可・回数・版のどれも、書く文の条件で確かめる。断るときは、1 行も書かない */
  readonly write: (
    writer: AgentWriter,
    edit: ProductEdit,
    now: number,
  ) => Promise<'done' | EditRefusal>;
}

/** 暗号文のままのリマインダー */
export interface SealedReminder extends SealedProduct {
  /** 合図の決まりの JSON。合図がなければ null */
  readonly signal: string | null;
  /** どの回まで済んだか */
  readonly doneThrough: number | null;
}

/** リマインダーの合図のある記録だけを読む。読む量と、読めないときの答えは `ProductReader` と同じ */
export interface AgentReminders {
  readonly page: (
    session: AgentSession,
    after: number,
    now: number,
  ) => Promise<
    (Omit<SealedPage, 'products'> & { readonly products: SealedReminder[] }) | undefined
  >;
  /** 合図がなくても、記録があれば返す */
  readonly find: (
    session: AgentSession,
    id: string,
    now: number,
  ) => Promise<(SealedReminder & { readonly deleted: boolean }) | null | undefined>;
  /**
   * その日時の回までを、済んだことにする。古い回では、いちばん新しい回が残るので断る。もう済んでいれば、1 行も書かずに 'done' を返す。
   * 許可と保管庫は、書く文の条件で確かめる
   */
  readonly complete: (
    session: AgentSession,
    signal: { readonly recordId: string; readonly through: number },
    now: number,
  ) => Promise<
    | 'done'
    | 'unauthenticated'
    | 'read-only'
    | 'view-only'
    | 'not-found'
    /** その日時の回がないか、もっと新しい回の時刻が来ている */
    | 'no-round'
    | 'daily-limit'
  >;
}

export interface ManualChecker {
  /** 先頭だけを読んで、説明書の PDF として取ってこられそうかを確かめる。よければ null */
  check(url: string): Promise<ManualProblem | null>;
}

/** エージェントからの要求に答えるときに使うもの */
/** 1 日 1 回取っている、ドル円 (docs/assets.md の「ドル建て」) */
export interface UsdRateReader {
  /** それぞれの日か、それより前で、いちばん新しいもの。1 つの日につき 1 行だけ読む */
  readonly on: (dates: readonly CalendarDate[]) => Promise<readonly (UsdRate | undefined)[]>;
}

export interface McpDependencies {
  readonly sessions: AgentSessionStore;
  readonly uses: AgentUseLog;
  readonly products: ProductReader;
  readonly adder: ProductAdder;
  readonly editor: ProductEditor;
  readonly manuals: ManualChecker;
  readonly rates: UsdRateReader;
  /** リマインダーを止めていれば null。道具も見せない */
  readonly reminders: AgentReminders | null;
  readonly now: () => number;
  /** 例外があったことだけを知らせる。まとめて書くときに、1 件の失敗でほかを止めないために使う */
  readonly reportError?: () => void;
}

type ForSession<Method, Session> = Method extends (
  session: never,
  ...rest: infer Rest
) => infer Result
  ? (session: Session, ...rest: Rest) => Result
  : never;
type Guarded<Port, Session> = {
  readonly [Name in keyof Port]: ForSession<Port[Name], Session>;
};

/**
 * 道具に渡すもの。`McpDependencies` と同じだが、製品とリマインダーは、回数を数えた session でしか読めず、
 * 書けることも確かめた session でしか書けない。道具は、`McpDependencies` ではなくこれを受け取る
 */
export interface ToolDependencies extends Omit<
  McpDependencies,
  'products' | 'adder' | 'editor' | 'reminders'
> {
  readonly products: Guarded<ProductReader, CountedSession>;
  readonly adder: Guarded<ProductAdder, WritingSession & Pick<AgentWriter, 'notice'>>;
  readonly editor: Guarded<ProductEditor, WritingSession & Pick<AgentWriter, 'notice'>>;
  readonly reminders:
    | (Guarded<Omit<AgentReminders, 'complete'>, CountedSession> &
        Guarded<Pick<AgentReminders, 'complete'>, WritingSession>)
    | null;
}

export interface AgentDependencies {
  readonly tokens: AgentTokenStore;
  readonly rest: AgentRestStore;
  readonly uses: AgentUseStore;
  readonly vault: AgentVaultStore;
  /** 新しく作れるか。切っている間も、一覧と止めることはできる */
  readonly creatable: boolean;
  readonly now: () => number;
}
