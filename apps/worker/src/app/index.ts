import { deleteExpiredRows } from '../contexts/identity/infrastructure/cleanup.ts';
import { createApp } from './create-app.ts';
import { logUnhandledError } from './log.ts';

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(controller, env) {
    try {
      await deleteExpiredRows(env.DB, controller.scheduledTime);
    } catch {
      // 例外の中身はログに出さない。残った行は次の日に消える
      logUnhandledError();
    }
  },
} satisfies ExportedHandler<Env>;
