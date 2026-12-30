import { filesInUse, type Product } from '@torisetsu/domain/library';
import { written } from './held.ts';
import { isPending } from './outbox.ts';
import { type LibraryApi, LibraryError, type ProductState } from './ports.ts';
import { resealRecord, sealRecord } from './records.ts';
import { editable, hasUnread, type Shelf, type Shown } from './shelf.ts';
import { isHiddenRecord } from './shown-prices.ts';

/** 1 日に書き直す数。1 日に書ける数を、使い切らないようにする */
export const DAILY_RENEWALS = 100;

type Old = Shown & {
  readonly copy: {
    readonly generation: number;
    readonly state: Extract<ProductState, { readonly keyVersion: number }>;
  };
};

/** 前の鍵のままで、書き直せる記録。送っていない変更があるものは、送れば新しい鍵になる */
const isOld = (shelf: Shelf, shown: Shown): shown is Old => {
  const { copy, contents } = shown;
  return (
    copy !== null &&
    copy.state.record !== null &&
    copy.state.keyVersion < shelf.vault.keyVersion &&
    !isPending(shown) &&
    !hasUnread(shown) &&
    // 値段の記録は、画面では直さないが、中身のまま書き直すことはできる
    (editable(contents.copy) !== null || isHiddenRecord(shown))
  );
};

export interface RenewalPorts {
  readonly api: Pick<LibraryApi, 'put'>;
  /** 今日の分を 1 つ使う。もう残っていなければ false */
  readonly take: () => Promise<boolean>;
  readonly receive: () => Promise<void>;
  /** 書き直せなかったもの。画面を開いている間は、もう試さない */
  readonly skipped: Set<string>;
  readonly current: () => boolean;
  readonly now: () => number;
}

export const hasOldRecords = (shelf: Shelf, skipped: ReadonlySet<string>): boolean =>
  shelf.kept() &&
  shelf.position()?.complete === true &&
  [...shelf.products().values()].some((shown) => isOld(shelf, shown) && !skipped.has(shown.id));

/**
 * 鍵を入れ替える前の記録を、同じ中身のまま、いまの鍵で書き直す。直した日時も変えず、ファイルは送らない
 * @returns `spent` は、今日の分を使い切った
 */
export async function renewRecords(
  shelf: Shelf,
  { api, take, receive, skipped, current, now }: RenewalPorts,
): Promise<{ readonly wrote: boolean; readonly spent: boolean }> {
  let wrote = false;
  const ids = [...shelf.products().keys()];
  for (const id of ids) {
    if (!current()) break;
    const shown = shelf.products().get(id);
    if (!shown || !isOld(shelf, shown) || skipped.has(id)) continue;
    if (!(await take())) return { wrote, spent: true };
    const { generation, state } = shown.copy;
    const product = shown.contents.copy?.product;
    if (!product) continue;
    const version = state.version + 1;
    const sealed = isHiddenRecord(shown)
      ? await resealRecord(shelf.vault, id, state, shelf.vault, id, version)
      : await sealRecord(shelf.vault, id, version, product);
    if (!sealed) continue;
    try {
      await api.put(shelf.vault.id, {
        ...{ productId: id, generation, writeId: crypto.randomUUID() },
        baseVersion: state.version,
        ...{ keyVersion: sealed.keyVersion, record: sealed.record },
        fileIds: filesInUse(product as Product).map((file) => file.id),
        deleted: product.deletedAt !== undefined,
      });
    } catch (error) {
      const code = error instanceof LibraryError ? error.code : 'trouble';
      if (code !== 'version-conflict') {
        // 続けても同じ理由で失敗する。次に受け取ったときに、また試す
        if (code === 'rejected' || code.startsWith('files-')) skipped.add(id);
        else break;
        continue;
      }
      // ほかの人が直していた。受け取った版がまだ前の鍵なら、次の機会に書き直す
      try {
        await receive();
      } catch {
        break;
      }
      continue;
    }
    wrote = true;
    const outcome = await shelf.change([id], ({ position, products }) => {
      const before = products.get(id);
      if (!before || position?.generation !== generation) return Promise.resolve(null);
      const { record, keyVersion } = sealed;
      const next = { ...state, version, changedAt: now(), record, keyVersion };
      const held = written(before, generation, next);
      return Promise.resolve(
        held === before ? null : { put: [{ ...held, contents: before.contents }] },
      );
    });
    if (outcome !== 'done') break;
  }
  return { wrote, spent: false };
}
