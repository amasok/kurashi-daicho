import { filesInUse, MAX_FILES, type Product } from '@torisetsu/domain/library';
import { toEntry } from './entry.ts';
import { encryptedBytes } from './files.ts';
import { type LibraryApi, LibraryError, type Usage } from './ports.ts';
import { editable, latestOf, type Shelf, type Shown, hasUnread } from './shelf.ts';
import type { WriteProblem } from './state.ts';

/** 取得元の失敗で、間を空けて試す回数 */
const MAX_TRIES = 3;
/** 取得元の失敗の後に、次に試すまでの間隔 */
const TRY_DELAYS = [60_000, 5 * 60_000] as const;

/** 取ってきた後に、しばらく受け付けないと断られたときの間隔。続くたびに倍にする */
const REFUSED_DELAY = 60 * 60_000;
const REFUSED: readonly WriteProblem[] = ['uploads-paused', 'daily-limit', 'file-daily-limit'];

/** 1 つのものを、前に試した結果 */
export interface FetchTry {
  /** 取得元のせいで失敗した回数 */
  readonly count: number;
  /** この時刻まで、取りに行かない */
  readonly until: number;
  /** 取ってきたのに置けなかった理由。何度も取り直して、1 日の回数を使い切らないように覚える */
  readonly problem?: WriteProblem;
  readonly refusals?: number;
  /** 容量が足りずに断られたときの、要る量と、そのときの残り。残りが増えるまで取りに行かない */
  readonly storage?: { readonly needed: number; readonly left: number };
}

/** 取ってくるものの種類。説明書か、公式サイトの写真 */
export interface FetchKind<Found extends { readonly documentId: string }, Taken, Failure> {
  /** 次に取りに行くもの。もう要らなければ undefined */
  readonly waiting: (product: Product) => Found | undefined;
  /** 取ってきて、使えるかを確かめる。自分の側の失敗は LibraryError */
  readonly take: (found: Found, signal: AbortSignal) => Promise<Take<Taken, Failure>>;
  /** 暗号化して、書類にする。もう待っていなければ `changed` */
  readonly keep: (productId: string, found: Found, taken: Taken) => Promise<WriteProblem | null>;
  /** 取得元の失敗で、もう試した回数。開き直した後も分かるなら */
  readonly triedBefore?: (found: Found) => number;
  /** 試した回数を残す */
  readonly noteTries?: (
    productId: string,
    found: Found,
    count: number,
  ) => Promise<WriteProblem | null>;
  readonly giveUp: (
    productId: string,
    found: Found,
    reason: Failure,
  ) => Promise<WriteProblem | null>;
}

export type Take<Taken, Failure> =
  | {
      readonly status: 'taken';
      readonly taken: Taken;
      /** 置くファイルの大きさ (バイト) */
      readonly bytes: number;
    }
  /** 取得元の失敗。`retryable` なら、間を空けて試す */
  | { readonly status: 'failed'; readonly reason: Failure; readonly retryable: boolean };

export interface FetchPorts {
  readonly api: Pick<LibraryApi, 'usage'>;
  /** 書類の ID ごと。画面を閉じるまで覚える */
  readonly tries: Map<string, FetchTry>;
  readonly now: () => number;
  /** 取りに行っている製品 */
  readonly working: (productId: string | null) => void;
  /** 待っている間に閉じたら、止まる */
  readonly signal: AbortSignal;
}

export interface FetchOutcome {
  /** 自分の側の理由で、取ってこられなかった。取得元の失敗には数えない */
  readonly problem: WriteProblem | null;
  /** ほかの製品でも同じになるので、途中でやめた */
  readonly stopped: boolean;
  /** 間を空けた製品を、次に試す時刻。なければ null */
  readonly next: number | null;
}

/** エージェントが渡した URL のものを、1 つずつ取ってきて、書類にする */
export async function fetchWaiting<Found extends { readonly documentId: string }, Taken, Failure>(
  shelf: Shelf,
  kind: FetchKind<Found, Taken, Failure>,
  ports: FetchPorts,
): Promise<FetchOutcome> {
  const { tries, now, working } = ports;
  const isClosed = () => ports.signal.aborted;
  let problem: WriteProblem | null = null;
  let next: number | null = null;
  try {
    for (const id of [...shelf.products().keys()]) {
      if (isClosed()) break;
      // 前のものを取りに行く間に、人が足したか消したかもしれない
      const shown = shelf.products().get(id);
      const found = shown && waitingIn(shown, kind);
      if (!found) continue;
      const tried = tries.get(found.documentId);
      if (tried && now() < tried.until) {
        problem ??= tried.problem ?? null;
        if (tried.until !== Infinity) next = Math.min(next ?? Infinity, tried.until);
        continue;
      }
      if (isFull(shown)) {
        problem ??= 'too-many-files';
        continue;
      }
      working(id);
      const result = await fetchOne(id, found, tried, kind, ports);
      if (isClosed()) break;
      const count = tried?.count ?? 0;
      if (result.status === 'again') {
        const until = now() + (TRY_DELAYS[result.count - 1] ?? 0);
        tries.set(found.documentId, { count: result.count, until });
        next = Math.min(next ?? Infinity, until);
        continue;
      }
      if (result.status === 'done') {
        tries.delete(found.documentId);
        continue;
      }
      const { problem: reason, storage } = result;
      if (storage) {
        // 小さいものなら、まだ入るかもしれない
        tries.set(found.documentId, { count, until: 0, storage });
        next = Math.min(next ?? Infinity, now() + REFUSED_DELAY);
        problem ??= reason;
        continue;
      }
      if (reason === 'too-large' || reason === 'unreadable') {
        // 記録がもう大きすぎるか、読めない形になるので、書類を足せない。取り直しても変わらない
        tries.set(found.documentId, { count, until: Infinity, problem: reason });
        problem ??= reason;
        continue;
      }
      if (result.wasFetched && REFUSED.includes(reason)) {
        const refusals = tried?.refusals ?? 0;
        const until = now() + REFUSED_DELAY * 2 ** refusals;
        tries.set(found.documentId, { count, until, problem: reason, refusals: refusals + 1 });
      }
      return { problem: reason, stopped: true, next };
    }
  } finally {
    working(null);
  }
  return { problem, stopped: false, next };
}

type Waiting<Found> = Pick<
  FetchKind<Found & { readonly documentId: string }, never, never>,
  'waiting'
>;

/** 取りに行くものがあるか */
export const hasWaiting = <Found>(shelf: Shelf, kind: Waiting<Found>): boolean =>
  [...shelf.products().values()].some((shown) => waitingIn(shown, kind) !== undefined);

/** 1 件の記録で例外が出ても、ほかの記録のものは取りに行く */
function waitingIn<Found>(shown: Shown, kind: { waiting: (product: Product) => Found }) {
  try {
    return findWaiting(shown, kind);
  } catch {
    return undefined;
  }
}

/** 人が選ぶのを待っている変更があれば、決まるまで取りに行かない */
function findWaiting<Found>(shown: Shown, kind: { waiting: (product: Product) => Found }) {
  const product = editable(latestOf(shown));
  if (!product || product.deletedAt !== undefined || hasUnread(shown)) return undefined;
  const waiting =
    shown.pending &&
    toEntry(
      shown,
      true,
      null,
      true,
      (product) => product,
      () => ({ how: 'wait', vault: null }),
    )?.waiting;
  return waiting && waiting.step !== 'send' ? undefined : kind.waiting(product);
}

function isFull(shown: Shown): boolean {
  const product = editable(latestOf(shown));
  return product !== null && filesInUse(product).length >= MAX_FILES;
}

type Result =
  | { readonly status: 'done' }
  | { readonly status: 'again'; readonly count: number }
  | {
      readonly status: 'stopped';
      readonly problem: WriteProblem;
      /** 取ってきた後に断られた */
      readonly wasFetched: boolean;
      readonly storage?: FetchTry['storage'];
    };

const leftIn = ({ files }: Usage): number =>
  files.count >= files.limitCount ? 0 : Math.max(0, files.limitBytes - files.usedBytes);

async function fetchOne<Found extends { readonly documentId: string }, Taken, Failure>(
  id: string,
  found: Found,
  tried: FetchTry | undefined,
  { take, keep, giveUp, triedBefore, noteTries }: FetchKind<Found, Taken, Failure>,
  { api, signal }: FetchPorts,
): Promise<Result> {
  const isClosed = () => signal.aborted;
  let wasFetched = false;
  const stopped = (problem: WriteProblem): Result => ({ status: 'stopped', problem, wasFetched });
  const settle = (problem: WriteProblem | null): Result =>
    // ほかで変わっていたら、もう待っていないか、次に受け取ったときに見直す
    problem && problem !== 'changed' ? stopped(problem) : { status: 'done' };
  try {
    // 置けないと分かっているのに、取りに行かない
    const left = leftIn(await api.usage());
    if (left === 0) return stopped('file-storage-full');
    const { storage } = tried ?? {};
    if (storage && (left <= storage.left || left < storage.needed)) {
      return { status: 'stopped', problem: 'file-storage-full', wasFetched, storage };
    }
    const result = await take(found, signal);
    if (isClosed()) return { status: 'done' };
    if (result.status === 'failed') {
      const count = Math.max(tried?.count ?? 0, triedBefore?.(found) ?? 0) + 1;
      if (!result.retryable || count >= MAX_TRIES) {
        return settle(await giveUp(id, found, result.reason));
      }
      // 残せなくても、画面を閉じるまではメモリで数える
      await noteTries?.(id, found, count).catch(() => null);
      return { status: 'again', count };
    }
    wasFetched = true;
    try {
      return settle(await keep(id, found, result.taken));
    } catch (error) {
      if (!(error instanceof LibraryError) || error.code !== 'file-storage-full') throw error;
      const needed = encryptedBytes(result.bytes);
      return { status: 'stopped', problem: error.code, wasFetched, storage: { needed, left } };
    }
  } catch (error) {
    if (isClosed()) return { status: 'done' };
    return stopped(error instanceof LibraryError ? error.code : 'trouble');
  }
}
