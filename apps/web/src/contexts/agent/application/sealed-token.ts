import {
  type AccountKey,
  type AuthKey,
  decryptRecord,
  deriveAgentTokenLookup,
  deriveAuthKey,
  encryptRecord,
  formatAgentToken,
  generateAgentToken,
  importVaultKey,
  type RecordContext,
  recordKeyFromVaultKey,
  wrappingKeyFromAgentToken,
  wrapSecret,
} from '@torisetsu/crypto';
import {
  type AgentAssetScope,
  type AgentIdleDays,
  type AgentPermissions,
  MAX_AGENT_NAME_LENGTH,
} from '@torisetsu/domain/agent';
import { type OpenedVault, type VaultKeyWrap, withPersonalVaultKey } from '../../vault/index.ts';
import type { NewAgentToken, SharedVaultKey, StoredAgent } from './ports.ts';

/** 画面で入れるもの */
export interface AgentInput extends AgentPermissions {
  readonly name: string;
  /** 一緒に使う、共有の保管庫の ID */
  readonly shared: readonly string[];
  /** 何日使わなかったら止めるか */
  readonly idleDays: AgentIdleDays;
  /** 資産を見せる範囲 */
  readonly assetScope: AgentAssetScope;
}

/** 前後の空白を除いた名前。空か、長すぎれば null */
export function parseAgentName(input: string): string | null {
  const name = input.trim();
  return name !== '' && name.length <= MAX_AGENT_NAME_LENGTH && name.isWellFormed() ? name : null;
}

/** 作ったトークン。結果が分かるまで、文字列も、送るものも、変えずに持つ */
export interface MadeToken {
  readonly input: AgentInput;
  /** エージェントに渡す文字列。メモリだけに置き、サーバーには送らない */
  readonly text: string;
  readonly request: NewAgentToken;
  /** 使い終わったら、受け取った側が消す */
  readonly authKey: AuthKey;
}

/** @param accountKey 使い終わったら、呼び出し側が消す。`sharedKeys` の鍵も同じ */
export async function makeToken(
  accountId: string,
  accountKey: AccountKey,
  wraps: readonly VaultKeyWrap[],
  sharedKeys: readonly SharedVaultKey[],
  input: AgentInput,
): Promise<MadeToken> {
  const token = generateAgentToken();
  try {
    const id = crypto.randomUUID();
    const wrappingKey = await wrappingKeyFromAgentToken(token);
    const sealed = await withPersonalVaultKey(accountId, accountKey, wraps, async (vault) => {
      const { id: vaultId, keyVersion, key } = vault;
      const context = { account: accountId, target: vaultId, version: keyVersion };
      const recordKey = await recordKeyFromVaultKey(await importVaultKey(key));
      const name = new TextEncoder().encode(input.name);
      return {
        vaultId,
        keyVersion,
        keyWrap: await wrapSecret(wrappingKey, context, key),
        name: await encryptRecord(recordKey, nameContext({ id, vaultId, keyVersion }), name),
      };
    });
    const shared = await Promise.all(
      sharedKeys.map(async ({ id: vaultId, keyVersion, key }) => {
        const context = { account: accountId, target: vaultId, version: keyVersion };
        return { vaultId, keyVersion, keyWrap: await wrapSecret(wrappingKey, context, key) };
      }),
    );
    const { canAdd, canDelete, idleDays, assetScope } = input;
    const lookup = await deriveAgentTokenLookup(token);
    return {
      input,
      text: formatAgentToken(token),
      request: { id, ...sealed, lookup, canAdd, canDelete, shared, idleDays, assetScope },
      authKey: await deriveAuthKey(accountKey),
    };
  } finally {
    token.fill(0);
  }
}

/** 名前を開く。鍵の版が変わったものなど、開けなければ null */
export async function openName(
  agent: StoredAgent,
  vaults: readonly OpenedVault[],
): Promise<string | null> {
  const vault = vaults.find(
    ({ id, keyVersion }) => id === agent.vaultId && keyVersion === agent.keyVersion,
  );
  if (!vault) return null;
  try {
    const name = await decryptRecord(
      await recordKeyFromVaultKey(vault.key),
      nameContext(agent),
      agent.name,
    );
    return new TextDecoder('utf-8', { fatal: true }).decode(name);
  } catch {
    return null;
  }
}

/** 名前は、記録と同じ形で暗号化する。後から変えないので、版はいつも 1 */
const nameContext = ({
  id,
  vaultId,
  keyVersion,
}: Pick<StoredAgent, 'id' | 'vaultId' | 'keyVersion'>): RecordContext => ({
  vault: vaultId,
  keyVersion,
  type: 'agent-token',
  id,
  version: 1,
});
