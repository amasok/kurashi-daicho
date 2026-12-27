// テストだけが使う。段 6-1 の前の product.ts の写し。1 つ前の画面が、いまの記録を読めるかを確かめる。書き換えない
import { type CalendarDate, parseCalendarDate } from './calendar-date.ts';
import { MAX_AGENT_NAME_LENGTH } from '../agent/index.ts';
import { isLinkUrl } from './link-url.ts';

/** 記録の形の版。ファイルを指す場所や、種類の値を足すときは、必ず上げる */
export const PRODUCT_FORMAT = 1;

/** 1 つの製品に付けられるファイルの数。断るのはサーバー */
export const MAX_FILES = 40;
/**
 * 1 つの製品に貼れるリンクの数。足すときだけ断る。
 * 2 台で足したものをまとめて超えても、記録は読めなければならないので、読むときは断らない
 */
export const MAX_LINKS = 20;
/** 1 つのファイルの大きさの上限 (バイト)。断るのはサーバー */
export const MAX_FILE_BYTES = 30_000_000;

/** 消していない記録の、暗号文の上限 (バイト)。サーバーが断る 32 KiB より小さくし、消す印の分を空けておく */
export const MAX_LIVE_RECORD_BYTES = 31 * 1024;

/** 消した製品と書類を戻せる長さ (ミリ秒)。過ぎたら、サーバーが完全に消す */
export const DELETED_LIFETIME = 30 * 24 * 60 * 60_000;

/** 名前・メーカー・型番・呼び名の長さの上限 */
export const MAX_TEXT_LENGTH = 100;
/** メモの長さの上限 */
export const MAX_NOTE_LENGTH = 2000;
/** 一覧に出す小さな JPEG の大きさの上限 (バイト)。記録と一緒に、すべての端末が受け取る */
export const MAX_THUMBNAIL_BYTES = 4096;
/** 購入価格の上限 (円) */
export const MAX_PRICE = 999_999_999;
/** 保証の長さの上限 (月) */
export const MAX_WARRANTY_MONTHS = 1200;

export type WarrantyType = 'maker' | 'extended';
export const DOCUMENT_TYPES = ['manual', 'warranty', 'receipt', 'other'] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export type FileType = 'pdf' | 'jpeg';

/** 終わりは、長さ (月) か、終わりの日のどちらかで持つ */
export type Warranty = {
  readonly id: string;
  readonly type: WarrantyType;
  /** なければ、製品の購入日から数える */
  readonly startsOn?: CalendarDate;
} & (
  | { readonly months: number; readonly endsOn?: never }
  | { readonly endsOn: CalendarDate; readonly months?: never }
);

export interface ProductFile {
  readonly id: string;
  /** ファイルの鍵 (32 バイトの base64url) */
  readonly key: string;
  readonly type: FileType;
  /** 元の大きさ (バイト) */
  readonly size: number;
  readonly pages: number;
}

export interface ProductDocument {
  readonly id: string;
  readonly type: DocumentType;
  readonly name: string;
  readonly files: readonly ProductFile[];
  /** 端末の時計での、消した日時 (ミリ秒)。ずれていることがあるので、期限の判断には使わない */
  readonly deletedAt?: number;
  /** エージェントが渡した URL から、端末が取ってきたものなら、その URL */
  readonly sourceUrl?: string;
}

/** よそに置いてある書類への、リンク。先のものは、アプリに写さず、取りにも行かない */
export interface ProductLink {
  readonly id: string;
  readonly type: DocumentType;
  readonly name: string;
  /** `https:` だけ。`isLinkUrl` に合うもの */
  readonly url: string;
}

/** 製品の写真。元の大きさのものは書類に置き、一覧はこの小さな絵だけで描く */
export interface Picture {
  /** 元の大きさの写真が入った書類の ID */
  readonly documentId: string;
  /** 小さな JPEG (base64url)。ここでは長さだけを見る。描く前に、中身を確かめる */
  readonly thumbnail: string;
}

/** エージェントが最後に書いたこと */
export interface AgentMark {
  /** トークンに付けた名前 */
  readonly name: string;
  /** サーバーの時計での日時 (ミリ秒) */
  readonly at: number;
  readonly action: 'added' | 'edited';
  /**
   * エージェントが入れて、まだ人が確かめていない項目。`name`、`warranty:<ID>`、`link:<ID>` など。
   * 印を出すためのもので、書ける項目を決めるものではない。知らない名前も読む
   */
  readonly unchecked: readonly string[];
}

/** 説明書の状態。説明書が付いたら消す */
export interface ManualState {
  /**
   * 後の段階で足すかもしれないので、知らない値も読む
   * - `not-found`: エージェントが、説明書を付けずに登録した
   * - `found`: PDF の URL がある。次に開いた端末が取ってきて、書類にする
   * - `failed`: 取ってこられなかった
   */
  readonly status: string;
  /** PDF の URL */
  readonly url?: string;
  /** これから作る書類の ID。2 台が同時に取ってきても、1 つにまとめるために先に決める */
  readonly documentId?: string;
  /** `failed` の理由。知らない値も読む */
  readonly reason?: string;
}

/**
 * エージェントが公式サイトを渡し、写真がなかったときに、次に開いた端末が画像を取ってくるための状態。
 * 写真が付くか、公式サイトが変わったら消す
 */
export interface SitePictureState {
  /**
   * 知らない値も読む
   * - `found`: まだ取りに行っていない
   * - `failed`: 取ってこられなかった。同じ公式サイトには、もう勝手に行かない
   */
  readonly status: string;
  /** 渡されたときの公式サイト */
  readonly url?: string;
  /** これから作る、写真の書類の ID。2 台が同時に取ってきても、1 つにまとめるために先に決める */
  readonly documentId?: string;
  /** 取得元の失敗で、試した回数。開き直しても、続きから数える */
  readonly tries?: number;
  /** `failed` の理由。知らない値も読む */
  readonly reason?: string;
}

/**
 * 製品の記録。JSON にして暗号化する。
 * 知らない項目も、どの深さでもそのまま持っている。直すときは `{ ...product, name }` のように写し、消さない。
 */
export interface Product {
  readonly format: typeof PRODUCT_FORMAT;
  readonly name: string;
  /** 「寝室のエアコン」のように、本人が付けた呼び方。あれば、名前より大きく出す */
  readonly nickname?: string;
  readonly maker?: string;
  readonly model?: string;
  readonly purchasedOn?: CalendarDate;
  /** 購入価格。税込みの円 */
  readonly price?: number;
  /** 改行も入る */
  readonly note?: string;
  /** 製品の公式サイト。リンクと同じく `isLinkUrl` に合うもの */
  readonly siteUrl?: string;
  /** 手放した日。`deletedAt` とは違い、30 日たっても消えない */
  readonly disposedOn?: CalendarDate;
  readonly warranties: readonly Warranty[];
  readonly documents: readonly ProductDocument[];
  readonly links?: readonly ProductLink[];
  readonly picture?: Picture;
  readonly agent?: AgentMark;
  readonly manual?: ManualState;
  readonly sitePicture?: SitePictureState;
  /** 端末の時計での日時 (ミリ秒) */
  readonly editedAt: number;
  readonly deletedAt?: number;
}

/** 新しい画面が書いた記録。`format` の型が違うので、直す関数や、まとめる関数には渡せない */
export type NewerProduct = Omit<Product, 'format'> & { readonly format: number };

export type ParsedProduct =
  | { readonly status: 'editable'; readonly product: Product }
  /** 知らない `format`。読むだけにして、更新を促す。いまの形として読めなければ product はない */
  | { readonly status: 'newer'; readonly product: NewerProduct | undefined }
  | { readonly status: 'invalid' };

type Fields = Readonly<Record<string, unknown>>;
type Check = (value: unknown) => boolean;

const MAX_PAGES = 100_000;
const MAX_TIME = 8.64e15;
/** 知らない項目も、たどる処理があふれない深さまでにする */
const MAX_DEPTH = 32;

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const KEY = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
const matches =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === 'string' && pattern.test(value);
const oneOf =
  (names: readonly string[]): Check =>
  (value) =>
    typeof value === 'string' && names.includes(value);
const integer =
  (min: number, max: number): Check =>
  (value) =>
    Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const fieldsOf =
  (checks: Record<string, Check>): Check =>
  (value) =>
    isFields(value) && conforms(value, checks);
/** ID で 1 つに決まる、checks に合うものの並び */
const listOf =
  (checks: Record<string, Check>, also: (fields: Fields) => boolean = () => true): Check =>
  (value) =>
    Array.isArray(value) &&
    value.every((item) => isFields(item) && conforms(item, checks) && also(item)) &&
    new Set(value.map((item: Fields) => item.id)).size === value.length;

const isId = matches(ID);
const isTime = integer(0, MAX_TIME);
const isDate: Check = (value) =>
  typeof value === 'string' && parseCalendarDate(value) !== undefined;
const textWithin =
  (length: number): Check =>
  (value) =>
    typeof value === 'string' &&
    value.length <= length &&
    value.trim() !== '' &&
    value.isWellFormed();
const isText = textWithin(MAX_TEXT_LENGTH);

const FILE = {
  id: isId,
  key: matches(KEY),
  type: oneOf(['pdf', 'jpeg'] satisfies FileType[]),
  size: integer(1, MAX_FILE_BYTES),
  pages: integer(1, MAX_PAGES),
} satisfies Record<keyof ProductFile, Check>;

const WARRANTY = {
  id: isId,
  type: oneOf(['maker', 'extended'] satisfies WarrantyType[]),
  startsOn: optional(isDate),
  months: optional(integer(1, MAX_WARRANTY_MONTHS)),
  endsOn: optional(isDate),
} satisfies Record<keyof Warranty, Check>;

const DOCUMENT = {
  id: isId,
  type: oneOf(DOCUMENT_TYPES),
  name: isText,
  files: listOf(FILE),
  deletedAt: optional(isTime),
  sourceUrl: optional(isLinkUrl),
} satisfies Record<keyof ProductDocument, Check>;

const LINK = {
  id: isId,
  type: oneOf(DOCUMENT_TYPES),
  name: isText,
  url: isLinkUrl,
} satisfies Record<keyof ProductLink, Check>;

const PICTURE = {
  documentId: isId,
  thumbnail: (value) =>
    matches(BASE64URL)(value) &&
    (value as string).length <= Math.ceil((MAX_THUMBNAIL_BYTES * 4) / 3),
} satisfies Record<keyof Picture, Check>;

const AGENT = {
  name: textWithin(MAX_AGENT_NAME_LENGTH),
  at: isTime,
  action: oneOf(['added', 'edited'] satisfies AgentMark['action'][]),
  unchecked: (value) =>
    Array.isArray(value) && value.every(isText) && new Set(value).size === value.length,
} satisfies Record<keyof AgentMark, Check>;

const MANUAL = {
  status: isText,
  url: optional(isLinkUrl),
  documentId: optional(isId),
  reason: optional(isText),
} satisfies Record<keyof ManualState, Check>;

const SITE_PICTURE = {
  status: isText,
  url: optional(isLinkUrl),
  documentId: optional(isId),
  tries: optional((value) => Number.isSafeInteger(value) && Number(value) >= 0),
  reason: optional(isText),
} satisfies Record<keyof SitePictureState, Check>;

const PRODUCT = {
  format: integer(1, Number.MAX_SAFE_INTEGER),
  name: isText,
  nickname: optional(isText),
  maker: optional(isText),
  model: optional(isText),
  purchasedOn: optional(isDate),
  price: optional(integer(0, MAX_PRICE)),
  note: optional(textWithin(MAX_NOTE_LENGTH)),
  siteUrl: optional(isLinkUrl),
  disposedOn: optional(isDate),
  warranties: listOf(
    WARRANTY,
    ({ months, endsOn }) => (months === undefined) !== (endsOn === undefined),
  ),
  documents: listOf(DOCUMENT),
  links: optional(listOf(LINK)),
  picture: optional(fieldsOf(PICTURE)),
  agent: optional(fieldsOf(AGENT)),
  manual: optional(fieldsOf(MANUAL)),
  sitePicture: optional(fieldsOf(SITE_PICTURE)),
  editedAt: isTime,
  deletedAt: optional(isTime),
} satisfies Record<keyof Product, Check>;

/** この版が知っている項目の名前。これ以外は、知らない項目として残す */
export const KNOWN_FIELDS = {
  product: Object.keys(PRODUCT),
  warranty: Object.keys(WARRANTY),
  document: Object.keys(DOCUMENT),
  file: Object.keys(FILE),
  link: Object.keys(LINK),
} as const;

/** 復号した JSON を読む。形と長さを確かめ、値は作り変えない */
export function parseProduct(json: string): ParsedProduct {
  const value = parseJson(json);
  if (!isFields(value) || !PRODUCT.format(value.format)) return { status: 'invalid' };
  const readable = isWithin(value, MAX_DEPTH) && conforms(value, PRODUCT);
  if (value.format !== PRODUCT_FORMAT) {
    return { status: 'newer', product: readable ? (value as unknown as NewerProduct) : undefined };
  }
  return readable
    ? { status: 'editable', product: value as unknown as Product }
    : { status: 'invalid' };
}

/**
 * 製品が使っているファイル。消した書類の分は入れない。サーバーに送る並びと、数の上限に使う。
 * ファイルは書類の間で移さない。それでも 2 つの書類が同じファイルを指していたら、1 つと数える。
 */
export function filesInUse(product: Product): ProductFile[] {
  const files = product.documents.flatMap((document) =>
    document.deletedAt === undefined ? document.files : [],
  );
  return [...new Map(files.map((file) => [file.id, file])).values()];
}

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function conforms(fields: Fields, checks: Record<string, Check>): boolean {
  return Object.entries(checks).every(([name, check]) => check(fields[name]));
}

function isWithin(value: unknown, depth: number): boolean {
  if (typeof value !== 'object' || value === null) return true;
  return depth > 0 && Object.values(value).every((child) => isWithin(child, depth - 1));
}
