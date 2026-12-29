import {
  AGENT_IDLE_DAYS,
  AGENT_PAUSES,
  AGENT_VAULT_SETTINGS,
  MAX_AGENT_NAME_LENGTH,
  MAX_AGENT_SHARED_VAULTS,
} from '@torisetsu/domain/agent';
import * as z from 'zod';
import {
  base64Url,
  base64UrlBetween,
  idSchema,
  timestampSchema,
  wrappedKeySchema,
} from '../encoding/index.ts';

/** 名前の暗号文。形式の版 (1) + IV (12) + 1 文字 3 バイトまでの名前 + 認証タグ (16) */
const encryptedNameSchema = base64UrlBetween(30, 29 + MAX_AGENT_NAME_LENGTH * 3).regex(
  /^A[Q-Za-f]/,
);

/** 何日使わなかったら止めるか。null は、自動では止めない */
const idleDaysSchema = z.literal(AGENT_IDLE_DAYS).nullable();

const tokenShape = {
  /** 端末が作る。トークンそのものとは無関係の乱数 */
  id: idSchema,
  name: encryptedNameSchema,
  /** トークンが開く保管庫と、その鍵の版。名前もこの鍵で暗号化する */
  vaultId: idSchema,
  keyVersion: z.int().positive(),
  canAdd: z.boolean(),
  canDelete: z.boolean(),
};

/** 送り直すときは、`id` も含めて前と同じ内容を送る */
export const createAgentTokenRequestSchema = z
  .strictObject({
    ...tokenShape,
    authKey: base64Url(32),
    /** トークンから導いた、探すための値。トークンは送らない */
    lookup: base64Url(32),
    /** トークンから導いた鍵で包んだ VK */
    keyWrap: wrappedKeySchema,
    /** 一緒に使う共有の保管庫。1 つ前の画面は送らない */
    shared: z
      .array(
        z.strictObject({
          vaultId: idSchema,
          keyVersion: z.int().positive(),
          /** 同じ鍵で包んだ、共有の VK */
          keyWrap: wrappedKeySchema,
        }),
      )
      .max(MAX_AGENT_SHARED_VAULTS)
      .default([]),
    /** 1 つ前の画面は送らない。選ばせていないので、自動では止めない */
    idleDays: idleDaysSchema.default(null),
  })
  .refine(({ vaultId, shared }) => {
    const ids = [vaultId, ...shared.map((one) => one.vaultId)];
    return new Set(ids).size === ids.length;
  });
export type CreateAgentTokenRequest = z.input<typeof createAgentTokenRequestSchema>;

/**
 * `GET /tokens?shared=1` だけ、`sharedVaultIds` を付ける。1 つ前の画面は、知らない項目があると
 * 応答ごと断るため
 */
export const listAgentTokensQuerySchema = z.object({ shared: z.literal('1').optional() });

/** いま使えるもの。新しい順 */
export const listAgentTokensResponseSchema = z.object({
  /** 新しく作れるか。機能を止めている間も、一覧と止めることはできる */
  creatable: z.boolean(),
  tokens: z.array(
    z.object({
      ...tokenShape,
      createdAt: timestampSchema,
      expiresAt: timestampSchema,
      /** 最後に使った日 (UTC)。まだ使っていなければ null */
      lastUsedOn: z.iso.date().nullable(),
      /** いまの版の鍵を持っている、共有の保管庫。オーナーが許しているかは、ここでは見ない */
      sharedVaultIds: z.array(idSchema).optional(),
      /** 一時停止のこと。1 つ前の Worker は返さない */
      rest: z
        .object({
          /** だれが止めたか。`idle` は、使わなかったので止まった。使えるなら null */
          paused: z.enum(AGENT_PAUSES).nullable(),
          idleDays: idleDaysSchema,
          /** 止まっている間に、最後に使おうとされた日 (UTC) */
          triedOn: z.iso.date().nullable(),
          /** 保管庫の鍵が替わって、もう使えない。再開もできない */
          isOutdated: z.boolean(),
        })
        .optional(),
    }),
  ),
});
export type ListAgentTokensResponse = z.infer<typeof listAgentTokensResponseSchema>;

/** `PUT /api/agent/tokens/:id`。再開と、止まるまでを長くするのは、証しが要る */
export const changeAgentTokenRequestSchema = z.discriminatedUnion('change', [
  z.strictObject({ change: z.literal('pause') }),
  z.strictObject({ change: z.literal('resume'), authKey: base64Url(32) }),
  z.strictObject({
    change: z.literal('idle'),
    idleDays: idleDaysSchema,
    authKey: base64Url(32).optional(),
  }),
]);
export type ChangeAgentTokenRequest = z.infer<typeof changeAgentTokenRequestSchema>;

/** `GET /api/agent/vault`。自分だけの保管庫の、エージェントの設定 */
export const agentVaultResponseSchema = z.object({ access: z.boolean(), people: z.boolean() });
export type AgentVaultResponse = z.infer<typeof agentVaultResponseSchema>;

/** `PUT /api/agent/vault`。1 つずつ変える。許すほうだけ、証しが要る */
export const setAgentVaultRequestSchema = z.discriminatedUnion('allowed', [
  z.strictObject({ setting: z.enum(AGENT_VAULT_SETTINGS), allowed: z.literal(false) }),
  z.strictObject({
    setting: z.enum(AGENT_VAULT_SETTINGS),
    allowed: z.literal(true),
    authKey: base64Url(32),
  }),
]);
export type SetAgentVaultRequest = z.infer<typeof setAgentVaultRequestSchema>;
