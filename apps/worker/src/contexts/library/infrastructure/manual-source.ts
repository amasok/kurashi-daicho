// 外の URL を取りに行くのは、このファイルだけにする (docs/stage-4.md の「取りに行く先の守り」)。
// Workers の fetch は、内側のアドレスを断る。手元の実行環境は断らないので、ここでも断る
import { MAX_FILE_BYTES, type ManualProblem, readManualUrl } from '@torisetsu/domain/library';
import type { ManualRefusal, ManualSource } from '../application/ports.ts';

const MAX_REDIRECTS = 3;
const REDIRECTS = [301, 302, 303, 307, 308];
/** 応答が始まり、先頭が届くまで。転送も含む */
const START_TIMEOUT = 10_000;
const TOTAL_TIMEOUT = 5 * 60_000;
/** 確かめるときに頼む大きさ */
const HEAD_BYTES = 1024;
/** `%PDF-` */
const MARK = [0x25, 0x50, 0x44, 0x46, 0x2d];

const refuse = (reason: ManualProblem, retryable = false): ManualRefusal => ({ reason, retryable });

/** @param ownDomains 取りに行かないドメイン。その下も断る */
export function manualSource(ownDomains: readonly string[]): ManualSource {
  /** 転送をたどる。1 回ごとに、行き先を確かめ直す。Cookie や、利用者の情報は付けない */
  async function request(
    url: string,
    signal: AbortSignal,
    headers: Readonly<Record<string, string>> = {},
  ): Promise<Response | undefined> {
    let target = readManualUrl(url, ownDomains);
    for (let redirects = 0; target !== undefined; redirects += 1) {
      const response = await fetch(target, {
        redirect: 'manual',
        // 中身を、途中のキャッシュにも残さない
        cache: 'no-store',
        headers: { Accept: 'application/pdf', 'Accept-Encoding': 'identity', ...headers },
        signal,
      });
      if (!REDIRECTS.includes(response.status)) return response;
      await discard(response.body);
      const location = response.headers.get('Location');
      if (location === null || redirects === MAX_REDIRECTS) return undefined;
      target = readManualUrl(URL.parse(location, target)?.href ?? '', ownDomains);
    }
    return undefined;
  }

  return {
    accepts: (url) => readManualUrl(url, ownDomains) !== undefined,

    async check(url) {
      const controller = new AbortController();
      const starting = setTimeout(() => {
        controller.abort();
      }, START_TIMEOUT);
      try {
        const response = await request(url, controller.signal, {
          Range: `bytes=0-${String(HEAD_BYTES - 1)}`,
        });
        const found = await inspect(response, [200, 206]);
        if ('reason' in found) return found;
        await discard(found.rest);
        return null;
      } catch {
        // つながらない、時間切れ、Workers が断った、など
        return refuse('unreachable', true);
      } finally {
        clearTimeout(starting);
      }
    },

    async open(url) {
      const controller = new AbortController();
      const abort = () => {
        controller.abort();
      };
      const starting = setTimeout(abort, START_TIMEOUT);
      const whole = setTimeout(abort, TOTAL_TIMEOUT);
      try {
        const found = await inspect(await request(url, controller.signal), [200]);
        if ('reason' in found) {
          clearTimeout(whole);
          return found;
        }
        const { bytes, head, rest } = found;
        // 言われた長さと違えば、受け取る側でも途中で切れる
        const { readable, writable } = new FixedLengthStream(bytes);
        void pour(head, rest, writable)
          .catch(() => undefined)
          .finally(() => {
            clearTimeout(whole);
          });
        return { body: readable, bytes };
      } catch {
        clearTimeout(whole);
        return refuse('unreachable', true);
      } finally {
        clearTimeout(starting);
      }
    },
  };
}

interface Inspected {
  readonly bytes: number;
  /** 確かめるために読んだ分 */
  readonly head: readonly Uint8Array[];
  readonly rest: ReadableStream<Uint8Array>;
}

/** 先頭と大きさを確かめる。断るときは、残りを読まずに切る */
async function inspect(
  response: Response | undefined,
  accepted: readonly number[],
): Promise<Inspected | ManualRefusal> {
  if (!response) return refuse('unreachable');
  const { status, headers } = response;
  const body = response.body as ReadableStream<Uint8Array> | null;
  const stop = async (refusal: ManualRefusal) => {
    await discard(body);
    return refusal;
  };
  if (status === 404 || status === 410) return stop(refuse('not_found'));
  if (!accepted.includes(status)) {
    return stop(refuse('unreachable', status === 408 || status === 429 || status >= 500));
  }
  if (!body) return refuse('not_pdf');
  // 種類の申告は信じず、先頭のバイトを見る
  const head = await readHead(body);
  if (!isPdf(head)) return stop(refuse('not_pdf'));
  const encoding = headers.get('Content-Encoding') ?? 'identity';
  const bytes = encoding.toLowerCase() === 'identity' ? sizeOf(status, headers) : undefined;
  if (bytes === undefined) return stop(refuse('unknown_size'));
  if (bytes > MAX_FILE_BYTES) return stop(refuse('too_large'));
  return { bytes, head, rest: body };
}

/** 全体の大きさ。分からなければ undefined */
function sizeOf(status: number, headers: Headers): number | undefined {
  const size =
    status === 206
      ? /^bytes 0-\d+\/(\d{1,15})$/.exec(headers.get('Content-Range') ?? '')?.[1]
      : /^\d{1,15}$/.exec(headers.get('Content-Length') ?? '')?.[0];
  return size === undefined ? undefined : Number(size);
}

/** 印の分が届くまで読む。残りは、そのまま続きから読める */
async function readHead(body: ReadableStream<Uint8Array>): Promise<Uint8Array[]> {
  const reader = body.getReader();
  const head: Uint8Array[] = [];
  try {
    for (let length = 0; length < MARK.length;) {
      const { value, done } = await reader.read();
      if (done) break;
      head.push(value);
      length += value.length;
    }
    return head;
  } finally {
    reader.releaseLock();
  }
}

function isPdf(head: readonly Uint8Array[]): boolean {
  const bytes = head.flatMap((chunk) => [...chunk.subarray(0, MARK.length)]);
  return MARK.every((byte, index) => bytes[index] === byte);
}

/** 残りは JavaScript で触らずに流す。1 かけらずつ触ると、CPU の枠を超える */
async function pour(
  head: readonly Uint8Array[],
  rest: ReadableStream<Uint8Array>,
  writable: WritableStream<Uint8Array>,
): Promise<void> {
  try {
    const writer = writable.getWriter();
    for (const chunk of head) await writer.write(chunk);
    writer.releaseLock();
  } catch (error) {
    // 受け取る側が、もう切っている
    await discard(rest);
    throw error;
  }
  await rest.pipeTo(writable);
}

async function discard(body: ReadableStream | null): Promise<void> {
  await body?.cancel().catch(() => undefined);
}
