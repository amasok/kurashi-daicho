import type { SQL } from 'drizzle-orm';
import type {
  AgentPlace,
  AgentSession,
  McpDependencies,
} from '../../contexts/agent/application/ports.ts';
import {
  agentOpen,
  agentSessionStore,
  agentWriting,
  askedOpen,
  askedWriting,
  mayAdd,
} from '../../contexts/agent/infrastructure/session-store.ts';
import { agentUseLog } from '../../contexts/agent/infrastructure/use-store.ts';
import {
  agentMemberOf,
  agentWritesLeft,
  householdNameOf,
  noteAgentWrite,
} from '../../contexts/household/infrastructure/agent-access.ts';
import { editorOf, memberOf } from '../../contexts/household/infrastructure/conditions.ts';
import { accountAttached } from '../../contexts/identity/infrastructure/account-conditions.ts';
import {
  operatorAccount,
  operatorValuesOf,
} from '../../contexts/identity/infrastructure/allowed-people.ts';
import { emailLookupHmac } from '../../contexts/identity/infrastructure/email-protector.ts';
import { recordNotice } from '../../contexts/identity/infrastructure/key-change.ts';
import { manualSource } from '../../contexts/library/infrastructure/manual-source.ts';
import { outside } from '../../contexts/library/infrastructure/outside.ts';
import { productAdder } from '../../contexts/library/infrastructure/product-adder.ts';
import { productEditor } from '../../contexts/library/infrastructure/product-editor.ts';
import { productReader } from '../../contexts/library/infrastructure/product-reader.ts';
import { reminderReader } from '../../contexts/library/infrastructure/reminder-reader.ts';
import { rateReader } from '../../contexts/rates/infrastructure/rate-reader.ts';
import { signalsIn } from '../../contexts/reminder/infrastructure/conditions.ts';
import {
  agentCompleter,
  recordSignals,
  signalValues,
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
  readAgentSharedWriteLimits,
  readAgentWriteLimits,
  readAllowlist,
  readEmailKeys,
  readLibrarySettings,
  readOwnDomains,
  readSignalLimits,
  todoEnabled,
} from '../settings.ts';
import { inPlace } from '../../shared/statements.ts';

const vault = { vaultOpenable: vaultOpenable(memberOf), vaultWritable: vaultWritable(editorOf) };
const standing = {
  ...{ accountAttached, operatorAccount, homeOpenable: personalVaultOpenable },
  // エージェントに使わせるかの設定も、読む文と書く文のすべてで確かめる
  vaultOpenable: agentVaultOpenable(agentMemberOf(accountAttached)),
  ...{ agentWrapOf, sharedVaultsHeldBy },
};
const open = agentOpen(standing);
const writing = agentWriting(standing, vault, {
  writesLeft: agentWritesLeft,
  note: noteAgentWrite,
});

// 使い回す文。要求の値も、要求ごとに変わる設定も、ここには渡さない
const sessions = agentSessionStore(standing, {
  previousKeysOf,
  showsPeople: (vaultId: SQL) => agentSettingOf('people', vaultId),
  vaultWritable: vault.vaultWritable,
  nameOf: householdNameOf,
});
const products = productReader(open);
const reminders = reminderReader(open, signalsIn);
const adder = productAdder(writing, recordSignals);
const editor = productEditor(writing, recordSignals);

/**
 * エージェントからの要求で使うもの。製品は library の道で読み書きし、だれができるかの条件だけを、
 * セッションからトークンに差し替える。R2 は渡さない
 * @param place 要求が来た場所
 */
export function mcpDependencies(env: Env, now: () => number, place: AgentPlace): McpDependencies {
  const { DB: d1 } = env;
  const { country } = place;
  const { lookup } = readEmailKeys(env);
  const { writesPerDay } = readLibrarySettings(env);
  const signalLimits = readSignalLimits(env);
  const source = manualSource(outside(readOwnDomains(env)));
  const asked = askedOpen(country);
  const askedFor = askedWriting(
    ...([country, readAgentWriteLimits(env), readAgentSharedWriteLimits(env)] as const),
  );
  const request = { d1, writesPerDay, signalValues: signalValues(signalLimits.writesPerDay) };
  const openNow = (session: AgentSession, at: number) => {
    const { shape, values } = asked(session, at);
    return open(inPlace(values), shape);
  };
  return {
    sessions: sessions({
      ...{ d1, country, limits: readAgentCallLimits(env) },
      operators: () =>
        operatorValuesOf(readAllowlist(env), (email) => emailLookupHmac(lookup, email)),
    }),
    uses: agentUseLog(d1, place, recordNotice),
    products: products(d1, asked),
    adder: adder(request, askedFor('add')),
    editor: editor(request, askedFor),
    manuals: { check: async (url) => (await source.check(url))?.reason ?? null },
    rates: rateReader(d1),
    reminders: todoEnabled(env)
      ? {
          ...reminders(d1, asked),
          complete: agentCompleter<AgentSession>(
            d1,
            { open: openNow, writable: mayAdd, vaultWritable: vault.vaultWritable },
            signalLimits,
          ),
        }
      : null,
    now,
  };
}
