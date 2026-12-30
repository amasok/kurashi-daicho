import { type AgentToken, decryptRecord } from '@torisetsu/crypto';
import { shownHouseholdName } from '@torisetsu/domain/household';
import { fromBase64Url } from './encoding.ts';
import type { AgentSession, CountedCall, SharedVault, ToolDependencies } from './ports.ts';
import { enterWithoutVault, openRecordKey } from './session.ts';

const HOME_NAME = '自分だけの保管庫';
/** 名前を開けない保管庫の、代わりの名前 */
const UNKNOWN_NAME = '共有の保管庫';

/** いま使える保管庫と、それぞれでできること。使えないものは、選んだものでも返さない */
export async function listVaults(
  { sessions, now }: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
) {
  const at = now();
  const session = await enterWithoutVault(sessions, uncounted, at);
  if ('refusal' in session) return session;
  const { home, shared } = await sessions.vaults(session, at);
  // 数えた後に止められたのなら、空の一覧を、使えるものがないという答えにしない
  if (!home && shared.length === 0) {
    const refusal = await sessions.whyClosed(session, at);
    if (refusal === 'unauthenticated') return { refusal } as const;
  }
  const { canAdd, canDelete } = session;
  const permitted = (canWrite: boolean) => ({
    canAdd: canAdd && canWrite,
    canDelete: canDelete && canWrite,
  });
  const listed = await Promise.all(
    shared.map(async (vault) => ({
      id: vault.vaultId,
      name: await nameOf(vault, session, token),
      shared: true,
      ...permitted(vault.canWrite),
    })),
  );
  const own = { id: session.vaultId, name: HOME_NAME, shared: false, ...permitted(true) };
  return { vaults: [...(home ? [own] : []), ...listed] };
}

/** 鍵を入れ替えると、名前も書き直すので、いまの版で開けるはず */
async function nameOf(
  vault: SharedVault,
  session: CountedCall,
  token: AgentToken,
): Promise<string> {
  const { vaultId: id, name } = vault;
  if (name.keyVersion !== vault.keyVersion) return UNKNOWN_NAME;
  try {
    const context = {
      ...{ vault: id, keyVersion: name.keyVersion },
      ...{ type: 'household', id, version: name.version },
    };
    const key = await openRecordKey(session, vault, token);
    const plaintext = await decryptRecord(key, context, fromBase64Url(name.content));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
    plaintext.fill(0);
    return shownHouseholdName(text) || UNKNOWN_NAME;
  } catch {
    return UNKNOWN_NAME;
  }
}
