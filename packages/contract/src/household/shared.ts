import { AGENT_VAULT_SETTINGS } from '@torisetsu/domain/agent';
import {
  END_REASONS,
  HOUSEHOLD_EVENT_KINDS,
  MAX_HOUSEHOLD_MEMBERS,
  MEMBER_ROLES,
} from '@torisetsu/domain/household';
import * as z from 'zod';
import { idSchema, timestampSchema, wrappedKeySchema } from '../encoding/index.ts';
import {
  authKeySchema,
  contactsSchema,
  directInviteContentSchema,
  encryptedNameSchema,
  eventContentSchema,
  handoverContentSchema,
  inviteContentSchema,
  lookupSchema,
  newContactsSchema,
  newRosterSchema,
  notesSchema,
  requestContentSchema,
  rosterContentSchema,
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
  /** いま、エージェントに使わせているか。オーナーは、参加した後でも変えられる */
  agentAccess: z.boolean().default(false),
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
  /** 参加したときに確かめたオーナーを足した、相手の控え。足す人がいるときだけ */
  contacts: newContactsSchema.optional(),
  /** 譲り受けたオーナーだけ。前のオーナーの名簿の代わりに、はじめて作るもの */
  roster: newRosterSchema.optional(),
});
export type RewrapSharedRequest = z.infer<typeof rewrapSharedRequestSchema>;

const versionedNameSchema = z.strictObject({
  version: versionSchema,
  content: encryptedNameSchema,
});
const newEventSchema = z.strictObject({ id: idSchema, content: eventContentSchema });
/** 鍵の版は、要求のほかのところにないときだけ添える */
const keyedEventSchema = newEventSchema.extend({ keyVersion: versionSchema });

/**
 * 人を外し、保管庫の鍵を入れ替える。抜けた人がいたときと、確かめ直すときは、`removed` が空でもよい。
 * 名前・名札・控えの版は、いまの版と `versionFloor` の大きいほうに 1 を足したもの
 */
export const removeMembersRequestSchema = z
  .strictObject({
    authKey: authKeySchema,
    keyVersion: versionSchema,
    /** `keyVersion` と `versionFloor` の大きいほうに 1 を足したもの */
    nextKeyVersion: versionSchema,
    /** 自分の AK から導いた鍵で包んだ、新しい VK */
    keyWrap: wrappedKeySchema,
    /** 新しい VK で暗号化した、いまの VK */
    previousKey: wrappedKeySchema,
    name: versionedNameSchema,
    /** 自分の名札 */
    memberName: versionedNameSchema,
    /** 外した人の公開鍵を除いた控え */
    notes: z.strictObject({ version: versionSchema, content: notesSchema }),
    /** 残る人のすべて。自分は入れない */
    members: z
      .array(
        z.strictObject({
          accountId: idSchema,
          /** 「2 人だけの鍵」で包んだ、新しい VK */
          keyWrap: wrappedKeySchema,
          memberName: versionedNameSchema,
        }),
      )
      .max(MAX_HOUSEHOLD_MEMBERS),
    removed: z
      .array(z.strictObject({ accountId: idSchema, event: newEventSchema }))
      .max(MAX_HOUSEHOLD_MEMBERS),
    /** 新しい VK で暗号化した、残る人の名簿。1 つ前の画面は送らない */
    roster: newRosterSchema.optional(),
  })
  .refine(({ members, removed }) => {
    const ids = [...members, ...removed].map(({ accountId }) => accountId);
    return new Set(ids).size === ids.length;
  })
  // 外す人に、あとを頼ませない
  .refine(
    ({ roster, members }) =>
      roster?.successor === undefined ||
      members.some(({ accountId }) => accountId === roster.successor),
  );
export type RemoveMembersRequest = z.infer<typeof removeMembersRequestSchema>;

/** 抜ける */
export const leaveRequestSchema = z.strictObject({
  /** いまの版の鍵を開けないときは null。鍵がなくても抜けられるようにする */
  event: keyedEventSchema.nullable(),
});
export type LeaveRequest = z.infer<typeof leaveRequestSchema>;

/** 権限を変える。上げるときだけ、証しが要る */
export const changeRoleRequestSchema = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('view'), event: keyedEventSchema }),
  z.strictObject({ role: z.literal('edit'), event: keyedEventSchema, authKey: authKeySchema }),
]);
export type ChangeRoleRequest = z.infer<typeof changeRoleRequestSchema>;

/** 保管庫の、エージェントの設定を 1 つ変える。許すほうだけ、証しが要る */
export const setVaultAgentsRequestSchema = z.discriminatedUnion('allowed', [
  z.strictObject({
    setting: z.enum(AGENT_VAULT_SETTINGS),
    allowed: z.literal(false),
    event: keyedEventSchema,
  }),
  z.strictObject({
    setting: z.enum(AGENT_VAULT_SETTINGS),
    allowed: z.literal(true),
    event: keyedEventSchema,
    authKey: authKeySchema,
  }),
]);
export type SetVaultAgentsRequest = z.infer<typeof setVaultAgentsRequestSchema>;

/** その人のエージェントに使わせるかを変える。許すほうだけ、証しが要る */
export const setMemberAgentsRequestSchema = z.discriminatedUnion('allowed', [
  z.strictObject({ allowed: z.literal(false), event: keyedEventSchema }),
  z.strictObject({ allowed: z.literal(true), event: keyedEventSchema, authKey: authKeySchema }),
]);
export type SetMemberAgentsRequest = z.infer<typeof setMemberAgentsRequestSchema>;

/** 保管庫の名前か、自分の名札を変える */
export const renameRequestSchema = z.strictObject({
  /** 暗号化した鍵の版 */
  keyVersion: versionSchema,
  name: versionedNameSchema,
});
export type RenameRequest = z.infer<typeof renameRequestSchema>;

/** 名前で招く。名簿と控えには、招く相手も入れておく */
export const createDirectInviteRequestSchema = z.strictObject({
  authKey: authKeySchema,
  id: idSchema,
  /** 宛先 */
  accountId: idSchema,
  keyVersion: versionSchema,
  role: memberRoleSchema,
  content: directInviteContentSchema,
  /** 「2 人だけの鍵」で包んだ、共有の VK */
  keyWrap: wrappedKeySchema,
  notes: z.strictObject({ version: versionSchema, content: notesSchema }),
  roster: newRosterSchema,
});
export type CreateDirectInviteRequest = z.infer<typeof createDirectInviteRequestSchema>;

/** 名前の招待を、オーナーが取り消すか、宛先の人が断る */
export const cancelDirectInviteRequestSchema = z.strictObject({
  /** 招く相手を間違えたので、鍵の入れ替えが要る印も付ける。オーナーだけ */
  replaceKey: z.boolean().default(false),
});
export type CancelDirectInviteRequest = z.input<typeof cancelDirectInviteRequestSchema>;

/** 名前の招待を受ける */
export const acceptDirectInviteRequestSchema = z.strictObject({
  authKey: authKeySchema,
  keyVersion: versionSchema,
  /** 自分の AK から導いた鍵で包み直した、共有の VK */
  keyWrap: wrappedKeySchema,
  memberName: versionedNameSchema,
  /** 招いたオーナーの公開鍵の控え */
  notes: z.strictObject({ version: versionSchema, content: notesSchema }),
  event: newEventSchema,
});
export type AcceptDirectInviteRequest = z.infer<typeof acceptDirectInviteRequestSchema>;

/** オーナーを譲り受けてほしいと頼む。まだ何も替わらない */
export const requestHandoverRequestSchema = z.strictObject({
  /** 頼みの ID */
  id: idSchema,
  /** 頼む相手 */
  accountId: idSchema,
});
export type RequestHandoverRequest = z.infer<typeof requestHandoverRequestSchema>;

/** 頼みを、オーナーが取り消すか、相手が断る */
export const cancelHandoverRequestSchema = z.strictObject({ id: idSchema });
export type CancelHandoverRequest = z.infer<typeof cancelHandoverRequestSchema>;

/** 引き受ける。オーナーが替えるまで、まだ替わらない */
export const acceptHandoverRequestSchema = z.strictObject({ authKey: authKeySchema, id: idSchema });
export type AcceptHandoverRequest = z.infer<typeof acceptHandoverRequestSchema>;

/** いまのメンバー全員への伝言。自分も入れる */
const messagesSchema = z
  .array(z.strictObject({ accountId: idSchema, content: handoverContentSchema }))
  .min(2)
  .max(MAX_HOUSEHOLD_MEMBERS)
  .refine((all) => new Set(all.map(({ accountId }) => accountId)).size === all.length);

/** 新しい代。いまの代と `versionFloor` の大きいほうに 1 を足したもの */
const nextTermSchema = versionSchema.min(2);

/** オーナーを替える */
export const completeHandoverRequestSchema = z.strictObject({
  authKey: authKeySchema,
  /** 頼みの ID */
  id: idSchema,
  /** 新しいオーナー。頼んだ相手と違えば断る */
  accountId: idSchema,
  keyVersion: versionSchema,
  term: nextTermSchema,
  messages: messagesSchema,
  event: newEventSchema,
});
export type CompleteHandoverRequest = z.infer<typeof completeHandoverRequestSchema>;

/** あとを頼む人を選ぶか、取り消す (docs/takeover.md)。名簿にも同じ人を書く */
export const chooseSuccessorRequestSchema = z
  .strictObject({
    authKey: authKeySchema,
    keyVersion: versionSchema,
    /** 取り消すなら null */
    accountId: idSchema.nullable(),
    roster: newRosterSchema,
  })
  .refine(({ accountId, roster }) => (roster.successor ?? null) === accountId);
export type ChooseSuccessorRequest = z.infer<typeof chooseSuccessorRequestSchema>;

/** オーナーの引き継ぎを申し出る。まだ何も替わらず、伝言も作らない */
export const requestTakeoverRequestSchema = z.strictObject({
  authKey: authKeySchema,
  /** 申し出の ID */
  id: idSchema,
  event: keyedEventSchema,
});
export type RequestTakeoverRequest = z.infer<typeof requestTakeoverRequestSchema>;

/** 引き継いで、自分がオーナーになる。伝言は `sealTakeover` で作る */
export const completeTakeoverRequestSchema = z.strictObject({
  authKey: authKeySchema,
  /** 申し出の ID */
  id: idSchema,
  keyVersion: versionSchema,
  term: nextTermSchema,
  messages: messagesSchema,
  event: newEventSchema,
});
export type CompleteTakeoverRequest = z.infer<typeof completeTakeoverRequestSchema>;

/** 保管庫をなくす */
export const disbandRequestSchema = z.strictObject({ authKey: authKeySchema });

const storedNameSchema = z.object({
  content: encryptedNameSchema,
  /** 暗号化した鍵の版 */
  keyVersion: versionSchema,
  version: versionSchema,
});

const keyWrapSchema = z.object({ kind: z.enum(['shared', 'member']), wrap: wrappedKeySchema });
const rosterSchema = z.object({
  version: versionSchema,
  term: versionSchema,
  keyVersion: versionSchema,
  content: rosterContentSchema,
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
  keyWrap: keyWrapSchema.nullable(),
  /**
   * 前の版の鍵。古い順。`key` は、`keyVersion` の鍵で暗号化した `previousVersion` の鍵。
   * いまの版から順にたどると、どの版でも開ける
   */
  previousKeys: z.array(
    z.object({
      keyVersion: versionSchema,
      previousVersion: versionSchema,
      key: wrappedKeySchema,
    }),
  ),
  /** 抜けた人がいて、オーナーが鍵を入れ替えていない */
  needsNewKey: z.boolean(),
  /** サーバーを前の時点に戻した。オーナーが人を確かめ直すまで、ほかの人は開けない */
  needsCheck: z.boolean(),
  /** 次に書く版は、どれもこの数より大きくする */
  versionFloor: z.int().nonnegative(),
  /** 鍵を入れ替えるまでの間の、抜けた人。オーナーのほかには、いつも空 */
  left: z.array(z.object({ accountId: idSchema, name: storedNameSchema })),
  /** オーナーのアカウントが切り離されていれば、その理由。30 日たつと、オーナーのいない保管庫になる */
  managerDetachedBy: z.enum(['reset', 'withdrawal']).nullable().catch(null),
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
      /** その人のエージェントに使わせるか。オーナーの行では見ない */
      agentAllowed: z.boolean().default(false),
    }),
  ),
  /** エージェントに使わせるか。オーナーが無効か、いない間は、許していても使えない */
  agentAccess: z.boolean().default(false),
  /** 種類「人」の記録を、エージェントに見せるか */
  agentPeople: z.boolean().default(false),
  /**
   * 名簿。まだなければ null。端末は、`term` と `version` の順で、見たことのあるものより古ければ使わない。
   * `seal` は自分への印で、印のない人には null。オーナーの分は、1 つ前の画面が書いた名簿にはないことがある
   */
  roster: rosterSchema.extend({ seal: wrappedKeySchema.nullable() }).nullable().default(null),
  /**
   * サーバーの言う、あとを頼む人。画面に出すのも、次の名簿に書き写すのも、名簿を自分への印で開いた中身のほうを使う
   */
  successor: idSchema.nullable().default(null),
  /** オーナーの引き継ぎの申し出。申し出ていなければ null */
  takeover: z
    .object({
      /** 取りやめになったら null */
      id: idSchema.nullable(),
      requestedAt: timestampSchema,
      /** 替えられる日時。オーナーに知らせを送れるまで null */
      readyAt: timestampSchema.nullable(),
    })
    .nullable()
    .default(null),
  /** 名前で招いて、まだ受けていない人。オーナーのほかには、いつも空 */
  directInvites: z
    .array(
      z.object({
        id: idSchema,
        accountId: idSchema,
        role: memberRoleSchema,
        expiresAt: timestampSchema,
      }),
    )
    .default([]),
  /** 譲る頼み。オーナーと、頼まれた人のほかには、いつも null */
  handover: z
    .object({
      id: idSchema,
      /** 頼まれた人 */
      accountId: idSchema,
      expiresAt: timestampSchema,
      /** 引き受けた日時 */
      acceptedAt: timestampSchema.nullable(),
    })
    .nullable()
    .default(null),
  /**
   * 新しいオーナーを伝える、自分への伝言。代の順。端末は、覚えているオーナーの次の代から順にたどり、
   * 1 つでも開けなければ止める。`managerId` は伝えた人。譲ったなら前のオーナーで、引き継いだなら新しいオーナー
   */
  handoverMessages: z
    .array(
      z.object({
        term: versionSchema,
        managerId: idSchema,
        keyVersion: versionSchema,
        content: handoverContentSchema,
        /** 引き継いだときだけ。`openTakeover` で確かめる。譲ったときは null で、`openHandover` で開く */
        takeover: z
          .object({
            /** 前のオーナーの名簿と、自分への印 */
            roster: rosterSchema.extend({ seal: wrappedKeySchema }),
            /** そのときの版の鍵の、自分の包み */
            keyWrap: keyWrapSchema.nullable(),
          })
          .nullable()
          .default(null),
      }),
    )
    .default([]),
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

/** 自分に届いた、名前の招待。だれからのものかは、相手の控えにある公開鍵で開いて確かめる */
const receivedInviteSchema = z.object({
  id: idSchema,
  householdId: idSchema,
  /** いまのオーナーと代と、できること。端末は、招待の中身と違えば止める */
  managerId: idSchema,
  term: versionSchema,
  role: memberRoleSchema,
  keyVersion: versionSchema,
  content: directInviteContentSchema,
  /** オーナーが「2 人だけの鍵」で包んだ、共有の VK */
  keyWrap: wrappedKeySchema,
  expiresAt: timestampSchema,
  /** いまの人数。オーナーも入れる */
  members: z.int().positive(),
  /** いま、エージェントに使わせているか */
  agentAccess: z.boolean().default(false),
  /** この保管庫に前にいたときの、自分の控えと名札の版。なければ 0 */
  notesVersion: z.int().nonnegative(),
  nameVersion: z.int().nonnegative(),
});

/** `GET /api/shared` */
export const sharedResponseSchema = z.object({
  /** 新しく作る・招く・参加することができるか。止めている間も、見ることはできる */
  enabled: z.boolean(),
  /** 入っているもの。参加した順 */
  households: z.array(sharedHouseholdSchema),
  /** 期限の近い順 */
  received: z.array(receivedInviteSchema).default([]),
  /** 相手の控え。まだなければ null */
  contacts: z.object({ version: versionSchema, content: contactsSchema }).nullable().default(null),
  /** 前に入っていて、もう入っていないもの。端末は、ここにあるときだけ控えと鍵を消す */
  ended: z.array(
    z.object({
      id: idSchema,
      endedAt: timestampSchema,
      reason: z.enum(END_REASONS).nullable().catch(null),
    }),
  ),
});
export type SharedResponse = z.infer<typeof sharedResponseSchema>;

const isKnownKind = (kind: string) => (HOUSEHOLD_EVENT_KINDS as readonly string[]).includes(kind);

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
          kind: z.enum(HOUSEHOLD_EVENT_KINDS),
          /** 参加した・抜けた・外された・権限が変わった人か、新しいオーナーか、書いたエージェントの持ち主 */
          accountId: idSchema,
          createdAt: timestampSchema,
          keyVersion: versionSchema,
          content: eventContentSchema,
        }),
      ),
    ),
});
export type SharedEventsResponse = z.infer<typeof sharedEventsResponseSchema>;
