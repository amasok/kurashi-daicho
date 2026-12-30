import { currentSignalsResponseSchema } from '@torisetsu/contract/reminder';
import { REMINDER_ROUTES, urlOf } from '@torisetsu/contract/routes';
import { composeNotice } from './compose.ts';
import { readCopy, readOpenDevice } from './rows.ts';

// ビルドが 1 つにまとめて sw.js に入れる (vite.config.ts)。public/push.js が、通知を受けたときに呼ぶ

const ASK_TIMEOUT = 3_000;

async function ask() {
  const response = await fetch(urlOf(REMINDER_ROUTES.signals, {}, { now: 1 }), {
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
    signal: AbortSignal.timeout(ASK_TIMEOUT),
  });
  if (!response.ok) throw new Error('いまの合図を聞けない');
  return currentSignalsResponseSchema.parse(await response.json());
}

Object.assign(self, {
  composeNotice: () =>
    composeNotice({ device: () => readOpenDevice(Date.now()), ask, copy: readCopy, now: Date.now }),
});
