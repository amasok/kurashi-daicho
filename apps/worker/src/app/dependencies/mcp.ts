import type { McpDependencies } from '../../contexts/agent/application/ports.ts';
import {
  agentOpen,
  agentSessionStore,
  agentWriting,
} from '../../contexts/agent/infrastructure/session-store.ts';
import { accountAttached } from '../../contexts/identity/infrastructure/account-conditions.ts';
import { manualSource } from '../../contexts/library/infrastructure/manual-source.ts';
import { outside } from '../../contexts/library/infrastructure/outside.ts';
import { productAdder } from '../../contexts/library/infrastructure/product-adder.ts';
import { productEditor } from '../../contexts/library/infrastructure/product-editor.ts';
import { productReader } from '../../contexts/library/infrastructure/product-reader.ts';
import {
  agentWrapOf,
  personalVaultOpenable,
} from '../../contexts/vault/infrastructure/vault-store.ts';
import {
  readAgentCallLimits,
  readAgentWriteLimits,
  readLibrarySettings,
  readOwnDomains,
} from '../settings.ts';

/**
 * エージェントからの要求で使うもの。製品は library の道で読み書きし、だれができるかの条件だけを、
 * セッションからトークンに差し替える。R2 は渡さない
 */
export function mcpDependencies(env: Env, now: () => number): McpDependencies {
  // トークンの保管庫は、自分だけのものに限る
  const vaultOpenable = personalVaultOpenable;
  const standing = { accountAttached, vaultOpenable, agentWrapOf };
  const { writesPerDay } = readLibrarySettings(env);
  const source = manualSource(outside(readOwnDomains(env)));
  const writing = agentWriting(env.DB, standing, readAgentWriteLimits(env));
  return {
    sessions: agentSessionStore(env.DB, standing, readAgentCallLimits(env)),
    products: productReader(env.DB, agentOpen(standing)),
    adder: productAdder(env.DB, { ...writing('add'), vaultOpenable }, writesPerDay),
    editor: productEditor(
      env.DB,
      (action) => ({ ...writing(action), vaultOpenable }),
      writesPerDay,
    ),
    manuals: { check: async (url) => (await source.check(url))?.reason ?? null },
    now,
  };
}
