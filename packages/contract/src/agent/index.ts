import { MAX_AGENT_NAME_LENGTH } from '@torisetsu/domain/agent';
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
export const createAgentTokenRequestSchema = z.strictObject({
  ...tokenShape,
  authKey: base64Url(32),
  /** トークンから導いた、探すための値。トークンは送らない */
  lookup: base64Url(32),
  /** トークンから導いた鍵で包んだ VK */
  keyWrap: wrappedKeySchema,
});
export type CreateAgentTokenRequest = z.infer<typeof createAgentTokenRequestSchema>;

/** いま使えるもの。新しい順 */
export const listAgentTokensResponseSchema = z.strictObject({
  /** 新しく作れるか。機能を止めている間も、一覧と止めることはできる */
  creatable: z.boolean(),
  tokens: z.array(
    z.strictObject({
      ...tokenShape,
      createdAt: timestampSchema,
      expiresAt: timestampSchema,
      /** 最後に使った日 (UTC)。まだ使っていなければ null */
      lastUsedOn: z.iso.date().nullable(),
    }),
  ),
});
export type ListAgentTokensResponse = z.infer<typeof listAgentTokensResponseSchema>;
