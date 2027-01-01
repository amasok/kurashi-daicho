import * as z from 'zod';
import { idSchema, wrappedKeySchema } from '../encoding/index.ts';
import {
  authKeySchema,
  encryptedNameSchema,
  eventContentSchema,
  keyPairSchema,
  lookupSchema,
  newContactsSchema,
  newRosterSchema,
  notesSchema,
  requestContentSchema,
  versionSchema,
} from './fields.ts';

export * from './shared.ts';

/** `GET /api/identity/key-pair`。まだ作っていなければ null */
export const keyPairResponseSchema = z.strictObject({ keyPair: keyPairSchema.nullable() });
export type KeyPairResponse = z.infer<typeof keyPairResponseSchema>;

// 書く要求はどれも、応答が届かなければ、同じ内容で送り直す。
// 名札と控えの `version` は、前の版に 1 を足したもの。前の版がなければ 1

/** 作る。どの版も代も 1 から始まる */
export const createHouseholdRequestSchema = z.strictObject({
  authKey: authKeySchema,
  /** 保管庫の ID */
  id: idSchema,
  /** 自分の AK から導いた鍵で包んだ、共有の VK */
  keyWrap: wrappedKeySchema,
  /** 前に作ったものがあれば、それを送る */
  keyPair: keyPairSchema,
  name: encryptedNameSchema,
  memberName: encryptedNameSchema,
  notes: notesSchema,
  /** 1 つ前の画面は送らない。まだ 1 人なので、あとを頼む人は選べない */
  roster: newRosterSchema.refine(({ successor }) => successor === undefined).optional(),
});
export type CreateHouseholdRequest = z.infer<typeof createHouseholdRequestSchema>;

export const openInviteRequestSchema = z.strictObject({ lookup: lookupSchema });

/** 申し込む */
export const requestToJoinRequestSchema = z.strictObject({
  authKey: authKeySchema,
  lookup: lookupSchema,
  keyPair: keyPairSchema,
  content: requestContentSchema,
  /** オーナーの公開鍵の控え */
  notes: z.strictObject({ version: versionSchema, content: notesSchema }),
});
export type RequestToJoinRequest = z.infer<typeof requestToJoinRequestSchema>;

export const approveRequestSchema = z.strictObject({
  authKey: authKeySchema,
  keyVersion: versionSchema,
  /** 画面で見た申し込みの中身。サーバーにあるものと違えば断る */
  request: requestContentSchema,
  /** 申し込んだ人との「2 人だけの鍵」で包んだ、共有の VK */
  keyWrap: wrappedKeySchema,
  /** 申し込みにある名前を、共有の VK で暗号化したもの */
  memberName: z.strictObject({ version: versionSchema, content: encryptedNameSchema }),
  /** 申し込んだ人の公開鍵を足した、オーナーの控え */
  notes: z.strictObject({ version: versionSchema, content: notesSchema }),
  event: z.strictObject({ id: idSchema, content: eventContentSchema }),
  /** 申し込んだ人を足した名簿。1 つ前の画面は送らない */
  roster: newRosterSchema.optional(),
  /** 申し込んだ人を足した、相手の控え。前のものを開けないときは送らない */
  contacts: newContactsSchema.optional(),
});
export type ApproveRequest = z.infer<typeof approveRequestSchema>;

/** 送り直して 404 が返ったら、もう消えているので、取り消せたものとして扱う */
export const cancelInviteRequestSchema = z.strictObject({});

/** `GET /api/shared/:v/events` */
export const getHouseholdQuerySchema = z.strictObject({
  /** この日時か、それより後の知らせだけを返す。同じものが重なったら、ID で見分ける */
  since: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,14})$/)
    .transform(Number)
    .default(0),
});

/**
 * `GET /api/household`。1 人が 1 つだけに入れた、1 つ前の画面のために残す。いつも、入っていないときの形。
 * 1 リリースの後で消す
 */
export interface HouseholdResponse {
  readonly enabled: false;
  readonly household: null;
}
