import { MAX_HOUSEHOLD_NAME_LENGTH } from '@torisetsu/domain/household';
import * as z from 'zod';
import {
  base64Url,
  base64UrlBetween,
  idSchema,
  timestampSchema,
  wrappedKeySchema,
} from '../encoding/index.ts';

/** 形式の版 (1) + IV (12) + 認証タグ (16) */
const SEALED_OVERHEAD = 29;

/** 暗号文。形式の版が 1 のものだけを受け付ける */
const sealed = (maxPlainBytes: number) =>
  base64UrlBetween(SEALED_OVERHEAD + 1, SEALED_OVERHEAD + maxPlainBytes).regex(/^A[Q-Za-f]/);

/** 家族の名前と、家族に見せる名前の暗号文。中身は UTF-8 の文字で、1 文字 3 バイトまで */
const encryptedNameSchema = sealed(MAX_HOUSEHOLD_NAME_LENGTH * 3);
// JSON の中の名前は、1 文字が 6 バイト (\u0000 の形) になることがある
const inviteContentSchema = sealed(1024);
const requestContentSchema = sealed(512);
/** 参加の知らせの中身。JSON で `{ "format": 1, "name": 参加した人の名前 }` */
const eventContentSchema = sealed(512);
/** 控え。メンバー 7 人と、引き継いだ管理者の分 */
const notesSchema = sealed(4096);

const versionSchema = z.int().positive();
const authKeySchema = base64Url(32);
/** 招待の秘密から導いた、探すための値。秘密は送らない */
const lookupSchema = base64Url(32);

/** 本人の鍵の組の公開鍵 (圧縮しない点の 65 バイト)。曲線の上の点かどうかは、使う端末が確かめる */
const publicKeySchema = base64Url(65).regex(/^B[A-P]/);
const keyPairSchema = z.strictObject({
  publicKey: publicKeySchema,
  /** AK から導いた鍵で包んだ秘密鍵 */
  wrap: wrappedKeySchema,
});

/** `GET /api/identity/key-pair`。まだ作っていなければ null */
export const keyPairResponseSchema = z.strictObject({ keyPair: keyPairSchema.nullable() });
export type KeyPairResponse = z.infer<typeof keyPairResponseSchema>;

// 書く要求はどれも、応答が届かなければ、同じ内容で送り直す。
// 名札と控えの `version` は、前の版に 1 を足したもの。前の版がなければ 1

/** 作る。どの版も代も 1 から始まる */
export const createHouseholdRequestSchema = z.strictObject({
  authKey: authKeySchema,
  /** 家族の保管庫の ID。家族の ID を兼ねる */
  id: idSchema,
  /** 自分の AK から導いた鍵で包んだ、家族の VK */
  keyWrap: wrappedKeySchema,
  /** 前に作ったものがあれば、それを送る */
  keyPair: keyPairSchema,
  name: encryptedNameSchema,
  memberName: encryptedNameSchema,
  notes: notesSchema,
});
export type CreateHouseholdRequest = z.infer<typeof createHouseholdRequestSchema>;

export const createInviteRequestSchema = z.strictObject({
  authKey: authKeySchema,
  id: idSchema,
  keyVersion: versionSchema,
  lookup: lookupSchema,
  content: inviteContentSchema,
  /** 控えの鍵で暗号化した、招待の秘密 (32 バイト) */
  secret: wrappedKeySchema,
});
export type CreateInviteRequest = z.infer<typeof createInviteRequestSchema>;

export const openInviteRequestSchema = z.strictObject({ lookup: lookupSchema });

export const openInviteResponseSchema = z.strictObject({
  id: idSchema,
  householdId: idSchema,
  keyVersion: versionSchema,
  content: inviteContentSchema,
  expiresAt: timestampSchema,
  /** いまの人数。管理者も入れる */
  members: z.int().positive(),
  /** もう自分が申し込んだか */
  requested: z.boolean(),
  /** この家族に前にいたときの、自分の控えの版。なければ 0 */
  notesVersion: z.int().nonnegative(),
});
export type OpenInviteResponse = z.infer<typeof openInviteResponseSchema>;

/** 申し込む */
export const requestToJoinRequestSchema = z.strictObject({
  authKey: authKeySchema,
  lookup: lookupSchema,
  keyPair: keyPairSchema,
  content: requestContentSchema,
  /** 管理者の公開鍵の控え */
  notes: z.strictObject({ version: versionSchema, content: notesSchema }),
});
export type RequestToJoinRequest = z.infer<typeof requestToJoinRequestSchema>;

export const approveRequestSchema = z.strictObject({
  authKey: authKeySchema,
  keyVersion: versionSchema,
  /** 画面で見た申し込みの中身。サーバーにあるものと違えば断る */
  request: requestContentSchema,
  /** 申し込んだ人との「2 人だけの鍵」で包んだ、家族の VK */
  keyWrap: wrappedKeySchema,
  /** 申し込みにある名前を、家族の VK で暗号化したもの */
  memberName: z.strictObject({ version: versionSchema, content: encryptedNameSchema }),
  /** 申し込んだ人の公開鍵を足した、管理者の控え */
  notes: z.strictObject({ version: versionSchema, content: notesSchema }),
  event: z.strictObject({ id: idSchema, content: eventContentSchema }),
});
export type ApproveRequest = z.infer<typeof approveRequestSchema>;

/** 管理者から届いた包みを、自分の AK から導いた鍵で包み直したもの */
export const rewrapRequestSchema = z.strictObject({
  authKey: authKeySchema,
  keyVersion: versionSchema,
  keyWrap: wrappedKeySchema,
});
export type RewrapRequest = z.infer<typeof rewrapRequestSchema>;

/** 送り直して 404 が返ったら、もう消えているので、取り消せたものとして扱う */
export const cancelInviteRequestSchema = z.strictObject({});

export const getHouseholdQuerySchema = z.strictObject({
  /** この日時か、それより後の知らせだけを返す。同じものが重なったら、ID で見分ける */
  since: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,14})$/)
    .transform(Number)
    .default(0),
});

const storedNameSchema = z.strictObject({
  content: encryptedNameSchema,
  /** 暗号化した鍵の版 */
  keyVersion: versionSchema,
  version: versionSchema,
});

export const HOUSEHOLD_EVENT_KINDS = ['joined'] as const;

const eventSchema = z.strictObject({
  id: idSchema,
  kind: z.enum(HOUSEHOLD_EVENT_KINDS),
  /** した人。参加では、参加した人 */
  accountId: idSchema,
  createdAt: timestampSchema,
  keyVersion: versionSchema,
  content: eventContentSchema,
});

const inviteSchema = z.strictObject({
  id: idSchema,
  keyVersion: versionSchema,
  secret: wrappedKeySchema,
  expiresAt: timestampSchema,
  request: z
    .strictObject({
      accountId: idSchema,
      content: requestContentSchema,
      requestedAt: timestampSchema,
      /** この家族に前にいたときの、名札の版。なければ 0 */
      nameVersion: z.int().nonnegative(),
    })
    .nullable(),
});

const householdSchema = z.strictObject({
  id: idSchema,
  keyVersion: versionSchema,
  managerId: idSchema.nullable(),
  /** 管理者の代 */
  term: versionSchema,
  name: storedNameSchema,
  /** いまの版の鍵の、自分の包み。`member` は管理者から届いたままのもの */
  keyWrap: z.strictObject({ kind: z.enum(['account', 'member']), wrap: wrappedKeySchema }),
  /** 自分の控え */
  notes: z.strictObject({ version: versionSchema, term: versionSchema, content: notesSchema }),
  /** 参加した順。自分も入る */
  members: z.array(
    z.strictObject({ accountId: idSchema, name: storedNameSchema, joinedAt: timestampSchema }),
  ),
  /** いま使えるもの。管理者のほかには、いつも空 */
  invites: z.array(inviteSchema),
  /** 自分が参加してからの知らせ。新しい順 */
  events: z.array(eventSchema),
});

/** `GET /api/household` */
export const householdResponseSchema = z.strictObject({
  /** 新しく作る・招く・参加することができるか。止めている間も、見ることはできる */
  enabled: z.boolean(),
  /** 入っていなければ null */
  household: householdSchema.nullable(),
});
export type HouseholdResponse = z.infer<typeof householdResponseSchema>;
