import { z } from 'zod';
import { base64UrlBetween, idSchema, timestampSchema } from '../encoding/index.ts';

/** 記録の暗号文の大きさ (バイト)。端末は、消す印の分を空けて 31 KiB で断る */
export const MAX_RECORD_BYTES = 32 * 1024;

/** 運営者が D1 を前の時点に戻したときだけ増える数。変わったら、はじめから受け取り直す */
const generationSchema = z.int().positive();
const versionSchema = z.int().positive();

/** 記録の暗号文。形式の版 (1) + IV (12) + 暗号文 (1 以上) + 認証タグ (16) */
export const encryptedRecordSchema = base64UrlBetween(30, MAX_RECORD_BYTES).regex(/^A[Q-Za-f]/);

/** `after` は、受け取り終えた変更の番号。なければ、はじめから */
export const listProductsQuerySchema = z.strictObject({
  after: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,14})$/)
    .transform(Number)
    .default(0),
});

const productStateShape = {
  id: idSchema,
  version: versionSchema,
  /** 保管庫の中の変更の番号。変更のたびに 1 ずつ増える */
  change: z.int().positive(),
  changedAt: timestampSchema,
};

export const productStateSchema = z.union([
  z.strictObject({
    ...productStateShape,
    /** 記録を暗号化した、保管庫の鍵の版 */
    keyVersion: versionSchema,
    record: encryptedRecordSchema,
    /** 消した日時 (サーバーの時計)。戻せる間だけ、記録と一緒に返る */
    deletedAt: timestampSchema.nullable(),
  }),
  /** 完全に消した印 */
  z.strictObject({ ...productStateShape, record: z.null() }),
]);
export type ProductState = z.infer<typeof productStateSchema>;

export const listProductsResponseSchema = z.strictObject({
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
  /** 使っているファイルの ID。ファイルはまだ送れないので、空だけを受け付ける */
  fileIds: z.array(idSchema).max(0),
  deleted: z.boolean(),
});
export type PutProductRequest = z.infer<typeof putProductRequestSchema>;

/** 書けた版 (`baseVersion` の次)。同じ送信の ID で送り直したときも、同じものを返す */
export const putProductResponseSchema = z.strictObject({ version: versionSchema });
export type PutProductResponse = z.infer<typeof putProductResponseSchema>;

/** 完全に消す。`version` は、画面に出している「消したもの」の版。応答に中身はない */
export const purgeProductRequestSchema = z.strictObject({
  generation: generationSchema,
  version: versionSchema,
});
export type PurgeProductRequest = z.infer<typeof purgeProductRequestSchema>;

/** 自分の使用量と上限 */
export const usageResponseSchema = z.strictObject({
  records: z.strictObject({
    usedBytes: z.int().nonnegative(),
    limitBytes: z.int().positive(),
  }),
});
export type UsageResponse = z.infer<typeof usageResponseSchema>;
