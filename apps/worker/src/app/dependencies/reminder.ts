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
import { latestChange, liveVersionOf } from '../../contexts/library/infrastructure/conditions.ts';
import type { ReminderDependencies } from '../../contexts/reminder/application/ports.ts';
import type { ReminderAccess } from '../../contexts/reminder/infrastructure/conditions.ts';
import { endpointProtector } from '../../contexts/reminder/infrastructure/endpoint-protector.ts';
import { pushQueue } from '../../contexts/reminder/infrastructure/push-queue.ts';
import { pushSender } from '../../contexts/reminder/infrastructure/push-sender.ts';
import { reminderStore } from '../../contexts/reminder/infrastructure/reminder-store.ts';
import { signalQueue } from '../../contexts/reminder/infrastructure/signal-queue.ts';
import { signalStore } from '../../contexts/reminder/infrastructure/signal-store.ts';
import { reusedSigner } from '../../contexts/reminder/infrastructure/signature-store.ts';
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
  readSignalLimits,
  readVapidSettings,
  reminderEnabled,
  todoEnabled,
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
  liveVersionOf,
};

/** reminder のポートに実装をつなぐ */
export function reminderDependencies(env: Env, now: () => number): ReminderDependencies {
  return {
    store: reminderStore(env.DB, reminderAccess, readReminderLimits(env)),
    signals: todoEnabled(env) ? signalStore(env.DB, reminderAccess, readSignalLimits(env)) : null,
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
  const signer = await sendingSigner(env, now);
  if (!signer) return undefined;
  return {
    queue: pushQueue(env.DB, reminderAccess),
    protector: endpointProtector(readEmailKeys(env).encryption),
    sender: pushSender(signer.authorize),
    keep: signer.keep,
  };
}

/** リマインダーを送るときに使うもの。鍵は、送るものがあるときにだけ読む */
export function signalSending(env: Env, now: number) {
  let keep = () => Promise.resolve();
  return {
    queue: signalQueue(env.DB, reminderAccess),
    protector: endpointProtector(readEmailKeys(env).encryption),
    async openSender() {
      const signer = await sendingSigner(env, now);
      if (!signer) return undefined;
      ({ keep } = signer);
      return pushSender(signer.authorize, undefined, 'reminder');
    },
    keep: () => keep(),
  };
}

/** 署名は、リマインダーが入の間だけ使い回す。切なら、これまでどおり 1 日 2 回だけ作る */
async function sendingSigner(env: Env, now: number) {
  if (todoEnabled(env)) {
    return reusedSigner(env.DB, readVapidSettings(env), now).catch(() => undefined);
  }
  const authorize = await signerOf(env, now);
  return authorize && { authorize, keep: () => Promise.resolve() };
}

const signerOf = (env: Env, now: number) =>
  vapidSigner(readVapidSettings(env), now).catch(() => undefined);
