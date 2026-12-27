import {
  membersOf,
  editorOf,
  memberOf,
  vaultsJoinedBy,
} from '../../contexts/household/infrastructure/conditions.ts';
import {
  accountAttached,
  LIVE_DEVICES,
  sessionConditions,
} from '../../contexts/identity/infrastructure/account-conditions.ts';
import { latestChange } from '../../contexts/library/infrastructure/conditions.ts';
import type { ReminderDependencies } from '../../contexts/reminder/application/ports.ts';
import type { ReminderAccess } from '../../contexts/reminder/infrastructure/conditions.ts';
import { endpointProtector } from '../../contexts/reminder/infrastructure/endpoint-protector.ts';
import { pushQueue } from '../../contexts/reminder/infrastructure/push-queue.ts';
import { pushSender } from '../../contexts/reminder/infrastructure/push-sender.ts';
import { reminderStore } from '../../contexts/reminder/infrastructure/reminder-store.ts';
import { vapidSigner } from '../../contexts/reminder/infrastructure/vapid.ts';
import {
  openableVaults,
  vaultOpenable,
  vaultWritable,
} from '../../contexts/vault/infrastructure/vault-store.ts';
import {
  readEmailKeys,
  readLibrarySettings,
  readReminderLimits,
  readVapidSettings,
  reminderEnabled,
} from '../settings.ts';

/** だれがどの保管庫の通知を受けるかの条件。identity・vault・household・library が組み立てる */
export const reminderAccess: ReminderAccess = {
  ...sessionConditions,
  accountAttached,
  liveDevices: LIVE_DEVICES,
  vaultOpenable: vaultOpenable(memberOf),
  vaultWritable: vaultWritable(editorOf),
  openableVaults: openableVaults(vaultsJoinedBy),
  membersOf,
  latestChange,
};

/** reminder のポートに実装をつなぐ */
export function reminderDependencies(env: Env, now: () => number): ReminderDependencies {
  return {
    store: reminderStore(env.DB, reminderAccess, readReminderLimits(env)),
    protector: endpointProtector(readEmailKeys(env).encryption),
    async publicKey() {
      if (!reminderEnabled(env)) return null;
      const settings = readVapidSettings(env);
      return (await signerOf(env, now())) ? settings.publicKey : null;
    },
    generation: readLibrarySettings(env).generation,
    now,
  };
}

/** 送るときに使うもの。鍵がないか、組になっていなければ undefined */
export async function reminderSending(env: Env, now: number) {
  const signer = await signerOf(env, now);
  if (!signer) return undefined;
  return {
    queue: pushQueue(env.DB, reminderAccess),
    protector: endpointProtector(readEmailKeys(env).encryption),
    sender: pushSender(signer),
  };
}

const signerOf = (env: Env, now: number) =>
  vapidSigner(readVapidSettings(env), now).catch(() => undefined);
