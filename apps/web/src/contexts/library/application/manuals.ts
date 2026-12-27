import type { Bytes } from '@torisetsu/crypto';
import {
  type FoundManual,
  type ManualFailure,
  manualToFetch,
  MAX_FILES,
  filesInUse,
} from '@torisetsu/domain/library';
import { toEntry } from './entry.ts';
import { type CheckedPdf, checkPdfBytes, PdfRefused, type PdfPort } from './pdf.ts';
import { type LibraryApi, LibraryError, ManualRefused } from './ports.ts';
import { editable, latestOf, type Shelf, type Shown } from './shelf.ts';
import type { WriteProblem } from './state.ts';

/** 取得元の失敗で、間を空けて試す回数 */
const MAX_TRIES = 3;
/** 取得元の失敗の後に、次に試すまでの間隔 */
const TRY_DELAYS = [60_000, 5 * 60_000] as const;

/** 取得元のせいで失敗した回数。`until` までは、取りに行かない */
export interface ManualTry {
  readonly count: number;
  readonly until: number;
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
  /** 取得元の失敗を、次に試す時刻。なければ null */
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
        if (tried.until === Infinity) problem ??= 'too-large';
        else next = Math.min(next ?? Infinity, tried.until);
        continue;
      }
      if (isFull(shown)) {
        problem ??= 'too-many-files';
        continue;
      }
      working(id);
      const result = await fetchManual(id, found, tried?.count ?? 0, ports);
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
      if (result.problem === 'too-large') {
        // 記録がもう大きすぎて、書類を足せない。取り直しても変わらない
        tries.set(found.documentId, { count: 0, until: Infinity });
        problem ??= result.problem;
        continue;
      }
      // ほかの製品でも同じになる
      return { problem: result.problem, next };
    }
  } finally {
    working(null);
  }
  return { problem, next };
}

/** 取りに行くものがあるか */
export const hasWaitingManual = (shelf: Shelf): boolean =>
  [...shelf.products().values()].some((shown) => waitingManual(shown) !== undefined);

/** 人が選ぶのを待っている変更があれば、決まるまで取りに行かない */
function waitingManual(shown: Shown): FoundManual | undefined {
  const product = editable(latestOf(shown));
  if (!product || product.deletedAt !== undefined || shown.unread) return undefined;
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
  | { readonly status: 'stopped'; readonly problem: WriteProblem };

async function fetchManual(
  id: string,
  found: FoundManual,
  failures: number,
  { api, pdf, keep, giveUp, signal }: ManualPorts,
): Promise<Result> {
  const isClosed = () => signal.aborted;
  const stopped = (problem: WriteProblem): Result => ({ status: 'stopped', problem });
  const settle = (problem: WriteProblem | null): Result =>
    // ほかで変わっていたら、もう待っていないか、次に受け取ったときに見直す
    problem && problem !== 'changed' ? stopped(problem) : { status: 'done' };
  const fail = async (reason: ManualFailure, retryable: boolean): Promise<Result> => {
    if (isClosed()) return { status: 'done' };
    const count = failures + 1;
    return retryable && count < MAX_TRIES
      ? { status: 'again', count }
      : settle(await giveUp(id, found, reason));
  };
  try {
    // 置けないと分かっているのに、取りに行かない
    const { files } = await api.usage();
    if (files.usedBytes >= files.limitBytes || files.count >= files.limitCount) {
      return stopped('file-storage-full');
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
    return settle(await keep(id, found, checked));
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
