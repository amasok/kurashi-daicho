import { resendNotices } from '../contexts/identity/application/notice.ts';
import { deleteExpiredRows } from '../contexts/identity/infrastructure/cleanup.ts';
import {
  deleteExpiredWrites,
  purgeDeletedProducts,
} from '../contexts/library/infrastructure/cleanup.ts';
import { deleteOldAccounts } from './cleanup.ts';
import { createApp } from './create-app.ts';
import { identityDependencies } from './dependencies.ts';
import { logMailFailure, logUnhandledError } from './log.ts';

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(controller, env) {
    const cleanUps = [deleteExpiredRows, deleteOldAccounts, deleteExpiredWrites];
    // D1 を前の時点に戻す間は、スイッチを切って止める (docs/stage-3.md)
    if (env.LIBRARY_ENABLED === 'true') cleanUps.push(purgeDeletedProducts);
    for (const cleanUp of cleanUps) {
      try {
        await cleanUp(env.DB, controller.scheduledTime);
      } catch {
        // 例外の中身はログに出さない。残った行は次の日に消える
        logUnhandledError();
      }
    }
    if (env.IDENTITY_ENABLED !== 'true') return;
    try {
      const identity = identityDependencies(env, () => controller.scheduledTime);
      await resendNotices(identity, logMailFailure);
    } catch {
      logUnhandledError();
    }
  },
} satisfies ExportedHandler<Env>;
