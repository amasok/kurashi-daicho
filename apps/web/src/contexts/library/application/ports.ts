import type { SignalSchedule } from '@torisetsu/domain/reminder';
import type { Bytes } from '@torisetsu/crypto';
import type { ImageProblem, ManualProblem, Schedule } from '@torisetsu/domain/library';
import type { OpenedVault } from '../../vault/index.ts';
import type { PdfPort } from './pdf.ts';
import type { PhotoPort } from './photo.ts';

export type LibraryErrorCode =
  /** 届かなかったか、応答が返らなかった。サーバーで済んでいるかは分からない */
  | 'unreachable'
  | 'too-many-requests'
  /** アプリ全体で、1 日に書ける数に達した。UTC の次の日まで断られる */
  | 'daily-limit'
  /** 製品の機能が切になっている */
  | 'closed'
  /** セッションがない・切れた。端末のデータは消さない */
  | 'unauthenticated'
  /** 見ることだけができるアカウント */
  | 'read-only'
  /** この保管庫では、見ることだけができる */
  | 'view-only'
  /** 元にした版が、いまの版ではない */
  | 'version-conflict'
  /** サーバーが前の時点に戻された。はじめから受け取り直す */
  | 'generation-changed'
  /** 暗号化に使った鍵が、保管庫のいまの鍵ではない。新しい鍵で暗号化し直せば送れる */
  | 'vault-key-changed'
  | 'too-many-products'
  | 'storage-full'
  /** ファイルの量か数が、上限に達した */
  | 'file-storage-full'
  /** アプリ全体で、1 日にファイルを読み書きできる回数に達した。UTC の次の日まで断られる */
  | 'file-daily-limit'
  /** 運営者が、新しいファイルを止めている */
  | 'uploads-paused'
  /** ファイルがサーバーにない */
  | 'file-missing'
  /** ファイルの ID が、もう使われている */
  | 'file-id-taken'
  /** 製品に付いているファイルは、直接は消せない */
  | 'file-in-use'
  /** 移す先の保管庫がないか、書けない */
  | 'destination-unavailable'
  /** すぐに完全に消すことと移すことは、入れた本人とオーナーだけができる */
  | 'not-creator'
  /** ほかの人のファイルが付いているので、すぐに完全に消すことと移すことは、オーナーだけができる */
  | 'others-files'
  /** 記録が指すファイルが、サーバーにもうない (`fileIds`) */
  | 'files-missing'
  /** 記録が指すファイルに、まだ届いていない断片がある (`fileIds`) */
  | 'files-incomplete'
  /** 1 つの保管庫の、リマインダーの数の上限 */
  | 'too-many-reminders'
  /** リマインダーの機能が切。合図を外せば書ける */
  | 'signal-unavailable'
  /** 送った形を、サーバーが受け付けない。同じものを送り直しても変わらない */
  | 'rejected'
  | 'trouble';

/** 種類だけを持つ。送った値や、応答の中身は入れない */
export class LibraryError extends Error {
  readonly code: LibraryErrorCode;
  /** 書けなかった理由になったファイル */
  readonly fileIds: readonly string[];

  constructor(code: LibraryErrorCode, fileIds: readonly string[] = []) {
    super(code);
    this.name = 'LibraryError';
    this.code = code;
    this.fileIds = fileIds;
  }
}

/** 説明書の取得元のせいで、取ってこられなかった */
export class ManualRefused extends LibraryError {
  readonly reason: ManualProblem;
  /** 間を空ければ、取れるかもしれない */
  readonly retryable: boolean;

  constructor(reason: ManualProblem, retryable: boolean) {
    super('trouble');
    this.name = 'ManualRefused';
    this.reason = reason;
    this.retryable = retryable;
  }
}

/** 公式サイトのせいで、画像を取ってこられなかった */
export class ImageRefused extends LibraryError {
  readonly reason: ImageProblem;
  readonly retryable: boolean;

  constructor(reason: ImageProblem, retryable: boolean) {
    super('trouble');
    this.name = 'ImageRefused';
    this.reason = reason;
    this.retryable = retryable;
  }
}

/** サーバーにある、製品の 1 つの版。中身は暗号文のまま */
export type ProductState = {
  readonly id: string;
  readonly version: number;
  /** 保管庫の中の変更の番号 */
  readonly change: number;
  readonly changedAt: number;
} & (
  | {
      readonly record: Bytes;
      readonly keyVersion: number;
      /** 消した日時 (サーバーの時計) */
      readonly deletedAt: number | null;
      /** 入れた人のアカウントの ID。自分だけの保管庫と、書いた後にまだ受け取っていないものには、ない */
      readonly createdBy?: string | undefined;
    }
  /** 完全に消した印。別の保管庫へ移したものなら、移した先もある */
  | { readonly record: null; readonly movedTo?: MovedTo | undefined }
);

/** 移した先。サーバーが付けるものなので、いま鍵を持っている保管庫のときだけ従う */
export interface MovedTo {
  readonly vaultId: string;
  readonly productId: string;
}

export interface ProductPage {
  readonly generation: number;
  /** 変更の番号の順 */
  readonly products: readonly ProductState[];
  readonly more: boolean;
  /** 応答を返したときの、サーバーの時計での日時。分からなければ null */
  readonly answeredAt: number | null;
}

export interface ProductWrite {
  readonly productId: string;
  readonly generation: number;
  /** 送信の ID。応答が届かず送り直すときは、同じ中身に同じ ID を付ける */
  readonly writeId: string;
  /** 新しく足すときは 0 */
  readonly baseVersion: number;
  readonly keyVersion: number;
  readonly record: Bytes;
  /** 記録が使っているファイルの ID。ここから外れたファイルは、サーバーが 30 日後に消す */
  readonly fileIds: readonly string[];
  readonly deleted: boolean;
  /** リマインダーの合図の決まり。なければ、サーバーにあるものは変わらない */
  readonly signal?: SignalSchedule;
}

/** 別の保管庫へ移すこと */
export interface ProductMove {
  readonly productId: string;
  readonly generation: number;
  /** 読んだときの版 */
  readonly version: number;
  /** 移す先の鍵で、版 1 として暗号化した記録 */
  readonly to: MovedTo & { readonly keyVersion: number; readonly record: Bytes };
  /** 元の保管庫の人への知らせ。自分だけの保管庫から移すときは null */
  readonly event: MovedOutEvent | null;
}

/** 共有の保管庫の鍵で暗号化した知らせ */
export interface MovedOutEvent {
  readonly id: string;
  readonly keyVersion: number;
  readonly content: Bytes;
}

/** 失敗はすべて LibraryError */
export interface LibraryApi {
  /** `after` より後の変更 */
  list(vaultId: string, after: number): Promise<ProductPage>;
  put(vaultId: string, write: ProductWrite): Promise<void>;
  purge(
    vaultId: string,
    product: { readonly id: string; readonly generation: number; readonly version: number },
  ): Promise<void>;
  /**
   * 記録とファイルを、別の保管庫へ移す。同じ移した先なら、何度送ってもよい
   * @returns もう移してあれば 'already-moved'。移した先にあるのは、前に送った暗号文
   */
  move(vaultId: string, move: ProductMove): Promise<'moved' | 'already-moved'>;
  /** 容量の枠を取る。同じものを何度送ってもよい */
  registerFile(vaultId: string, file: UnsentFile): Promise<void>;
  /** @returns 届いた断片の番号 */
  arrivedChunks(fileId: string): Promise<readonly number[]>;
  putChunk(fileId: string, index: number, chunk: Bytes): Promise<void>;
  /** @param bytes 暗号文の大きさ。違えば失敗にする */
  chunk(fileId: string, index: number, bytes: number): Promise<Bytes>;
  /** 送るのをやめるか、外した書類をすぐに完全に消す */
  removeFile(fileId: string): Promise<void>;
  usage(): Promise<Usage>;
  /**
   * 説明書の PDF を、サーバーに取ってきてもらう
   * @returns 途中で切れたら null
   * @throws {ManualRefused} 取得元のせいで、取ってこられなかった
   */
  manual(url: string, signal: AbortSignal): Promise<Bytes | null>;
  /**
   * 公式サイトのページから、代表の画像の URL を、サーバーに探してもらう
   * @throws {ImageRefused} 公式サイトのせいで、見つからなかった
   */
  siteImages(url: string): Promise<readonly string[]>;
  /**
   * 画像を、サーバーに取ってきてもらう。中身は、使う前に端末でも確かめる
   * @returns 途中で切れたら null
   * @throws {ImageRefused}
   */
  siteImage(url: string, signal: AbortSignal): Promise<Bytes | null>;
}

/** 本人が使っている量と上限 */
export interface Usage {
  /** 書類。送っている途中のものと、消し終わっていないものも入る */
  readonly files: {
    readonly usedBytes: number;
    readonly limitBytes: number;
    readonly count: number;
    readonly limitCount: number;
  };
}

/** まだサーバーに届いたことを確かめていない、暗号化したファイル */
export interface UnsentFile {
  readonly id: string;
  /** 暗号文の大きさの合計 */
  readonly bytes: number;
}

/** 受け取った版と、それを返したサーバーの世代。版の番号は、同じ世代の中でだけ比べられる */
export interface Copy {
  readonly generation: number;
  /** 自分が書いた。サーバーからは、まだ受け取っていない */
  readonly written?: true;
  readonly state: ProductState;
}

/** 端末で暗号化した記録。`version` は、暗号化に使った版 */
export interface SealedRecord {
  readonly version: number;
  readonly keyVersion: number;
  readonly record: Bytes;
}

/** 端末に置く、保管庫の名前や人 (`VaultProfile`) の暗号文 */
export interface SealedProfile {
  readonly keyVersion: number;
  readonly content: Bytes;
}

/** 送信待ち。製品ごとに 1 つ */
export interface Pending {
  /** 書き換えるたびに替わる印 */
  readonly revision: string;
  /** 直し始めたときに、サーバーから受け取っていたもの。新しい製品なら null */
  readonly base: (SealedRecord & { readonly generation: number }) | null;
  /** 自分の記録。応答が届かなければ、同じ中身を同じ送信の ID で送り直す */
  readonly mine: SealedRecord & { readonly writeId: string };
  /** 送り始めた。結果が分かるまで `mine` は変えず、その後の変更は `next` に置く */
  readonly started: { readonly at: number; readonly generation: number } | null;
  readonly next: SealedRecord | null;
  /** サーバーが前の時点に戻されたか、結果が分からないまま長くたった。違う所をすべて人に選んでもらう */
  readonly review: boolean;
  /** 送り直しても変わらない理由で断られた。人が見るまで脇に置く */
  readonly refused: RefusedCode | null;
  /** 記録より先に送るファイル。暗号文は、断片にして端末に置いてある */
  readonly files: readonly UnsentFile[];
  /**
   * 中身を変えずに暗号化し直した。`now` は、し直した暗号文の印で、いまの暗号文と違えば、その後で直してある。
   * `first` は、し直す前の中身の印 (`contentMark`)
   */
  readonly sameAs?: { readonly now: string; readonly first: string };
}

export type RefusedCode =
  | 'too-many-products'
  | 'too-many-reminders'
  | 'storage-full'
  | 'rejected'
  | 'too-large'
  | 'too-many-files'
  | 'file-storage-full'
  /** 「見るだけ」に下げられた */
  | 'view-only'
  /** 送るはずのファイルが、端末に残っていない */
  | 'file-lost'
  /** まとめた結果が、読めない形になる。送ると、どの端末でも記録ごと開けなくなる */
  | 'unreadable';

/** 端末に置く、1 つの製品 */
export interface HeldProduct {
  readonly id: string;
  /** 開いて確かめた、いちばん新しい版 */
  readonly copy: Copy | null;
  /** その後に受け取ったが、使えなかった版 */
  readonly unread: Copy | null;
  readonly pending: Pending | null;
}

/** どこまで受け取ったか */
export interface Position {
  readonly generation: number;
  readonly after: number;
  /** 1 度は最後まで受け取った。まだなら、製品がないとは言えない */
  readonly complete: boolean;
}

export interface StoredVault {
  readonly position: Position | null;
  readonly products: readonly HeldProduct[];
}

export interface StoredChange {
  /** null は、はじめから受け取り直す */
  readonly position: Position | null;
  /** 読んだものから変わっていない部分は、書かない */
  readonly put: readonly HeldProduct[];
  /** 控えをなくすもの。送信待ちは、`put` で null にしたときだけ消す */
  readonly remove: readonly string[];
  readonly files: FileChange;
}

/** 製品を書き換えると一緒に変わる、端末に置いたファイル */
export interface FileChange {
  /** 送り終わった。これからは、開いたファイルと同じに、古くなれば消してよい */
  readonly sent: readonly string[];
  /** もうどの記録からも指されていない */
  readonly dropped: readonly string[];
}

/**
 * 一覧の並び
 * - `deadline`: 期限が近い順
 * - `purchase`: 買った順
 */
export type ListOrder = 'deadline' | 'purchase';

/** 画面で選んだもの。人ごとに、端末にだけ残す */
export interface Preferences {
  readonly order: ListOrder;
  /** 期限と一覧で絞っている保管庫の ID。すべてなら null */
  readonly shownVault: string | null;
  /** 最後に登録した保管庫の ID。まだなければ null */
  readonly lastVault: string | null;
  /** 資産の「だれの分」で選んだ人。空なら「みんな」 */
  readonly holders: readonly Holder[];
  /** 資産をしぼる条件。空なら、しぼらない */
  readonly assetFilter: AssetFilter;
  /** 利回りに、株主優待を入れる */
  readonly countsBenefits: boolean;
  /** 配当の、月ごとの棒に、株主優待を積む。利回りには関係しない */
  readonly stacksBenefits: boolean;
}

/** 持ち分の持ち主の名前。持ち主を入れていないものは null */
export type Holder = string | null;

/** 資産をしぼれる欄 */
export type AssetFilterField = 'wrapper' | 'currency' | 'type' | 'account' | 'region' | 'sector';
/** 欄ごとに選んだ名前。口座などの名前が入る。選んでいない欄は入れない */
export type AssetFilter = Readonly<Partial<Record<AssetFilterField, readonly string[]>>>;

/** 端末に残す形。人と口座などの名前は、保管庫の鍵で暗号化する */
export interface KeptPreferences extends Omit<Preferences, 'holders' | 'assetFilter'> {
  readonly holders: SealedChoice;
  readonly assetFilter: SealedChoice;
}
export interface SealedChoice {
  /** どの保管庫の鍵で暗号化したか */
  readonly vaultId: string;
  readonly keyVersion: number;
  readonly content: Bytes;
}

/** 端末に残っている送信待ち */
export interface Unsent {
  readonly accountId: string;
  readonly vaultId: string;
  readonly id: string;
  readonly pending: Pending;
}

/**
 * 端末に置く控えと送信待ち。どの操作も、全部できるか、何も変えないか。
 * 書けるのは、`admit` したアカウントの分だけ。その後で消されていれば、何もしない
 */
export interface LibraryStore {
  /** この人たちのほかの控えを、すべて消す。送信待ちは残す */
  retain(accountIds: readonly string[]): Promise<void>;
  admit(accountId: string, vaultIds: readonly string[]): Promise<void>;
  /** @returns `admit` していないか、消されていれば null */
  load(
    accountId: string,
    vaultId: string,
    ids: readonly string[] | 'all',
  ): Promise<StoredVault | null>;
  /**
   * 読んでから書くまでの間に、ほかのタブの書き込みを挟まない
   * @param ids 読む製品
   * @param change いまあるものから、書くものを決める。null なら何も書かない
   * @returns 書いたら true
   */
  update(
    accountId: string,
    vaultId: string,
    ids: readonly string[] | 'all',
    change: (stored: StoredVault) => StoredChange | null,
  ): Promise<boolean>;
  /** 画面で選んだもの。サーバーには送らない。控えと一緒に消える。まだ選んでいないものは、ない */
  preferences(accountId: string): Promise<Partial<KeptPreferences>>;
  /** 渡したものだけを替える。控えを置いていない人の分は、書かない */
  keepPreferences(accountId: string, chosen: Partial<KeptPreferences>): Promise<void>;
  /** 共有の保管庫の名前や人を置く。控えと一緒に消える。控えを置いていなければ、書かない */
  keepProfile(place: VaultPlace, profile: SealedProfile): Promise<void>;
  /** @returns 置いていなければ null */
  profile(place: VaultPlace): Promise<SealedProfile | null>;
  /** すべてのアカウントの送信待ち */
  unsent(): Promise<readonly Unsent[]>;
  /**
   * 本人が捨てると決めた送信待ちを、そのファイルと一緒に消す。見せた後に中身が変わったものは残す
   * @param revisions 見せた中身の印 (`contentMark`)
   */
  discard(accountId: string, revisions: readonly string[]): Promise<void>;
  /**
   * もう入っていない保管庫のものを、すべて消す
   * @returns 送信待ちが残っていれば、何も消さずに false
   */
  forgetVault(place: VaultPlace): Promise<boolean>;
  /**
   * 前の鍵の記録を書き直す、その日の分を 1 つ使う
   * @param day 日を表す番号
   * @returns もう `limit` まで使っていたか、控えが消えていれば false
   */
  takeRenewal(place: VaultPlace, day: number, limit: number): Promise<boolean>;
  /**
   * 暗号化した断片を 1 つ置く
   * @param openedAt サーバーにあるものの控えなら、開いた日時。null は、これから送るもので、勝手に消さない
   * @returns 置き場所がなければ false
   */
  keepChunk(
    place: VaultPlace,
    file: { readonly id: string; readonly openedAt: number | null; readonly now: number },
    index: number,
    chunk: Bytes,
  ): Promise<boolean>;
  /** @returns 置いていなければ null */
  chunk(place: VaultPlace, fileId: string, index: number): Promise<Bytes | null>;
  /** 控えを開いた。古く開いた順に消すときの、日時を新しくする */
  touchFile(place: VaultPlace, fileId: string, openedAt: number): Promise<void>;
  dropFiles(place: VaultPlace, fileIds: readonly string[]): Promise<void>;
  /** この端末にあるファイルと、「端末に置く」を選んだ製品 */
  onDevice(place: VaultPlace): Promise<OnDevice>;
  /**
   * 「端末に置く」を選ぶ。`fileIds` は、勝手に消さない
   * @param fileIds その製品が使っているファイル。null なら、選ぶのをやめる
   * @returns 置き場所がなければ false
   */
  place(place: VaultPlace, productId: string, fileIds: readonly string[] | null): Promise<boolean>;
  /** 「端末に置く」を選んだままなら、`fileIds` に替える。選ぶのをやめていれば、何もせず false */
  renewPlaced(place: VaultPlace, productId: string, fileIds: readonly string[]): Promise<boolean>;
  /**
   * 移した記録の、「端末に置く」の印と、端末にあるファイルを、移した先へ付け替える
   * @param fileIds 印のほかに、付け替えるファイル
   * @returns 移した先の置き場所がなければ、何もせず false
   */
  rehome(
    from: VaultPlace & { readonly productId: string },
    to: VaultPlace & { readonly productId: string },
    fileIds: readonly string[],
  ): Promise<boolean>;
  /**
   * 送信待ちを、移した先のものに置き換える。元の送信待ちは、そのファイルと一緒に消える
   * @param revision 読んだときの、元の送信待ちの印
   * @returns 元が書き換わっているか、移した先にもう送信待ちがあれば、何もせず false
   */
  transfer(
    from: VaultPlace & { readonly productId: string; readonly revision: string },
    to: VaultPlace & { readonly productId: string },
    pending: Pending,
  ): Promise<boolean>;
  /**
   * 開いた書類の控えを、合計が `limit` バイトに収まるまで、古く開いた順に消す。
   * これから送るものと、「端末に置く」を選んだ製品のものは、数えず、消さない
   */
  trimFiles(limit: number): Promise<void>;
  /** `before` より前に作りかけて、送信待ちに入らなかったファイルを消す */
  sweepFiles(accountId: string, before: number): Promise<void>;
  /**
   * 空きを確かめる。足りなければ、選んでいない書類の控えを古い順に消す
   * @returns 足りると分かったか、確かめられなければ true
   */
  makeRoom(bytes: number): Promise<boolean>;
}

export interface OnDevice {
  /** 「端末に置く」を選んだ製品の ID ごとの、消さないファイルの ID */
  readonly placed: ReadonlyMap<string, readonly string[]>;
  /** ファイルの ID ごとの、置いてある断片の大きさの合計 (暗号文) */
  readonly files: ReadonlyMap<string, number>;
}

/** 端末の中の、1 つの保管庫の置き場所 */
export interface VaultPlace {
  readonly accountId: string;
  readonly vaultId: string;
}

/** サーバーにあるものと同じだと分かっている、1 つのリマインダー */
export interface SentReminder {
  readonly vaultId: string;
  readonly id: string;
  readonly version: number;
  readonly schedule: Schedule | undefined;
}

/** リマインダーの合図。記録と同じ要求で送る (docs/stage-8.md) */
export interface SignalPort {
  /** サーバーが合図を受け取れるか。聞けなければ LibraryError で、後で送り直す */
  readonly accepts: () => Promise<boolean>;
  /** 記録と一緒に、合図も書けた。消したら `schedule` は null */
  readonly written: (vaultId: string, recordId: string, schedule: SignalSchedule | null) => void;
  /** 機能が切だと断られた */
  readonly unavailable: () => void;
}

export interface LibraryPorts {
  readonly api: LibraryApi;
  readonly signals: SignalPort;
  readonly store: LibraryStore;
  readonly photos: PhotoPort;
  readonly pdf: PdfPort;
  /**
   * この端末に鍵を置いているアカウント。渡した先が終わるまで、変わらない。
   * null は、だれが戻ってくるかが分からないので、控えを消してはいけない
   */
  readonly withRemembered: <T>(
    work: (accountIds: readonly string[] | null) => Promise<T>,
  ) => Promise<T>;
  /** 送るのは、同じ端末の中で 1 つのタブだけにする */
  readonly sendAlone: (work: () => Promise<void>) => Promise<void>;
  /** 選んだ製品の書類を取りに行くのも、1 つのタブだけにする */
  readonly placeAlone: (work: () => Promise<void>) => Promise<void>;
  /** 説明書と公式サイトの写真を取ってくるのも、1 つのタブだけにする */
  readonly manualAlone: (work: () => Promise<void>) => Promise<void>;
  /** 端末に置いたものを変えたことを、ほかのタブに知らせる */
  readonly tabs: {
    announce(): void;
    listen(listener: () => void): void;
  };
  /** @returns 取り消す関数 */
  readonly later: (delay: number, work: () => void) => () => void;
  /**
   * 記録を外へ移した知らせを作る。household が暗号化する
   * @param name 移した人の名前。分からなければ null
   * @param title 記録の名前
   */
  readonly movedOutEvent: (
    vault: OpenedVault,
    name: string | null,
    title: string,
  ) => Promise<MovedOutEvent>;
  /** 端末のデータを消されにくくするよう、ブラウザに求める */
  readonly keepStorage: () => void;
  /** もう入っていない保管庫の、残った変更をどうするかが、すべて決まった。鍵を消してよい */
  readonly vaultsEnded: (accountId: string, vaultIds: readonly string[]) => void;
  /** 共有の保管庫で、鍵か、できることか、入っているかどうかが変わったかもしれない */
  readonly accessChanged: () => void;
  /** ログインが切れていた */
  readonly sessionLost: () => void;
  readonly now: () => number;
}
