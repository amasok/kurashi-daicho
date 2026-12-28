import { advanceSignal, readSignalSchedule } from '@torisetsu/domain/reminder';
import type { EndpointProtector, PushSender, SignalQueue, SignalStep } from './ports.ts';
import { type PushCounts, sendAll } from './send.ts';

const DAY = 24 * 60 * 60_000;

/** 1 回に進める合図の数 */
export const MAX_SIGNALS_PER_RUN = 50;
/** 1 回に送る台数。D1 の呼び出しも外とのやりとりに数えたとしても、合わせて 40 に収める */
export const MAX_SIGNAL_PUSHES_PER_RUN = 30;

/**
 * 時刻の来たリマインダーを、相手の端末へ送る (docs/stage-8.md の「選んで送る」)。
 * いくつの合図があっても、1 台に 1 通。送るものがなければ、鍵も読まずに終わる
 * @param openSender 送る部品。鍵が使えなければ undefined で、印は残るので、次の回で送る
 * @param perDay 合図を進めた数と、送ろうとした台数の、1 日の合計の上限
 * @returns 送るものがなければ undefined
 */
export async function sendSignals(
  {
    queue,
    protector,
    openSender,
  }: {
    queue: SignalQueue;
    protector: EndpointProtector;
    openSender: () => Promise<PushSender | undefined>;
  },
  now: number,
  perDay: number,
): Promise<PushCounts | 'keys-unusable' | undefined> {
  const { signals, ringing, isWaiting, used } = await queue.due(now, MAX_SIGNALS_PER_RUN);
  const left = perDay - used;
  if (left <= 0 || (signals.length === 0 && !isWaiting)) return undefined;
  const steps = signals.slice(0, left).map((signal): SignalStep => {
    const { vaultId, recordId, schedule: text, nextAt: from } = signal;
    const schedule = readSignalSchedule(JSON.parse(text) as Record<string, never>);
    // 書くときに確かめてあるので、読めないのは、後の版が書いたものだけ。消さずに、次の日にまた見る
    const step = schedule
      ? advanceSignal(schedule, signal, now)
      : { roundAt: signal.roundAt, sent: signal.sent, nextAt: now + DAY, sends: false };
    return { vaultId, recordId, schedule: text, from, ...step };
  });
  const limit = Math.min(MAX_SIGNAL_PUSHES_PER_RUN, left - steps.length);
  const pushes = await queue.advance(steps, ringing, now, limit);
  if (pushes.length === 0) return undefined;
  const sender = await openSender();
  if (!sender) return 'keys-unusable';
  return sendAll({ queue, protector, sender }, pushes, now);
}
