import { deleteOldUses } from '../contexts/agent/infrastructure/use-store.ts';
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
import { takeDailyRate } from '../contexts/rates/application/daily-rate.ts';
import { ecbRates } from '../contexts/rates/infrastructure/ecb.ts';
import { rateStore } from '../contexts/rates/infrastructure/rate-store.ts';
import {
  deleteUnwantedReminders,
  deleteUnwantedSignals,
} from '../contexts/reminder/infrastructure/cleanup.ts';
import { deleteOldAccounts, deleteOldTokens } from './cleanup.ts';
import { identityDependencies } from './dependencies/identity.ts';
import { reminderAccess } from './dependencies/reminder.ts';
import {
  logCleanUpFailure,
  logMailFailure,
  logRateRefused,
  logUncountedFile,
  logUnhandledError,
} from './log.ts';
import { readFileSettings } from './settings.ts';

/** 1 日 1 回の片付け。送れなかった知らせを送り直し、期限の切れたものを消し、ドル円を取る */
export async function runDailyCleanUp(env: Env, now: number): Promise<void> {
  const { DB } = env;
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
    () => identityDependencies(env, () => now).allowedPeople.tidyWaiting(now),
    () => deleteOldAccounts(DB, now, logCleanUpFailure),
    () => deleteOldTokens(DB, now),
    () => deleteOldUses(DB, now),
    () => deleteExpiredWrites(DB, now),
    () => deleteExpiredHouseholdRows(DB, now),
    () => deleteUnwantedReminders(DB, reminderAccess, now),
    () => deleteUnwantedSignals(DB, reminderAccess, now),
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
      // 外の返事を待つので、片付けが済んだ最後にする
      async () => {
        if ((await takeDailyRate(ecbRates(), rateStore(DB), now)) === 'refused') logRateRefused();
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
}
