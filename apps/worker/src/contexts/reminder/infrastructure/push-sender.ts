// 通知のサービスへ送るのは、このファイルだけにする (docs/stage-7.md の「決まった宛先にしか送らない」)。
// eslint.config.js でも確かめる。宛先と署名は、例外にもログにも出さない
import { isPushEndpoint } from '@torisetsu/domain/reminder';
import type { PushOutcome, PushSender } from '../application/ports.ts';
import type { VapidSigner } from './vapid.ts';

const TIMEOUT = 5_000;
const HEADERS = {
  deadline: {
    // 12 時間のうちに届かなければ、捨ててもらう
    TTL: '43200',
    Urgency: 'normal',
    // 届く前の古いものと置き換わる
    Topic: 'deadline',
  },
  // 古いものが、何時間も後に届かないようにする
  reminder: { TTL: '3600', Urgency: 'high', Topic: 'reminder' },
};

/**
 * @param request テストで替える
 * @param topic 期限の通知か、リマインダーか
 */
export function pushSender(
  authorize: VapidSigner,
  request: typeof fetch = fetch,
  topic: keyof typeof HEADERS = 'deadline',
): PushSender {
  return {
    async send(endpoint) {
      if (!isPushEndpoint(endpoint)) return 'refused';
      try {
        const response = await request(endpoint, {
          method: 'POST',
          headers: { ...HEADERS[topic], Authorization: await authorize(new URL(endpoint).origin) },
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT),
        });
        // 読まずに捨てる。捨て終わるのは待たない
        void response.body?.cancel().catch(() => undefined);
        return outcomeOf(response);
      } catch {
        // つながらない、時間切れ、など
        return 'retry';
      }
    },
  };
}

function outcomeOf({ ok, status }: Response): PushOutcome {
  if (ok) return 'sent';
  if (status === 404 || status === 410) return 'gone';
  return status === 408 || status === 429 || status >= 500 ? 'retry' : 'refused';
}
