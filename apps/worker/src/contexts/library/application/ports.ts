import type { ImageProblem, ManualProblem } from '@torisetsu/domain/library';
import type { SignalSchedule } from '@torisetsu/domain/reminder';
import type { Session } from '../../identity/index.ts';

export type OpenSession = Extract<Session, { state: 'open' }>;

/** どの製品か。ID はどちらも端末が作ったもの */
export interface ProductKey {
  readonly vaultId: string;
  readonly productId: string;
}

export interface StoredProduct {
  readonly id: string;
  readonly version: number;
  readonly keyVersion: number;
  readonly change: number;
  readonly changedAt: number;
  readonly deletedAt: number | null;
  /** 完全に消したら null */
  readonly record: string | null;
  /** 入れた人。共有の保管庫のときだけ */
  readonly createdBy?: string;
  /** 別の保管庫へ移したもので、読む人が移した先を開けるなら、移した先 */
  readonly movedTo?: ProductKey;
}

export interface ProductPage {
  readonly products: StoredProduct[];
  readonly more: boolean;
}

/** 「消したもの」ではない製品。記録は必ずある */
export interface LiveProduct extends Pick<
  StoredProduct,
  'id' | 'version' | 'keyVersion' | 'change'
> {
  readonly record: string;
}

/** 選んで読んだもの。`record` は、完全に消していれば null、大きさの上限で読まなかったら `too-much` */
export interface ChosenProduct extends Omit<LiveProduct, 'record'> {
  readonly deleted: boolean;
  readonly record: string | null;
}

export interface ProductWrite extends ProductKey {
  readonly writeId: string;
  readonly baseVersion: number;
  readonly keyVersion: number;
  readonly record: string;
  readonly deleted: boolean;
  /** 使っているファイル。重なりはない */
  readonly fileIds: readonly string[];
  /** リマインダーの、合図の決まり。なければ、いまの合図を変えない */
  readonly signal?: SignalSchedule | undefined;
}

/** 合図の付いた記録だけで断る理由 */
export type SignalRefusal = 'too-many-reminders';

/** 記録が指すファイルのうち、書けなかった理由になったもの */
export interface FileRefusal {
  readonly refusal: 'files-missing' | 'files-incomplete';
  readonly fileIds: string[];
}

/** 書けなかった理由 */
export type Refusal =
  | 'unauthenticated'
  /** 付け戻しで切り離されたアカウントは、読むだけ */
  | 'read-only'
  /** 保管庫か製品がないか、ほかの人のもの */
  | 'not-found'
  /** 共有の保管庫で「見るだけ」の人 */
  | 'view-only'
  | 'version-conflict'
  | 'vault-key-changed'
  /** 送信の ID を、ほかの書き込みに使っている */
  | 'write-id-reused'
  | 'too-many-products'
  | 'storage-full'
  | 'daily-limit';

/** 書けるが、すぐに完全に消すことはできない理由 */
export type EraseRefusal =
  /** ほかの人が入れたもの */
  | 'not-creator'
  /** 記録に、ほかの人が入れたファイルが付いている */
  | 'others-files';

/** 別の保管庫へ移すこと */
export interface ProductMove {
  readonly from: ProductKey;
  /** 読んだときの版 */
  readonly version: number;
  /** 移した先に、版 1 として置くもの */
  readonly to: ProductKey & { readonly keyVersion: number; readonly record: string };
  /** 元の保管庫の人への知らせ。共有の保管庫から移すときだけ */
  readonly event: {
    readonly id: string;
    readonly keyVersion: number;
    readonly content: string;
  } | null;
}

export type MoveRefusal =
  | EraseRefusal
  /** 移す先がないか、書けない */
  | 'destination-unavailable'
  /** 知らせがないか、要らないのに付いているか、移す先が元と同じ */
  | 'invalid-move'
  | 'file-storage-full';

/** エージェントが新しく足す製品。ID と送信の ID は、サーバーが要求ごとに作る */
export interface AgentWrite {
  readonly productId: string;
  readonly writeId: string;
  readonly record: string;
  /** 似たものがないと確かめたときの、保管庫の変更の番号 */
  readonly compared: number;
  /** リマインダーなら、合図の決まり */
  readonly signal?: SignalSchedule | undefined;
}

/** エージェントが直すか消す製品。`fileIds` から漏れたファイルは、製品から外れる */
export interface AgentEdit extends Pick<
  ProductWrite,
  'productId' | 'writeId' | 'baseVersion' | 'record' | 'fileIds' | 'signal'
> {
  /** `delete` は「消したもの」に移す。ほかは、確かめる許可だけが違う */
  readonly action: 'edit' | 'empty' | 'delete';
}

export type AddRefusal =
  | Refusal
  /** 確かめた後に、保管庫が変わった */
  | 'vault-changed'
  /** 1 人が 1 日に書ける回数に達した */
  | 'account-daily-limit';

export type FileRefusalReason =
  | 'unauthenticated'
  | 'read-only'
  /** ファイルか保管庫がないか、ほかの人のもの */
  | 'not-found'
  | 'view-only'
  /** 同じ ID が、ほかのファイルに使われている */
  | 'file-id-taken'
  | 'file-storage-full'
  /** 運営者が、新しいファイルを止めている */
  | 'uploads-paused'
  /** 登録した大きさと合わない */
  | 'wrong-length'
  /** 置けたか分からない。送り直せば上書きになる */
  | 'upload-failed'
  /** 製品に付いている */
  | 'file-in-use'
  /** 製品から外れた、ほかの人のファイル */
  | 'not-creator'
  | 'daily-limit';

export interface ProductStore {
  /**
   * `after` より後の変更。保管庫を開けなければ undefined
   * @param withMoves 自分だけの保管庫でも、移した先を返す。共有の保管庫では、いつも返す。どちらも、移した先を開けるときだけ
   */
  list(
    session: OpenSession,
    vaultId: string,
    after: number,
    withMoves: boolean,
    now: number,
  ): Promise<ProductPage | undefined>;
  /** 同じ送信がもう書けていれば、書かずに 'done' を返す */
  put(
    session: OpenSession,
    write: ProductWrite,
    now: number,
  ): Promise<'done' | Refusal | SignalRefusal | FileRefusal>;
  /**
   * 版が同じで、消した状態のときだけ、完全に消す。共有の保管庫では、オーナーか、入れた本人だけ。
   * もう消えていれば 'done' を返す
   */
  purge(
    session: OpenSession,
    product: ProductKey,
    version: number,
    now: number,
  ): Promise<'done' | Refusal | EraseRefusal>;
  usage(accountId: string): Promise<Usage>;
}

export interface ProductMover {
  /**
   * 記録と、付いているファイルを、別の保管庫へ移す。両方に出ることも、どちらからも消えることもない。
   * 同じ移した先へもう移してあれば、何も書かずに 'already-moved' を返す。置いてあるのは、前に送ったもの
   */
  move(
    session: OpenSession,
    move: ProductMove,
    now: number,
  ): Promise<'done' | 'already-moved' | Refusal | MoveRefusal>;
}

/** 本人の使用量 */
export interface Usage {
  readonly recordBytes: number;
  readonly fileBytes: number;
  readonly files: number;
}

export interface ChunkKey {
  readonly fileId: string;
  /** 0 から */
  readonly number: number;
}

export interface FileStatus {
  readonly chunks: number;
  readonly arrived: number[];
}

/** R2 を呼ぶものは、先に回数の枠を取る。取れなければ、断るか例外にして呼ばない */
export interface FileStore {
  /** 容量の枠を取る。同じ登録がもう済んでいれば、何も足さずに 'done' を返す */
  register(
    session: OpenSession,
    file: { readonly vaultId: string; readonly fileId: string; readonly bytes: number },
    now: number,
  ): Promise<'done' | FileRefusalReason>;
  /** 本人が登録したファイルの、届いた断片 */
  status(session: OpenSession, fileId: string, now: number): Promise<FileStatus | undefined>;
  /** @param bytes 送る側が言う大きさ。登録から決まる大きさと違えば、本文を読まずに断る */
  putChunk(
    session: OpenSession,
    chunk: ChunkKey,
    bytes: number,
    body: ReadableStream,
    now: number,
  ): Promise<'done' | FileRefusalReason>;
  readChunk(
    session: OpenSession,
    chunk: ChunkKey,
    now: number,
  ): Promise<{ readonly body: ReadableStream; readonly bytes: number } | FileRefusalReason>;
  /** 送るのをやめるか、外した書類を消す。R2 からは、1 日 1 回の片付けが消す */
  remove(session: OpenSession, fileId: string, now: number): Promise<'done' | FileRefusalReason>;
}

/** 取得元のせいで、取ってこられなかった */
export interface SourceRefusal<Problem extends string> {
  readonly reason: Problem;
  /** 混んでいるなど、間を空ければ取れるかもしれない */
  readonly retryable: boolean;
}
export type ManualRefusal = SourceRefusal<ManualProblem>;
export type SiteRefusal = SourceRefusal<ImageProblem>;

/** 取得元から、そのまま流すもの */
export interface OpenedBytes {
  /** `bytes` と違う長さなら、途中で切れる */
  readonly body: ReadableStream;
  readonly bytes: number;
}

/** 外の URL から、説明書の PDF を取ってくる。行き先・転送・大きさ・形を確かめる */
export interface ManualSource {
  /** 取りに行ってよい URL か。外は見に行かない */
  accepts(url: string): boolean;
  /** 先頭だけを読んで、取ってこられそうかを確かめる。よければ null */
  check(url: string): Promise<ManualRefusal | null>;
  open(url: string): Promise<OpenedBytes | ManualRefusal>;
}

/** 製品の公式サイトから、画像を取ってくる。行き先の確かめ方は、説明書と同じ */
export interface SiteSource {
  accepts(url: string): boolean;
  /** ページの代表の画像の URL。どれも、取りに行ってよいと確かめてある。1 つもなければ `no_image` */
  images(url: string): Promise<readonly string[] | SiteRefusal>;
  open(url: string): Promise<OpenedBytes | SiteRefusal>;
}

/** 外へ取りに行く回数。説明書と、公式サイトのページと画像で分け合う */
export interface OutsideFetches {
  /** 取りに行く 1 回を数える。まだ書けるセッションかも、同じ文で確かめる。断るときは、1 行も書かない */
  count(
    session: OpenSession,
    now: number,
  ): Promise<'counted' | 'unauthenticated' | 'read-only' | 'daily-limit'>;
}

export interface LibraryDependencies {
  readonly products: ProductStore;
  readonly mover: ProductMover;
  readonly files: FileStore;
  /** エージェントをつなぐ機能が切なら null */
  readonly manuals: ManualSource | null;
  readonly site: SiteSource;
  readonly fetches: OutsideFetches;
  /** リマインダーを使えるか。使えない間も、消した記録の合図は消す */
  readonly acceptsSignals: boolean;
  /** いまの世代 (docs/stage-3.md の「受け取る」) */
  readonly generation: number;
  readonly now: () => number;
}
