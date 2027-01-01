import {
  IMAGE_PROBLEMS,
  MANUAL_PROBLEMS,
  MAX_FILES,
  MAX_SITE_IMAGES,
} from '@torisetsu/domain/library';
import * as z from 'zod';
import { base64UrlBetween, idSchema, timestampSchema } from '../encoding/index.ts';
import { signalScheduleSchema } from '../reminder/index.ts';

/** 記録の暗号文の大きさ (バイト)。端末は、消す印の分を空けて 31 KiB で断る */
export const MAX_RECORD_BYTES = 32 * 1024;

/** 運営者が D1 を前の時点に戻したときだけ増える数。変わったら、はじめから受け取り直す */
const generationSchema = z.int().positive();
const versionSchema = z.int().positive();

/** 記録の暗号文。形式の版 (1) + IV (12) + 暗号文 (1 以上) + 認証タグ (16) */
export const encryptedRecordSchema = base64UrlBetween(30, MAX_RECORD_BYTES).regex(/^A[Q-Za-f]/);

/**
 * `after` は、受け取り終えた変更の番号。なければ、はじめから。
 * `moves=1` なら、自分だけの保管庫でも移した先を返す。1 つ前の画面は、知らない項目のある応答を断る
 */
export const listProductsQuerySchema = z.strictObject({
  after: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,14})$/)
    .transform(Number)
    .default(0),
  moves: z.literal('1').optional(),
});

const productStateShape = {
  id: idSchema,
  version: versionSchema,
  /** 保管庫の中の変更の番号。変更のたびに 1 ずつ増える */
  change: z.int().positive(),
  changedAt: timestampSchema,
};

/**
 * 受け取る形は、知らない項目を捨てて読む。後から項目を足しても、1 つ前の画面の同期を止めないため
 * (docs/stage-5.md の「API」)
 */
export const productStateSchema = z.union([
  z.object({
    ...productStateShape,
    /** 記録を暗号化した、保管庫の鍵の版 */
    keyVersion: versionSchema,
    record: encryptedRecordSchema,
    /** 消した日時 (サーバーの時計)。戻せる間だけ、記録と一緒に返る */
    deletedAt: timestampSchema.nullable(),
    /**
     * 入れた人のアカウントの ID。共有の保管庫のときだけ返る。その人が出て数え直しても、変更の番号は
     * 進まないので、もういない人のことがある
     */
    createdBy: idSchema.optional(),
  }),
  /** 完全に消した印。別の保管庫へ移したときも同じ */
  z.object({
    ...productStateShape,
    record: z.null(),
    /** 移した先。そこを開ける人にだけ返す。端末は、いま鍵を持っている保管庫のときだけ従う */
    movedTo: z.object({ vaultId: idSchema, productId: idSchema }).optional(),
  }),
]);
export type ProductState = z.infer<typeof productStateSchema>;

export const listProductsResponseSchema = z.object({
  generation: generationSchema,
  /** 変更の番号の順。最後の番号を、次の `after` にする */
  products: z.array(productStateSchema),
  /** 続きがある */
  more: z.boolean(),
});
export type ListProductsResponse = z.infer<typeof listProductsResponseSchema>;

/** 足す・直す・消す・戻す */
export const putProductRequestSchema = z.strictObject({
  generation: generationSchema,
  /** 送信の ID。送り直すときは、同じ中身に同じ ID を付ける */
  writeId: idSchema,
  /** 元にした版。新しく足すときは 0 */
  baseVersion: z.int().nonnegative(),
  keyVersion: versionSchema,
  record: encryptedRecordSchema,
  /** 使っているファイルの ID。消した書類の分は入れない。並びから外れたものは、30 日後に消える */
  fileIds: z
    .array(idSchema)
    .max(MAX_FILES)
    .refine((ids) => new Set(ids).size === ids.length),
  deleted: z.boolean(),
  /**
   * リマインダーの、合図の決まり。記録と一緒に書く。なければ、いまの合図を変えない。
   * 消すときは、なくても合図が消える
   */
  signal: signalScheduleSchema.optional(),
});
export type PutProductRequest = z.infer<typeof putProductRequestSchema>;

/** 書けた版 (`baseVersion` の次)。同じ送信の ID で送り直したときも、同じものを返す */
export const putProductResponseSchema = z.strictObject({ version: versionSchema });
export type PutProductResponse = z.infer<typeof putProductResponseSchema>;

/** 記録が指すファイルのせいで書けなかったときの応答。どのファイルなのかを返す */
export const fileRefusalResponseSchema = z.strictObject({
  error: z.enum([
    // もうない。ほかの人のものと、ほかの製品に付いているものも同じ
    'files_missing',
    // まだ届いていない断片がある
    'files_incomplete',
  ]),
  fileIds: z.array(idSchema).min(1).max(MAX_FILES),
});
export type FileRefusalResponse = z.infer<typeof fileRefusalResponseSchema>;

/** 完全に消す。`version` は、画面に出している「消したもの」の版。応答に中身はない */
export const purgeProductRequestSchema = z.strictObject({
  generation: generationSchema,
  version: versionSchema,
});
export type PurgeProductRequest = z.infer<typeof purgeProductRequestSchema>;

/** 知らせの中身の暗号文。形は household の `eventContentSchema` と同じ (512 バイトまで) */
const eventContentSchema = base64UrlBetween(30, 29 + 512).regex(/^A[Q-Za-f]/);

/**
 * 別の保管庫へ移す。`version` は、読んだときの版。移せたら、応答に中身はない。
 * 同じ移した先で送り直しても、2 つにならない。ファイルは送らず、記録と一緒に移る
 */
export const moveProductRequestSchema = z.strictObject({
  generation: generationSchema,
  version: versionSchema,
  /** 移した先に、版 1 として置くもの。ID は新しく作る */
  to: z.strictObject({
    vaultId: idSchema,
    productId: idSchema,
    keyVersion: versionSchema,
    record: encryptedRecordSchema,
  }),
  /** 元の保管庫の人への知らせ。共有の保管庫から移すときは必ず、自分だけの保管庫では null */
  event: z
    .strictObject({ id: idSchema, keyVersion: versionSchema, content: eventContentSchema })
    .nullable(),
});
export type MoveProductRequest = z.infer<typeof moveProductRequestSchema>;

/** もう移してあった。移した先にあるのは、前に送った暗号文なので、いま送ったものは使わない */
export const moveProductResponseSchema = z.strictObject({ alreadyMoved: z.literal(true) });
export type MoveProductResponse = z.infer<typeof moveProductResponseSchema>;

/** 断片 1 つの暗号文の大きさ (4 MiB と 29 バイト)。最後だけ短い。packages/crypto の形式と同じ */
export const ENCRYPTED_CHUNK_BYTES = 4_194_304 + 29;
/** 形式の版 (1) + IV (12) + 中身 (1 以上) + 認証タグ (16) */
const MIN_CHUNK_BYTES = 30;
/** 30 MB のファイルを暗号化した大きさ */
export const MAX_ENCRYPTED_FILE_BYTES = 30_000_000 + 8 * 29;

/** ファイルの登録。応答に中身はない。同じ ID と大きさで送り直してよい */
export const registerFileRequestSchema = z.strictObject({
  id: idSchema,
  /** 暗号文の大きさの合計 (バイト) */
  bytes: z
    .int()
    .min(MIN_CHUNK_BYTES)
    .max(MAX_ENCRYPTED_FILE_BYTES)
    .refine((bytes) => ((bytes - 1) % ENCRYPTED_CHUNK_BYTES) + 1 >= MIN_CHUNK_BYTES),
});
export type RegisterFileRequest = z.infer<typeof registerFileRequestSchema>;

/** 届いた断片の番号。小さい順 */
export const fileStatusResponseSchema = z.strictObject({
  chunks: z.int().positive(),
  arrived: z.array(z.int().nonnegative()),
});
export type FileStatusResponse = z.infer<typeof fileStatusResponseSchema>;

/** 説明書の PDF を、サーバーに取ってきてもらう。応答は PDF のバイト列。URL は、ログに残りうるパスに入れない */
export const fetchManualRequestSchema = z.strictObject({ url: z.string().min(1).max(4096) });
export type FetchManualRequest = z.infer<typeof fetchManualRequestSchema>;

/** 取得元のせいで取ってこられなかったときの応答 (422)。自分の側の失敗は、ほかの API と同じ形で返す */
export const manualRefusalResponseSchema = z.strictObject({
  error: z.literal('manual_refused'),
  reason: z.enum(MANUAL_PROBLEMS),
  /** 混んでいるなど、間を空ければ取れるかもしれない */
  retryable: z.boolean(),
});
export type ManualRefusalResponse = z.infer<typeof manualRefusalResponseSchema>;

/** 公式サイトのページから、代表の画像の URL を探してもらう */
export const findSiteImagesRequestSchema = fetchManualRequestSchema;
export type FindSiteImagesRequest = z.infer<typeof findSiteImagesRequestSchema>;

/** 画像の URL。候補にする順。ページの中身は入れない */
export const siteImagesResponseSchema = z.strictObject({
  images: z.array(z.string().min(1).max(4096)).min(1).max(MAX_SITE_IMAGES),
});
export type SiteImagesResponse = z.infer<typeof siteImagesResponseSchema>;

/** 公式サイトの画像を、サーバーに取ってきてもらう。応答は画像のバイト列 */
export const fetchSiteImageRequestSchema = fetchManualRequestSchema;
export type FetchSiteImageRequest = z.infer<typeof fetchSiteImageRequestSchema>;

/** 公式サイトのせいで取ってこられなかったときの応答 (422) */
export const imageRefusalResponseSchema = z.strictObject({
  error: z.literal('image_refused'),
  reason: z.enum(IMAGE_PROBLEMS),
  /** 混んでいるなど、間を空ければ取れるかもしれない */
  retryable: z.boolean(),
});
export type ImageRefusalResponse = z.infer<typeof imageRefusalResponseSchema>;

/** 自分の使用量と上限 */
export const usageResponseSchema = z.strictObject({
  records: z.strictObject({
    usedBytes: z.int().nonnegative(),
    limitBytes: z.int().positive(),
  }),
  /** 送っている途中のものと、消し終わっていないものも入る */
  files: z.strictObject({
    usedBytes: z.int().nonnegative(),
    limitBytes: z.int().positive(),
    count: z.int().nonnegative(),
    limitCount: z.int().positive(),
  }),
});
export type UsageResponse = z.infer<typeof usageResponseSchema>;
