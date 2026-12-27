import { filesInUse, type Product, type ProductFile } from '@torisetsu/domain/library';
import type { OpenedFile } from './documents.ts';
import { encryptedBytes } from './files.ts';
import type { LibraryErrorCode, LibraryStore, OnDevice, VaultPlace } from './ports.ts';
import { latestOf, type Shelf, type Shown } from './shelf.ts';
import type { WriteProblem } from './state.ts';

/** 断片がすべて、この端末にある */
export const isOnDevice = ({ files }: OnDevice, { id, size }: ProductFile): boolean =>
  files.get(id) === encryptedBytes(size);

/** 1 つのファイルではなく、どれを取りに行っても失敗する理由 */
const STOPS: readonly WriteProblem[] = [
  'unreachable',
  'too-many-requests',
  'file-daily-limit',
  'closed',
  'unauthenticated',
] satisfies LibraryErrorCode[];

/** 1 つのファイルを試す回数と、1 度に続けて失敗してよい回数。失敗も R2 の回数に数えるため */
const MAX_FAILURES = 3;

export interface PlacingPorts {
  readonly store: Pick<LibraryStore, 'onDevice' | 'place' | 'makeRoom'>;
  /** 取りに行って、端末に置く */
  readonly fetch: (productId: string, file: ProductFile) => Promise<OpenedFile>;
  /** 取りに行って、使えなかった回数。`MAX_FAILURES` に達したら、画面を閉じるまで取りに行かない */
  readonly failures: Map<string, number>;
  readonly changed: () => void;
  /** 待っている間に閉じたら false になる */
  readonly current: () => boolean;
}

/**
 * 「端末に置く」を選んだ製品の書類のうち、まだ端末にないものを取りに行く。
 * 書類が増えたり減ったりしていれば、消さないファイルの並びも直す
 * @returns 途中でやめた理由
 */
export async function fillPlaced(
  shelf: Shelf,
  place: VaultPlace,
  { store, fetch, failures, changed, current }: PlacingPorts,
): Promise<LibraryErrorCode | 'not-kept' | null> {
  let troubles = 0;
  let device = await store.onDevice(place);
  for (const [productId, listed] of device.placed) {
    const shown = shelf.products().get(productId);
    if (shown && isPurged(shown)) await store.place(place, productId, null);
    const product = shown && latestOf(shown)?.product;
    // 開けないか、まだ受け取っていない
    if (!shown || !product) continue;
    const files = product.deletedAt === undefined ? filesInUse(product as Product) : [];
    const ids = files.map(({ id }) => id);
    if (ids.join() !== listed.join()) await store.place(place, productId, ids);
    for (const file of files) {
      const isUnsent = shown.pending?.files.some(({ id }) => id === file.id);
      const failed = failures.get(file.id) ?? 0;
      if (isUnsent || failed >= MAX_FAILURES || isOnDevice(device, file)) continue;
      if (!(await store.makeRoom(encryptedBytes(file.size)))) return 'not-kept';
      if (!current()) return null;
      const opened = await fetch(productId, file);
      if (!current()) return null;
      device = await store.onDevice(place);
      // 取りに行く間に、選ぶのをやめた
      if (!device.placed.has(productId)) break;
      changed();
      if (opened.status === 'opened') {
        if (!isOnDevice(device, file)) return 'not-kept';
      } else if (STOPS.includes(opened.problem)) return opened.problem as LibraryErrorCode;
      else if (opened.problem === 'trouble') {
        failures.set(file.id, failed + 1);
        troubles += 1;
        if (troubles >= MAX_FAILURES) return 'trouble';
      } else if (opened.problem !== 'unsent') failures.set(file.id, MAX_FAILURES);
    }
  }
  return troubles > 0 ? 'trouble' : null;
}

const isPurged = ({ copy, pending }: Shown): boolean => copy?.state.record === null && !pending;
