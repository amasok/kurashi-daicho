import { MEMBER_ROLES } from '@torisetsu/domain/household';
import * as z from 'zod';
import { idSchema, timestampSchema, wrappedKeySchema } from '../encoding/index.ts';
import {
  authKeySchema,
  encryptedNameSchema,
  eventContentSchema,
  inviteContentSchema,
  lookupSchema,
  notesSchema,
  requestContentSchema,
  versionSchema,
} from './fields.ts';

// `/api/shared` の形。1 人が、いくつもの共有の保管庫に入れる。
// 応答は、知らない項目を捨てて読む (`z.strictObject` を使わない)。後の段で項目を足しても、
// 1 つ前の画面の同期を止めないため。送るほうは、知らない項目があれば断る

/** できること。オーナーは、これによらず全部できる */
const memberRoleSchema = z.enum(MEMBER_ROLES);

/** リンクで招く */
export const createSharedInviteRequestSchema = z.strictObject({
  authKey: authKeySchema,
  id: idSchema,
  keyVersion: versionSchema,
  lookup: lookupSchema,
  content: inviteContentSchema,
  /** 控えの鍵で暗号化した、招待の秘密 (32 バイト) */
  secret: wrappedKeySchema,
  role: memberRoleSchema,
});
export type CreateSharedInviteRequest = z.infer<typeof createSharedInviteRequestSchema>;

export const openSharedInviteResponseSchema = z.object({
  id: idSchema,
  householdId: idSchema,
  /** いまのオーナー。端末は、招待の中身と違えば止める */
  managerId: idSchema,
  keyVersion: versionSchema,
  content: inviteContentSchema,
  /** 端末は、招待の中身と違えば止める */
  role: memberRoleSchema,
  expiresAt: timestampSchema,
  /** いまの人数。オーナーも入れる */
  members: z.int().positive(),
  /** もう自分が申し込んだか */
  requested: z.boolean(),
  /** この保管庫に前にいたときの、自分の控えの版。なければ 0 */
  notesVersion: z.int().nonnegative(),
});
export type OpenSharedInviteResponse = z.infer<typeof openSharedInviteResponseSchema>;

/** 保管庫の鍵を `shared` の包みに包み直し、控えも書き直す */
export const rewrapSharedRequestSchema = z.strictObject({
  authKey: authKeySchema,
  keyVersion: versionSchema,
  keyWrap: wrappedKeySchema,
  /** `term` は、控えに書いた、いちばん新しいオーナーの代 */
  notes: z.strictObject({ version: versionSchema, term: versionSchema, content: notesSchema }),
});
export type RewrapSharedRequest = z.infer<typeof rewrapSharedRequestSchema>;

const storedNameSchema = z.object({
  content: encryptedNameSchema,
  /** 暗号化した鍵の版 */
  keyVersion: versionSchema,
  version: versionSchema,
});

const sharedHouseholdSchema = z.object({
  id: idSchema,
  keyVersion: versionSchema,
  /** オーナー。いなければ null */
  managerId: idSchema.nullable(),
  /** オーナーの代 */
  term: versionSchema,
  name: storedNameSchema,
  /** いまの版の鍵の、自分の包み。`member` は、オーナーから届いたままのもの。どちらもなければ null */
  keyWrap: z.object({ kind: z.enum(['shared', 'member']), wrap: wrappedKeySchema }).nullable(),
  /** 自分の控え */
  notes: z.object({ version: versionSchema, term: versionSchema, content: notesSchema }),
  /** 参加した順。自分も入る */
  members: z.array(
    z.object({
      accountId: idSchema,
      name: storedNameSchema,
      /** オーナーの行では見ない */
      role: memberRoleSchema,
      joinedAt: timestampSchema,
    }),
  ),
  /** いちばん新しい変更の番号。端末は、進んでいない保管庫の一覧を呼ばない。何もなければ 0 */
  latestChange: z.int().nonnegative(),
  /** 記録の数。「消したもの」も入る */
  products: z.int().nonnegative(),
  /** いま使えるリンクの招待。オーナーのほかには、いつも空 */
  invites: z.array(
    z.object({
      id: idSchema,
      keyVersion: versionSchema,
      secret: wrappedKeySchema,
      role: memberRoleSchema,
      expiresAt: timestampSchema,
      request: z
        .object({
          accountId: idSchema,
          content: requestContentSchema,
          requestedAt: timestampSchema,
          /** この保管庫に前にいたときの、名札の版。なければ 0 */
          nameVersion: z.int().nonnegative(),
        })
        .nullable(),
    }),
  ),
});

/** `GET /api/shared` */
export const sharedResponseSchema = z.object({
  /** 新しく作る・招く・参加することができるか。止めている間も、見ることはできる */
  enabled: z.boolean(),
  /** 入っているもの。参加した順 */
  households: z.array(sharedHouseholdSchema),
  /** 前に入っていて、もう入っていないもの。端末は、ここにあるときだけ控えと鍵を消す */
  ended: z.array(z.object({ id: idSchema, endedAt: timestampSchema })),
});
export type SharedResponse = z.infer<typeof sharedResponseSchema>;

const SHARED_EVENT_KINDS = ['joined'] as const;
const isKnownKind = (kind: string) => (SHARED_EVENT_KINDS as readonly string[]).includes(kind);

/** `GET /api/shared/:v/events` */
export const sharedEventsResponseSchema = z.object({
  /** 自分が参加してからの知らせ。新しい順。知らない種類は飛ばす */
  events: z
    .array(z.looseObject({ kind: z.string() }))
    .transform((events) => events.filter(({ kind }) => isKnownKind(kind)))
    .pipe(
      z.array(
        z.object({
          id: idSchema,
          kind: z.enum(SHARED_EVENT_KINDS),
          /** した人。参加では、参加した人 */
          accountId: idSchema,
          createdAt: timestampSchema,
          keyVersion: versionSchema,
          content: eventContentSchema,
        }),
      ),
    ),
});
export type SharedEventsResponse = z.infer<typeof sharedEventsResponseSchema>;
