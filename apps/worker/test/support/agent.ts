// エージェントのトークンのテストの道具。名前は架空のもの
import {
  type CreateAgentTokenRequest,
  listAgentTokensResponseSchema,
} from '@torisetsu/contract/agent';
import {
  type AgentToken,
  deriveAgentTokenLookup,
  encryptRecord,
  formatAgentToken,
  generateAgentToken,
  importVaultKey,
  recordKeyFromVaultKey,
  wrappingKeyFromAgentToken,
  wrapSecret,
} from '@torisetsu/crypto';
import { type Account, base64Url, type Browser, ORIGIN } from './client.ts';

export const TOKENS = '/api/agent/tokens';
export const NAME = '架空のお手伝いさん';

export interface MadeToken {
  readonly token: AgentToken;
  readonly text: string;
  readonly body: CreateAgentTokenRequest;
}

/** 端末でトークンを作り、要求を組み立てる */
export async function newToken(
  { vaultKey, request }: Account,
  overrides: Partial<CreateAgentTokenRequest> = {},
): Promise<MadeToken> {
  const token = generateAgentToken();
  const [id, vaultId] = [crypto.randomUUID(), request.vault.id];
  const key = await recordKeyFromVaultKey(await importVaultKey(vaultKey));
  const context = { vault: vaultId, keyVersion: 1, type: 'agent-token', id, version: 1 };
  const wrapContext = { account: request.accountId, target: vaultId, version: 1 };
  return {
    token,
    text: formatAgentToken(token),
    body: {
      id,
      name: base64Url(await encryptRecord(key, context, new TextEncoder().encode(NAME))),
      vaultId,
      keyVersion: 1,
      canAdd: true,
      canDelete: false,
      // 道具のテストの多くが資産を使うので、すべて見せる。範囲は agent-asset-scope.test.ts で確かめる
      assetScope: 'all',
      authKey: request.authKey,
      lookup: base64Url(await deriveAgentTokenLookup(token)),
      keyWrap: base64Url(
        await wrapSecret(await wrappingKeyFromAgentToken(token), wrapContext, vaultKey),
      ),
      ...overrides,
    },
  };
}

export const stopToken = (browser: Browser, id: string) =>
  browser.send(`${TOKENS}/${id}`, {
    method: 'DELETE',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: '{}',
  });

export const changeToken = (browser: Browser, id: string, change: object) =>
  browser.send(`${TOKENS}/${id}`, {
    method: 'PUT',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });

export const listTokens = async (browser: Browser) =>
  listAgentTokensResponseSchema.parse(await (await browser.get(TOKENS)).json());

export const idsOf = async (browser: Browser) =>
  (await listTokens(browser)).tokens.map(({ id }) => id);
