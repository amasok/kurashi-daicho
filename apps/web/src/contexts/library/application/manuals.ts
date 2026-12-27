import type { Bytes } from '@torisetsu/crypto';
import {
  type FoundManual,
  type ManualFailure,
  hasManual,
  manualToFetch,
  MAX_FILES,
  filesInUse,
} from '@torisetsu/domain/library';
import { toEntry } from './entry.ts';
import { encryptedBytes } from './files.ts';
import { type CheckedPdf, checkPdfBytes, PdfRefused, type PdfPort } from './pdf.ts';
import { type LibraryApi, LibraryError, ManualRefused, type Usage } from './ports.ts';
import { editable, latestOf, type Shelf, type Shown } from './shelf.ts';
import type { WriteProblem } from './state.ts';

/** 取得元の失敗で、間を空けて試す回数 */
const MAX_TRIES = 3;
/** 取得元の失敗の後に、次に試すまでの間隔 */
const TRY_DELAYS = [60_000, 5 * 60_000] as const;

/** 取ってきた後に、しばらく受け付けないと断られたときの間隔。続くたびに倍にする */
const REFUSED_DELAY = 60 * 60_000;
const REFUSED: readonly WriteProblem[] = ['uploads-paused', 'daily-limit', 'file-daily-limit'];

/** 1 つの説明書を、前に試した結果 */
export interface ManualTry {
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

export interface ManualPorts {
  readonly api: Pick<LibraryApi, 'manual' | 'usage'>;
  readonly pdf: PdfPort;
  /** 暗号化して、書類にする。もう待っていなければ `changed` */
  readonly keep: (
    productId: string,
    found: FoundManual,
    pdf: CheckedPdf,
  ) => Promise<WriteProblem | null>;
  readonly giveUp: (
    productId: string,
    found: FoundManual,
    reason: ManualFailure,
  ) => Promise<WriteProblem | null>;
  /** 書類の ID ごと。画面を閉じるまで覚える */
  readonly tries: Map<string, ManualTry>;
  readonly now: () => number;
  /** 取りに行っている製品 */
  readonly working: (productId: string | null) => void;
  /** 待っている間に閉じたら、止まる */
  readonly signal: AbortSignal;
}

export interface ManualOutcome {
  /** 自分の側の理由で、取ってこられなかった。取得元の失敗には数えない */
  readonly problem: WriteProblem | null;
  /** ほかの製品でも同じになるので、途中でやめた */
  readonly stopped: boolean;
  /** 間を空けた製品を、次に試す時刻。なければ null */
  readonly next: number | null;
}

/** エージェントが渡した URL の説明書を、1 つずつ取ってきて、書類にする */
export async function fetchManuals(shelf: Shelf, ports: ManualPorts): Promise<ManualOutcome> {
  const { tries, now, working } = ports;
  const isClosed = () => ports.signal.aborted;
  let problem: WriteProblem | null = null;
  let next: number | null = null;
  try {
    for (const id of [...shelf.products().keys()]) {
      if (isClosed()) break;
      // 前のものを取りに行く間に、人が足したか消したかもしれない
      const shown = shelf.products().get(id);
      const found = shown && waitingManual(shown);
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
      const result = await fetchManual(id, found, tried, ports);
      if (isClosed()) break;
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
      const count = tried?.count ?? 0;
      if (storage) {
        // 小さいものなら、まだ入るかもしれない
        tries.set(found.documentId, { count, until: 0, storage });
        next = Math.min(next ?? Infinity, now() + REFUSED_DELAY);
        problem ??= reason;
        continue;
      }
      if (reason === 'too-large') {
        // 記録がもう大きすぎて、書類を足せない。取り直しても変わらない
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

/** 取りに行くものがあるか */
export const hasWaitingManual = (shelf: Shelf): boolean =>
  [...shelf.products().values()].some((shown) => waitingManual(shown) !== undefined);

/** 人が選ぶのを待っている変更があれば、決まるまで取りに行かない */
function waitingManual(shown: Shown): FoundManual | undefined {
  const product = editable(latestOf(shown));
  if (!product || product.deletedAt !== undefined || shown.unread || hasManual(product)) {
    return undefined;
  }
  const waiting = shown.pending && toEntry(shown, true)?.waiting;
  return waiting && waiting.step !== 'send' ? undefined : manualToFetch(product);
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
      /** PDF を取ってきた後に断られた */
      readonly wasFetched: boolean;
      readonly storage?: ManualTry['storage'];
    };

const leftIn = ({ files }: Usage): number =>
  files.count >= files.limitCount ? 0 : Math.max(0, files.limitBytes - files.usedBytes);

async function fetchManual(
  id: string,
  found: FoundManual,
  tried: ManualTry | undefined,
  { api, pdf, keep, giveUp, signal }: ManualPorts,
): Promise<Result> {
  const isClosed = () => signal.aborted;
  let wasFetched = false;
  const stopped = (problem: WriteProblem): Result => ({ status: 'stopped', problem, wasFetched });
  const settle = (problem: WriteProblem | null): Result =>
    // ほかで変わっていたら、もう待っていないか、次に受け取ったときに見直す
    problem && problem !== 'changed' ? stopped(problem) : { status: 'done' };
  const fail = async (reason: ManualFailure, retryable: boolean): Promise<Result> => {
    if (isClosed()) return { status: 'done' };
    const count = (tried?.count ?? 0) + 1;
    return retryable && count < MAX_TRIES
      ? { status: 'again', count }
      : settle(await giveUp(id, found, reason));
  };
  try {
    // 置けないと分かっているのに、取りに行かない
    const left = leftIn(await api.usage());
    if (left === 0) return stopped('file-storage-full');
    const { storage } = tried ?? {};
    if (storage && (left <= storage.left || left < storage.needed)) {
      return { status: 'stopped', problem: 'file-storage-full', wasFetched, storage };
    }
    const bytes: Bytes | null = await api.manual(found.url, signal);
    if (isClosed()) return { status: 'done' };
    if (!bytes) {
      // 途中で切れた。自分の電波が切れていれば、ここで失敗する
      await api.usage();
      return await fail('unreachable', true);
    }
    const checked = await checkPdfBytes(pdf, bytes, signal);
    if (isClosed()) return { status: 'done' };
    wasFetched = true;
    try {
      return settle(await keep(id, found, checked));
    } catch (error) {
      if (!(error instanceof LibraryError) || error.code !== 'file-storage-full') throw error;
      const needed = encryptedBytes(bytes.length);
      return { ...stopped(error.code), storage: { needed, left } } as Result;
    }
  } catch (error) {
    if (isClosed()) return { status: 'done' };
    if (error instanceof ManualRefused) return fail(error.reason, error.retryable);
    if (error instanceof PdfRefused) {
      const { problem } = error;
      if (problem === 'unavailable') return stopped('trouble');
      if (problem === 'stalled') return fail('broken', true);
      return fail(FAILURES[problem], false);
    }
    return stopped(error instanceof LibraryError ? error.code : 'trouble');
  }
}

const FAILURES = {
  'not-pdf': 'not_pdf',
  'too-large': 'too_large',
  password: 'password',
  broken: 'broken',
} as const;
