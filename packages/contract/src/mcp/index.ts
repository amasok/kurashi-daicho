import * as z from 'zod';
import { idWithError } from '../encoding/index.ts';

// MCP (Model Context Protocol) の、受け取るものの形。画面は使わない

/** 新しい版が、要求ごとに `params._meta` に入れるもの */
export const META = {
  version: 'io.modelcontextprotocol/protocolVersion',
  clientInfo: 'io.modelcontextprotocol/clientInfo',
  capabilities: 'io.modelcontextprotocol/clientCapabilities',
  serverInfo: 'io.modelcontextprotocol/serverInfo',
} as const;

const clientInfoSchema = z.looseObject({ name: z.string(), version: z.string() });

/** 要求か通知。通知には `id` がない */
export const rpcMessageSchema = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.int()]).optional(),
  method: z.string(),
  params: z.looseObject({ _meta: z.looseObject({}).optional() }).optional(),
});

export const envelopeSchema = z.looseObject({
  [META.version]: z.string(),
  [META.capabilities]: z.looseObject({}),
  [META.clientInfo]: clientInfoSchema.optional(),
});

export const initializeParamsSchema = z.looseObject({
  protocolVersion: z.string(),
  capabilities: z.looseObject({}),
  clientInfo: clientInfoSchema,
});

export const listToolsParamsSchema = z.looseObject({ cursor: z.string().optional() });

export const callToolParamsSchema = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

// 道具の引数。間違いの文はエージェントに返すので、直し方を書き、渡された値は入れない

const QUERY = 'query は 200 文字までの文字列にしてください';
const DAYS = 'expiresWithinDays は 0 から 36500 までの整数にしてください';
const CURSOR = 'cursor は、前の結果にある文字列をそのまま渡してください';
const ID = 'id は、find_products が返した id を渡してください';

export const findProductsArgumentsSchema = z.strictObject(
  {
    query: z
      .string(QUERY)
      .max(200, QUERY)
      .optional()
      .describe(
        '探す言葉。空白で区切ると、すべてを含むものだけを返す。名前・呼び名・メーカー・型番・メモから、全角と半角、大文字と小文字、ひらがなとカタカナ、ハイフンの有無を区別せずに探す',
      ),
    expiresWithinDays: z
      .int(DAYS)
      .min(0, DAYS)
      .max(36_500, DAYS)
      .optional()
      .describe('保証が、今日からこの日数以内に切れるものだけを返す。もう切れたものは入らない'),
    waitingForManual: z
      .boolean('waitingForManual は true か false にしてください')
      .optional()
      .describe('true なら、説明書がまだ付いていないものだけを返す'),
    cursor: z
      .string(CURSOR)
      .max(400, CURSOR)
      .optional()
      .describe('続きを読むとき、前の結果の cursor を渡す。ほかの引数は前と同じにする'),
  },
  '使える引数は query・expiresWithinDays・waitingForManual・cursor だけです',
);

export const getProductArgumentsSchema = z.strictObject(
  { id: idWithError(ID).describe('製品の ID。find_products が返した id') },
  '使える引数は id だけです',
);
