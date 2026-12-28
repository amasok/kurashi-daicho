import type { DuePush, EndpointProtector, PushOutcome, PushQueue, PushSender } from './ports.ts';

/** Workers が 1 回に外とやりとりできるのは 50 まで。D1 の呼び出しも、そこに入るとみなして空けておく */
export const MAX_PUSHES_PER_RUN = 40;
const AT_ONCE = 5;
/** この数ごとに書く。途中で落ちたときに、もう一度届くのは、ここまで */
const PER_WRITE = 10;

export type PushCounts = Record<PushOutcome, number>;

/**
 * 今日が知らせる日の端末へ送る。書けなかったら、そこで例外にして止める。送った印のないまま送り続けると、
 * 同じ人に何度も届くため
 * @param limit 1 回に送る数
 */
export async function sendReminders(
  {
    queue,
    protector,
    sender,
  }: { queue: PushQueue; protector: EndpointProtector; sender: PushSender },
  now: number,
  limit: number,
): Promise<PushCounts> {
  const pushes = await queue.due(now, Math.min(limit, MAX_PUSHES_PER_RUN));
  return sendAll({ queue, protector, sender }, pushes, now);
}

/** 送って、結果を少しずつ書く */
export async function sendAll(
  {
    queue,
    protector,
    sender,
  }: { queue: Pick<PushQueue, 'record'>; protector: EndpointProtector; sender: PushSender },
  pushes: readonly DuePush[],
  now: number,
): Promise<PushCounts> {
  const counts: PushCounts = { sent: 0, gone: 0, retry: 0, refused: 0 };
  const send = async (push: DuePush) => {
    const endpoint = await protector.open(push.endpoint, push.deviceId);
    // 開けない宛先も、断られたものと同じに数え、続けば消す
    const outcome = endpoint === undefined ? 'refused' : await sender.send(endpoint);
    counts[outcome] += 1;
    return { push, outcome };
  };
  for (let start = 0; start < pushes.length; start += PER_WRITE) {
    await queue.record(await inParallel(pushes.slice(start, start + PER_WRITE), send), now);
  }
  return counts;
}

/** 同時に `AT_ONCE` 個まで。1 つが終わるたびに、次を始める */
async function inParallel<Item, Result>(
  items: readonly Item[],
  run: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = [];
  const waiting = items.values();
  const work = async () => {
    for (const item of waiting) results.push(await run(item));
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return results;
}
