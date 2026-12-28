import type { SQL } from 'drizzle-orm';
import type { AgentSession, McpDependencies } from '../../contexts/agent/application/ports.ts';
import {
  agentOpen,
  agentSessionStore,
  agentWriting,
} from '../../contexts/agent/infrastructure/session-store.ts';
import {
  agentMemberOf,
  agentWritesLeft,
  householdNameOf,
  noteAgentWrite,
} from '../../contexts/household/infrastructure/agent-access.ts';
import { editorOf, memberOf } from '../../contexts/household/infrastructure/conditions.ts';
import { accountAttached } from '../../contexts/identity/infrastructure/account-conditions.ts';
import { manualSource } from '../../contexts/library/infrastructure/manual-source.ts';
import { outside } from '../../contexts/library/infrastructure/outside.ts';
import { productAdder } from '../../contexts/library/infrastructure/product-adder.ts';
import { productEditor } from '../../contexts/library/infrastructure/product-editor.ts';
import { productReader } from '../../contexts/library/infrastructure/product-reader.ts';
import { reminderReader } from '../../contexts/library/infrastructure/reminder-reader.ts';
import { signalsIn } from '../../contexts/reminder/infrastructure/conditions.ts';
import {
  agentCompleter,
  recordSignals,
} from '../../contexts/reminder/infrastructure/signal-store.ts';
import {
  agentSettingOf,
  agentVaultOpenable,
  sharedVaultsHeldBy,
} from '../../contexts/vault/infrastructure/agent-access.ts';
import {
  agentWrapOf,
  personalVaultOpenable,
  previousKeysOf,
  vaultOpenable,
  vaultWritable,
} from '../../contexts/vault/infrastructure/vault-store.ts';
import {
  readAgentCallLimits,
  readAgentSharedWriteLimit,
  readAgentWriteLimits,
  readLibrarySettings,
  readOwnDomains,
  readSignalLimits,
  todoEnabled,
} from '../settings.ts';

/**
 * エージェントからの要求で使うもの。製品は library の道で読み書きし、だれができるかの条件だけを、
 * セッションからトークンに差し替える。R2 は渡さない
 */
export function mcpDependencies(env: Env, now: () => number): McpDependencies {
  const vault = {
    vaultOpenable: vaultOpenable(memberOf),
    vaultWritable: vaultWritable(editorOf),
  };
  const standing = {
    accountAttached,
    homeOpenable: personalVaultOpenable,
    // エージェントに使わせるかの設定も、読む文と書く文のすべてで確かめる
    vaultOpenable: agentVaultOpenable(agentMemberOf(accountAttached)),
    agentWrapOf,
    sharedVaultsHeldBy,
  };
  const columns = {
    previousKeysOf,
    showsPeople: (vaultId: SQL) => agentSettingOf('people', vaultId),
    vaultWritable: vault.vaultWritable,
    nameOf: householdNameOf,
  };
  const { writesPerDay } = readLibrarySettings(env);
  const sharedWritesPerDay = readAgentSharedWriteLimit(env);
  const signalLimits = readSignalLimits(env);
  const signals = recordSignals(env.DB, signalLimits.writesPerDay);
  const source = manualSource(outside(readOwnDomains(env)));
  const writing = agentWriting(env.DB, standing, readAgentWriteLimits(env), {
    writesLeft: (at) => agentWritesLeft(sharedWritesPerDay, at),
    note: noteAgentWrite,
  });
  return {
    sessions: agentSessionStore(env.DB, standing, columns, readAgentCallLimits(env)),
    products: productReader(env.DB, agentOpen(standing)),
    adder: productAdder(env.DB, { ...writing('add'), ...vault }, writesPerDay, signals),
    editor: productEditor(
      env.DB,
      (action) => ({ ...writing(action), ...vault }),
      writesPerDay,
      signals,
    ),
    manuals: { check: async (url) => (await source.check(url))?.reason ?? null },
    reminders: todoEnabled(env)
      ? {
          ...reminderReader(env.DB, agentOpen(standing), signalsIn),
          complete: agentCompleter<AgentSession>(
            env.DB,
            {
              open: agentOpen(standing),
              // 知らせは残さないので、書く人の知らせも要らない
              writable: (session) => writing('add').writable({ ...session, notice: undefined }),
              vaultWritable: vault.vaultWritable,
            },
            signalLimits,
          ),
        }
      : null,
    now,
  };
}
