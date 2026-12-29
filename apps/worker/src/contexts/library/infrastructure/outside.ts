// 人やエージェントが渡した外の URL を取りに行くのは、このファイルだけにする
// (docs/stage-4.md の「取りに行く先の守り」)。eslint.config.js でも確かめる。
// Workers の fetch は、内側のアドレスを断る。手元の実行環境は断らないので、ここでも断る
import { readFetchUrl } from '@torisetsu/domain/library';
import type { OpenedBytes, SourceRefusal } from '../application/ports.ts';

const MAX_REDIRECTS = 3;
const REDIRECTS = [301, 302, 303, 307, 308];
/** 応答が始まり、先頭が届くまで。転送も含む */
const START_TIMEOUT = 10_000;
const TOTAL_TIMEOUT = 5 * 60_000;
/** 確かめるときに頼む大きさ */
const HEAD_BYTES = 1024;

/** どの種類でも起きる理由 */
type CommonProblem = 'not_found' | 'too_large' | 'unknown_size' | 'unreachable';

/** 端末に流してよいファイル。種類の申告は信じず、先頭のバイトで見分ける */
export interface FileKind<Problem extends string> {
  /** 取得元に伝える種類 */
  readonly accept: string;
  /** 見分けるのに要る、先頭の長さ */
  readonly markBytes: number;
  readonly matches: (head: Uint8Array) => boolean;
  /** 違う種類だったときの理由 */
  readonly mismatch: Problem;
  readonly maxBytes: number;
}

/** 取得元の応答と、転送をたどった後の URL */
interface Reached {
  readonly response: Response;
  readonly url: string;
}

const refuse = <Problem extends string>(
  reason: Problem,
  retryable = false,
): SourceRefusal<Problem> => ({ reason, retryable });

export type Outside = ReturnType<typeof outside>;

/** @param ownDomains 取りに行かないドメイン。その下も断る */
export function outside(ownDomains: readonly string[]) {
  /** 転送をたどる。1 回ごとに、行き先を確かめ直す。Cookie や、利用者の情報は付けない */
  async function request(
    url: string,
    signal: AbortSignal,
    headers: Readonly<Record<string, string>>,
  ): Promise<Reached | undefined> {
    let target = readFetchUrl(url, ownDomains);
    for (let redirects = 0; target !== undefined; redirects += 1) {
      const response = await fetch(target, {
        redirect: 'manual',
        // 中身を、途中のキャッシュにも残さない
        cache: 'no-store',
        headers: { 'Accept-Encoding': 'identity', ...headers },
        signal,
      });
      if (!REDIRECTS.includes(response.status)) return { response, url: target };
      await discard(response.body);
      const location = response.headers.get('Location');
      if (location === null || redirects === MAX_REDIRECTS) return undefined;
      target = readFetchUrl(URL.parse(location, target)?.href ?? '', ownDomains);
    }
    return undefined;
  }

  return {
    /** 取りに行ってよい URL にそろえる。外は見に行かない。行かないものなら undefined */
    read: (url: string): string | undefined => readFetchUrl(url, ownDomains),

    /** 先頭だけを読んで、流せそうかを確かめる。よければ null */
    async check<Problem extends string>(
      url: string,
      kind: FileKind<Problem>,
    ): Promise<SourceRefusal<Problem | CommonProblem> | null> {
      const controller = new AbortController();
      const starting = setTimeout(() => {
        controller.abort();
      }, START_TIMEOUT);
      try {
        const reached = await request(url, controller.signal, {
          Accept: kind.accept,
          Range: `bytes=0-${String(HEAD_BYTES - 1)}`,
        });
        const found = await inspect(reached?.response, [200, 206], kind);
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

    /** 確かめてから、残りを触らずに流す */
    async open<Problem extends string>(
      url: string,
      kind: FileKind<Problem>,
    ): Promise<OpenedBytes | SourceRefusal<Problem | CommonProblem>> {
      const controller = new AbortController();
      const abort = () => {
        controller.abort();
      };
      const starting = setTimeout(abort, START_TIMEOUT);
      const whole = setTimeout(abort, TOTAL_TIMEOUT);
      try {
        const reached = await request(url, controller.signal, { Accept: kind.accept });
        let found = await inspect(reached?.response, [200], kind);
        // 圧縮して返すときだけ、大きさを付けない取得元がある。Workers が Accept-Encoding を
        // 書き換えると、こちらの identity は届かない。範囲で頼めば、圧縮されず大きさも付く
        if (reached && 'reason' in found && found.reason === 'unknown_size') {
          const ranged = await request(reached.url, controller.signal, {
            Accept: kind.accept,
            Range: 'bytes=0-',
          });
          const again = await inspect(ranged?.response, [200, 206], kind, true);
          if (!('reason' in again) || again.reason === 'too_large') found = again;
        }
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

    /**
     * ページを読む。中身は流さず、`use` が拾ったものだけを返す
     * @param use 10 秒で切る。例外は、つながらなかったのと同じに扱う
     */
    async page<Found>(
      url: string,
      use: (body: ReadableStream<Uint8Array>, url: string) => Promise<Found>,
    ): Promise<Found | SourceRefusal<CommonProblem>> {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        controller.abort();
      }, START_TIMEOUT);
      try {
        const reached = await request(url, controller.signal, { Accept: 'text/html' });
        if (!reached) return refuse('unreachable');
        const refusal = refusalOf(reached.response.status, [200]);
        if (refusal) {
          await discard(reached.response.body);
          return refusal;
        }
        const body = reached.response.body as ReadableStream<Uint8Array> | null;
        return await use(
          body ?? (new Response('').body as ReadableStream<Uint8Array>),
          reached.url,
        );
      } catch {
        return refuse('unreachable', true);
      } finally {
        clearTimeout(timer);
        // 読み残しを受け取らない
        controller.abort();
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

function refusalOf(
  status: number,
  accepted: readonly number[],
): SourceRefusal<CommonProblem> | undefined {
  if (status === 404 || status === 410) return refuse('not_found');
  if (accepted.includes(status)) return undefined;
  return refuse('unreachable', status === 408 || status === 429 || status >= 500);
}

/**
 * 先頭と大きさを確かめる。断るときは、残りを読まずに切る
 * @param whole 範囲で返ってきても、終わりまで入っているものだけを受け取る
 */
async function inspect<Problem extends string>(
  response: Response | undefined,
  accepted: readonly number[],
  { markBytes, matches, mismatch, maxBytes }: FileKind<Problem>,
  whole = false,
): Promise<Inspected | SourceRefusal<Problem | CommonProblem>> {
  if (!response) return refuse('unreachable');
  const { status, headers } = response;
  const body = response.body as ReadableStream<Uint8Array> | null;
  const stop = async (refusal: SourceRefusal<Problem | CommonProblem>) => {
    await discard(body);
    return refusal;
  };
  const refusal = refusalOf(status, accepted);
  if (refusal) return stop(refusal);
  if (!body) return refuse(mismatch);
  // 種類の申告は信じず、先頭のバイトを見る
  const head = await readHead(body, markBytes);
  if (!matches(startOf(head, markBytes))) return stop(refuse(mismatch));
  const encoding = headers.get('Content-Encoding') ?? 'identity';
  const bytes = encoding.toLowerCase() === 'identity' ? sizeOf(status, headers, whole) : undefined;
  if (bytes === undefined) return stop(refuse('unknown_size'));
  if (bytes > maxBytes) return stop(refuse('too_large'));
  return { bytes, head, rest: body };
}

/** 全体の大きさ。分からなければ undefined */
function sizeOf(status: number, headers: Headers, whole: boolean): number | undefined {
  if (status !== 206) {
    const length = /^\d{1,15}$/.exec(headers.get('Content-Length') ?? '')?.[0];
    return length === undefined ? undefined : Number(length);
  }
  const range = /^bytes 0-(\d{1,15})\/(\d{1,15})$/.exec(headers.get('Content-Range') ?? '');
  if (!range) return undefined;
  const size = Number(range[2]);
  return whole && Number(range[1]) !== size - 1 ? undefined : size;
}

/** 印の分が届くまで読む。残りは、そのまま続きから読める */
async function readHead(
  body: ReadableStream<Uint8Array>,
  markBytes: number,
): Promise<Uint8Array[]> {
  const reader = body.getReader();
  const head: Uint8Array[] = [];
  try {
    for (let length = 0; length < markBytes;) {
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

const startOf = (head: readonly Uint8Array[], length: number): Uint8Array =>
  new Uint8Array(head.flatMap((chunk) => [...chunk.subarray(0, length)]).slice(0, length));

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
