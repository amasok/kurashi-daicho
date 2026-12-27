import { deleteExpiredHouseholdRows } from '../contexts/household/infrastructure/cleanup.ts';
import { resendNotices } from '../contexts/identity/application/notice.ts';
import { deleteExpiredRows } from '../contexts/identity/infrastructure/cleanup.ts';
import {
  deleteExpiredWrites,
  purgeDeletedProducts,
} from '../contexts/library/infrastructure/cleanup.ts';
import {
  auditBucket,
  deleteFiles,
  expireFiles,
} from '../contexts/library/infrastructure/file-cleanup.ts';
import { fileBucket } from '../contexts/library/infrastructure/r2.ts';
import { sendReminders } from '../contexts/reminder/application/send.ts';
import { deleteUnwantedReminders } from '../contexts/reminder/infrastructure/cleanup.ts';
import { deleteOldAccounts, deleteOldTokens } from './cleanup.ts';
import { createApp } from './create-app.ts';
import { identityDependencies } from './dependencies/identity.ts';
import { reminderAccess, reminderSending } from './dependencies/reminder.ts';
import {
  logCleanUpFailure,
  logMailFailure,
  logPushes,
  logPushKeysUnusable,
  logUncountedFile,
  logUnhandledError,
} from './log.ts';
import { readFileSettings, readPushesPerRun, reminderEnabled } from './settings.ts';
import { warmUp } from './warm-up.ts';

const app = createApp();
warmUp(app).catch(() => undefined);

/** 通知を送る時刻 (UTC)。日本の 7:23 と 8:23。ほかの時刻は片付け。`wrangler.jsonc` の Cron と合わせる */
const REMINDER_TIMES = ['22:23', '23:23'];
const isReminderTime = (time: number) =>
  REMINDER_TIMES.includes(new Date(time).toISOString().slice(11, 16));

export default {
  fetch: app.fetch,
  async scheduled(controller, env) {
    const { DB } = env;
    const now = controller.scheduledTime;
    if (isReminderTime(now)) return remind(env, now);
    // 片付けが CPU の上限で止まっても届くように、先に送る
    if (env.IDENTITY_ENABLED === 'true') {
      try {
        const identity = identityDependencies(env, () => now);
        await resendNotices(identity, logMailFailure);
      } catch {
        logUnhandledError();
      }
    }
    const cleanUps: (() => Promise<void>)[] = [
      () => deleteExpiredRows(DB, now),
      () => deleteOldAccounts(DB, now, logCleanUpFailure),
      () => deleteOldTokens(DB, now),
      () => deleteExpiredWrites(DB, now),
      () => deleteExpiredHouseholdRows(DB, now),
      () => deleteUnwantedReminders(DB, reminderAccess, now),
    ];
    // D1 を前の時点に戻す間は、スイッチを切って止める。R2 も呼ばない (docs/stage-3.md)
    if (env.LIBRARY_ENABLED === 'true') {
      cleanUps.push(
        () => purgeDeletedProducts(DB, now, logCleanUpFailure),
        () => expireFiles(DB, now),
        async () => {
          if (await deleteFiles(DB, fileBucket(env), readFileSettings(env), now)) {
            logCleanUpFailure();
          }
        },
        async () => {
          const uncounted = await auditBucket(DB, fileBucket(env), readFileSettings(env), now);
          if (uncounted) logUncountedFile();
        },
      );
    }
    for (const cleanUp of cleanUps) {
      try {
        await cleanUp();
      } catch {
        // 例外の中身はログに出さない。残った行は次の日に消える
        logUnhandledError();
      }
    }
  },
} satisfies ExportedHandler<Env>;

/** 期限の近い人の端末へ、中身のない通知を送る */
async function remind(env: Env, now: number): Promise<void> {
  if (env.IDENTITY_ENABLED !== 'true' || !reminderEnabled(env)) return;
  try {
    const sending = await reminderSending(env, now);
    // 1 台にも送らず、失敗にも数えない。数えると、鍵を置き忘れている間に宛先が消える
    if (!sending) {
      logPushKeysUnusable();
      return;
    }
    logPushes(await sendReminders(sending, now, readPushesPerRun(env, REMINDER_TIMES.length)));
  } catch {
    logUnhandledError();
  }
}
