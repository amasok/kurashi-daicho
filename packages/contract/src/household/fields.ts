import { MAX_HOUSEHOLD_MEMBERS, MAX_HOUSEHOLD_NAME_LENGTH } from '@torisetsu/domain/household';
import * as z from 'zod';
import { base64Url, base64UrlBetween, idSchema, wrappedKeySchema } from '../encoding/index.ts';

/** 形式の版 (1) + IV (12) + 認証タグ (16) */
const SEALED_OVERHEAD = 29;

/** 暗号文。形式の版が 1 のものだけを受け付ける */
const sealed = (maxPlainBytes: number) =>
  base64UrlBetween(SEALED_OVERHEAD + 1, SEALED_OVERHEAD + maxPlainBytes).regex(/^A[Q-Za-f]/);

/** 保管庫の名前と、ほかの人に見せる名前の暗号文。中身は UTF-8 の文字で、1 文字 3 バイトまで */
export const encryptedNameSchema = sealed(MAX_HOUSEHOLD_NAME_LENGTH * 3);
// JSON の中の名前は、1 文字が 6 バイト (\u0000 の形) になることがある
export const inviteContentSchema = sealed(1024);
export const requestContentSchema = sealed(512);
/**
 * 知らせの中身。JSON で `{ "format": 1, "name": 参加した・抜けた・外した・権限を変えた人の名前 }`。
 * 権限を変えたときは、変えた後の `role` も入れる。外へ移したときは、移した人の名前と、記録の名前の `title`。
 * エージェントの設定を変えたときは、`setting` (人ごとなら `name`) と、変えた後の `allowed`。
 * エージェントが書いたときは、エージェントの名前の `agent` と、記録の名前の `name`。種類が「人」なら `name` はない
 */
export const eventContentSchema = sealed(512);
/** 控え。メンバー 7 人と、譲られたときの、前のオーナーの分 */
export const notesSchema = sealed(4096);

/** 相手の控え。50 人分 */
export const contactsSchema = sealed(16 * 1024);
/** 名前の招待の中身 */
export const directInviteContentSchema = sealed(1024);
/** 名簿。8 人分。あとを頼む人を選んでいれば、名前も */
export const rosterContentSchema = sealed(2048);

/** 新しいオーナーを伝える伝言。新しいオーナーへの分には、8 人分の公開鍵が入る */
export const handoverContentSchema = sealed(2048);

export const versionSchema = z.int().positive();
export const authKeySchema = base64Url(32);
/** 招待の秘密から導いた、探すための値。秘密は送らない */
export const lookupSchema = base64Url(32);

/** 本人の鍵の組の公開鍵 (圧縮しない点の 65 バイト)。曲線の上の点かどうかは、使う端末が確かめる */
const publicKeySchema = base64Url(65).regex(/^B[A-P]/);
export const keyPairSchema = z.strictObject({
  publicKey: publicKeySchema,
  /** AK から導いた鍵で包んだ秘密鍵 */
  wrap: wrappedKeySchema,
});

/** 書き直した相手の控え。`version` は、前の版に 1 を足したもの。前の版がなければ 1 */
export const newContactsSchema = z.strictObject({
  version: versionSchema,
  content: contactsSchema,
});

/** 作り直した名簿。鍵の版は、その要求で使う鍵の版。代は、いまのオーナーの代 */
export const newRosterSchema = z
  .strictObject({
    version: versionSchema,
    content: rosterContentSchema,
    /** オーナーのほかの全員の印。あとを頼む人を選んでいる間は、オーナーの分も */
    seals: z
      .array(z.strictObject({ accountId: idSchema, seal: wrappedKeySchema }))
      .max(MAX_HOUSEHOLD_MEMBERS),
    /** 名簿に書いた、あとを頼む人。なければ、選んだことが消える。1 つ前の画面は送らない */
    successor: idSchema.optional(),
  })
  .refine(({ seals }) => new Set(seals.map(({ accountId }) => accountId)).size === seals.length)
  .refine(
    ({ seals, successor }) => successor !== undefined || seals.length < MAX_HOUSEHOLD_MEMBERS,
  );
