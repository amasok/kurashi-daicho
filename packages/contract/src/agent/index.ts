import {
  AGENT_ASSET_SCOPES,
  AGENT_IDLE_DAYS,
  AGENT_PAUSES,
  AGENT_VAULT_SETTINGS,
  isCountry,
  MAX_AGENT_COUNTRIES,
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

/** 資産を見せる範囲 */
const assetScopeSchema = z.enum(AGENT_ASSET_SCOPES);

/** いつもの国にできる、2 文字の符号 */
const countrySchema = z.string().refine(isCountry);
/** 使われた国。分からないもの (`XX`) と Tor (`T1`) も入る */
const placeSchema = z.string().regex(/^[A-Z][A-Z0-9]$/);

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
    /** 1 つ前の画面は送らない。null は、選んでいないので見せない */
    assetScope: assetScopeSchema.nullable().default(null),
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
      /** 資産を見せる範囲。持ち主がまだ選んでいなければ null。1 つ前の Worker は返さない */
      assetScope: assetScopeSchema.nullable().optional(),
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
      /** 使える国のこと。1 つ前の Worker は返さない */
      places: z
        .object({
          /** どの国からでも使える */
          anywhere: z.boolean(),
          /** いつもの国。まだ覚えていなければ null */
          countries: z.array(countrySchema).max(MAX_AGENT_COUNTRIES).nullable(),
          /** 断った国と、その日のはじめの日時。新しい順。いまは使える国は入れない */
          blocked: z.array(z.object({ country: placeSchema, at: timestampSchema })),
        })
        .optional(),
    }),
  ),
});
export type ListAgentTokensResponse = z.infer<typeof listAgentTokensResponseSchema>;

/** `GET /api/agent/tokens/:id/uses`。日ごとの、使った場所と回数。新しい日が先 */
export const agentUsesResponseSchema = z.object({
  uses: z.array(
    z.object({
      /** 日本の日付 */
      day: z.iso.date(),
      /** null は、1 日に残せる数を超えた分をまとめた「そのほか」 */
      place: z
        .object({
          country: placeSchema,
          /** ネットワークの番号。分からなければ 0 */
          asn: z.int().nonnegative(),
          /** ネットワークの名前。分からなければ空 */
          network: z.string(),
          /** 残っている前の記録に、同じ国とネットワークがなかった */
          isNew: z.boolean(),
        })
        .nullable(),
      reads: z.int().nonnegative(),
      writes: z.int().nonnegative(),
      deletes: z.int().nonnegative(),
      lastAt: timestampSchema,
    }),
  ),
});
export type AgentUsesResponse = z.infer<typeof agentUsesResponseSchema>;

/** `PUT /api/agent/tokens/:id`。再開・止まるまでを長くする・資産を見せる範囲を広げる・使える国を増やすのは、証しが要る */
export const changeAgentTokenRequestSchema = z.discriminatedUnion('change', [
  z.strictObject({ change: z.literal('pause') }),
  z.strictObject({ change: z.literal('resume'), authKey: base64Url(32) }),
  z.strictObject({
    change: z.literal('idle'),
    idleDays: idleDaysSchema,
    authKey: base64Url(32).optional(),
  }),
  z.strictObject({
    change: z.literal('assets'),
    scope: assetScopeSchema,
    authKey: base64Url(32).optional(),
  }),
  z.strictObject({
    change: z.literal('allow-country'),
    country: countrySchema,
    authKey: base64Url(32),
  }),
  z.strictObject({ change: z.literal('anywhere'), authKey: base64Url(32) }),
  z.strictObject({ change: z.literal('forbid-country'), country: countrySchema }),
  z.strictObject({ change: z.literal('usual-countries') }),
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
