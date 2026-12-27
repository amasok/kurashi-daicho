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
import { deleteOldAccounts, deleteOldTokens } from './cleanup.ts';
import { createApp } from './create-app.ts';
import { identityDependencies } from './dependencies/identity.ts';
import { logMailFailure, logUncountedFile, logUnhandledError } from './log.ts';
import { readFileSettings } from './settings.ts';
import { warmUp } from './warm-up.ts';

const app = createApp();
warmUp(app).catch(() => undefined);

export default {
  fetch: app.fetch,
  async scheduled(controller, env) {
    const { DB } = env;
    const now = controller.scheduledTime;
    const cleanUps: (() => Promise<void>)[] = [
      () => deleteExpiredRows(DB, now),
      () => deleteOldAccounts(DB, now),
      () => deleteOldTokens(DB, now),
      () => deleteExpiredWrites(DB, now),
      () => deleteExpiredHouseholdRows(DB, now),
    ];
    // D1 を前の時点に戻す間は、スイッチを切って止める。R2 も呼ばない (docs/stage-3.md)
    if (env.LIBRARY_ENABLED === 'true') {
      cleanUps.push(
        () => purgeDeletedProducts(DB, now),
        () => expireFiles(DB, now),
        () => deleteFiles(DB, fileBucket(env), readFileSettings(env), now),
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
    if (env.IDENTITY_ENABLED !== 'true') return;
    try {
      const identity = identityDependencies(env, () => now);
      await resendNotices(identity, logMailFailure);
    } catch {
      logUnhandledError();
    }
  },
} satisfies ExportedHandler<Env>;
