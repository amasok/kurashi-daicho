import { sendReminders } from '../contexts/reminder/application/send.ts';
import { sendSignals } from '../contexts/reminder/application/signal.ts';
import { createApp } from './create-app.ts';
import { runDailyCleanUp } from './daily.ts';
import { reminderSending, signalSending } from './dependencies/reminder.ts';
import { logPushes, logPushKeysUnusable, logUnhandledError } from './log.ts';
import { readPushesPerRun, readSignalLimits, reminderEnabled, todoEnabled } from './settings.ts';
import { warmUp } from './warm-up.ts';

const app = createApp();
warmUp(app).catch(() => undefined);

// 時刻 (UTC) は `wrangler.jsonc` の Cron と合わせる。ここにない時刻に呼ばれたら、何もしない。
// Cron の刻みを増やした後で Worker だけを前の版に戻しても、片付けが何度も走らないようにするため
/** 片付ける時刻。日本の 3:23 */
const CLEAN_UP_TIME = '18:23';
/** 期限の通知を送る時刻。日本の 7:23 と 8:23 */
const REMINDER_TIMES = ['22:23', '23:23'];
/** リマインダーを送る分。選べる時刻 (15 分刻み) の 1 分後 */
const SIGNAL_MINUTES = ['01', '16', '31', '46'];

export default {
  fetch: app.fetch,
  async scheduled(controller, env) {
    const now = controller.scheduledTime;
    const time = new Date(now).toISOString().slice(11, 16);
    if (time === CLEAN_UP_TIME) await runDailyCleanUp(env, now);
    else if (REMINDER_TIMES.includes(time)) await remind(env, now);
    else if (SIGNAL_MINUTES.includes(time.slice(3))) await signal(env, now);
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
    await sending.keep();
  } catch {
    logUnhandledError();
  }
}

/** 時刻の来たリマインダーの相手の端末へ、中身のない通知を送る */
async function signal(env: Env, now: number): Promise<void> {
  if (env.IDENTITY_ENABLED !== 'true' || !todoEnabled(env)) return;
  try {
    const sending = signalSending(env, now);
    const result = await sendSignals(sending, now, readSignalLimits(env).sendsPerDay);
    if (result === undefined) return;
    if (result === 'keys-unusable') {
      logPushKeysUnusable();
      return;
    }
    logPushes(result);
    await sending.keep();
  } catch {
    logUnhandledError();
  }
}
