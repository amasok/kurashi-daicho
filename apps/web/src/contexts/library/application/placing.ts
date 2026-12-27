import { filesInUse, type Product, type ProductFile } from '@torisetsu/domain/library';
import type { OpenedFile } from './documents.ts';
import { encryptedBytes, type FileShelf } from './files.ts';
import type { LibraryErrorCode, LibraryStore, MovedTo, OnDevice, VaultPlace } from './ports.ts';
import { latestOf, type Shelf, type Shown } from './shelf.ts';
import type { LibraryState, WriteProblem } from './state.ts';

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
  readonly store: Pick<LibraryStore, 'onDevice' | 'place' | 'renewPlaced' | 'makeRoom'>;
  readonly files: Pick<FileShelf, 'moveToDevice'>;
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
 * @returns 置けていないものがある理由。`given-up` は、もう取りに行かないものがあるとき
 */
export async function fillPlaced(
  shelf: Shelf,
  place: VaultPlace,
  { store, files: held, fetch, failures, changed, current }: PlacingPorts,
): Promise<LibraryState['placeProblem']> {
  let troubles = 0;
  let isShort = false;
  let isGivenUp = false;
  for (const productId of (await store.onDevice(place)).placed.keys()) {
    const shown = shelf.products().get(productId);
    // 移したものは、移した先へ付け替える
    if (shown && isPurged(shown) && !movedToOf(shown)) await store.place(place, productId, null);
    const product = shown && latestOf(shown)?.product;
    // 開けないか、まだ受け取っていない
    if (!shown || !product) continue;
    const files = product.deletedAt === undefined ? filesInUse(product as Product) : [];
    const ids = files.map(({ id }) => id);
    const listed = (await store.onDevice(place)).placed.get(productId);
    // ほかの製品を取りに行く間に、選ぶのをやめた
    if (!listed) continue;
    if (ids.join() !== listed.join() && !(await store.renewPlaced(place, productId, ids))) continue;
    for (const file of files) {
      if (shown.pending?.files.some(({ id }) => id === file.id)) continue;
      let device = await store.onDevice(place);
      if (!device.placed.has(productId)) break;
      if (isOnDevice(device, file)) continue;
      const failed = failures.get(file.id) ?? 0;
      if (failed >= MAX_FAILURES) {
        isGivenUp = true;
        continue;
      }
      // 小さいものなら、まだ入るかもしれない
      if (!(await store.makeRoom(encryptedBytes(file.size)))) {
        isShort = true;
        continue;
      }
      // 端末に書けず、メモリに置いていた分は、取り直さない
      if (!(await held.moveToDevice([file.id], { unsent: false }))) return 'not-kept';
      device = await store.onDevice(place);
      if (!current()) return null;
      if (!device.placed.has(productId)) break;
      if (isOnDevice(device, file)) {
        changed();
        continue;
      }
      const opened = await fetch(productId, file);
      if (!current()) return null;
      changed();
      if (opened.status === 'opened') {
        device = await store.onDevice(place);
        // 書けないのに、続けて取りに行かない
        if (device.placed.has(productId) && !isOnDevice(device, file)) return 'not-kept';
      } else if (STOPS.includes(opened.problem)) return opened.problem as LibraryErrorCode;
      else if (opened.problem === 'trouble') {
        failures.set(file.id, failed + 1);
        troubles += 1;
        if (troubles >= MAX_FAILURES) return 'trouble';
      } else if (opened.problem !== 'unsent') {
        failures.set(file.id, MAX_FAILURES);
        isGivenUp = true;
      }
    }
  }
  if (troubles > 0) return 'trouble';
  if (isShort) return 'not-kept';
  return isGivenUp ? 'given-up' : null;
}

export const movedToOf = ({ copy }: Pick<Shown, 'copy'>): MovedTo | undefined =>
  copy?.state.record === null ? copy.state.movedTo : undefined;

const isPurged = ({ copy, pending }: Shown): boolean => copy?.state.record === null && !pending;
