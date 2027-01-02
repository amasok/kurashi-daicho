import { type NewerProduct, type Product, replaceFiles } from '@torisetsu/domain/library';
import { type FileShelf, toUnsent } from './files.ts';
import { heldMark } from './held.ts';
import { idFrom } from './ids.ts';
import { isPending, rewrite, withoutPending } from './outbox.ts';
import { withTargetsIn } from './moving.ts';
import { documentsWith, type LostDocument } from './sender.ts';
import { editable, EMPTY, latestOf, type Shelf, type Shown } from './shelf.ts';
import type { WriteProblem } from './state.ts';

/** もう入っていない保管庫に残った、送っていない変更 */
export interface Leftover {
  readonly id: string;
  readonly vaultId: string;
  /** 開けなければ null */
  readonly product: Product | NewerProduct | null;
  /** 見せた内容の印 */
  readonly seen: string;
}

/** 消す変更は、もう入っていない保管庫では、決めてもらうことがない */
const isWorthKeeping = (shown: Shown): boolean =>
  isPending(shown) && latestOf(shown)?.product.deletedAt === undefined;

/** もう入っていない保管庫の、控えを消す。送っていない変更だけが残る */
export async function keepUnsentOnly(shelf: Shelf): Promise<void> {
  await shelf.change('all', ({ products }) => {
    const put = [...products.values()].flatMap((shown) => {
      if (isWorthKeeping(shown) && !shown.copy && !shown.unread) return [];
      const kept = isWorthKeeping(shown) ? shown : withoutPending(shown);
      return [{ ...kept, copy: null, unread: null, contents: { ...kept.contents, copy: null } }];
    });
    return Promise.resolve(put.length > 0 ? { put, position: () => null } : null);
  });
}

export const leftoversOf = (shelf: Shelf): readonly Leftover[] =>
  [...shelf.products().values()].filter(isPending).map((shown) => ({
    id: shown.id,
    vaultId: shelf.vault.id,
    product: latestOf(shown)?.product ?? null,
    seen: heldMark(shown),
  }));

interface Place {
  readonly shelf: Shelf;
  readonly files: FileShelf;
}

/**
 * 送れない変更を、自分だけの保管庫に、新しい製品として入れる。書類は、この端末にあるものだけを、
 * 新しい ID と鍵で暗号化し直す。別の保管庫から入れるなら、対象も外れる。入れてから、元の変更を消す
 * @param shelves 開いている保管庫。続けて移した対象をたどる
 * @param withPrices 見えている値段を記録に写す。ID が変わると、値段の記録から引けなくなるため
 * @param placed 新しい製品として入れた。元を消す前に呼ぶ
 * @returns `lost` は、端末になくて入らなかった書類。`problem` は、入れたが、元の変更を消せなかった理由
 */
export async function moveOut(
  id: string,
  seen: string,
  from: Place,
  to: Place,
  shelves: readonly Shelf[],
  withPrices: (product: Product) => Product,
  placed: (newId: string) => void,
): Promise<
  WriteProblem | { readonly lost: readonly LostDocument[]; readonly problem: WriteProblem | null }
> {
  const shown = from.shelf.products().get(id);
  if (!shown || heldMark(shown) !== seen) return 'changed';
  const latest = editable(latestOf(shown));
  if (!latest || latest.deletedAt !== undefined) return 'locked';
  const product = withTargetsIn(withPrices(latest), {
    ...{ from: from.shelf, to: to.shelf, shelves },
  });
  const newId = await idFrom(`${from.shelf.vault.id} ${seen}`);
  const finish = async (lost: readonly LostDocument[]) => {
    placed(newId);
    return { lost, problem: await dropLeftover(from.shelf, id, seen) };
  };
  // 前に入れて、元の変更を消せなかった
  if (to.shelf.products().has(newId)) return finish([]);
  const replaced = new Map<string, Awaited<ReturnType<FileShelf['seal']>>>();
  const added = () => [...replaced.values()].flatMap((file) => file ?? []);
  const giveUp = async (problem: WriteProblem) => {
    await to.files.drop(added().map((file) => file.id));
    return problem;
  };
  for (const file of product.documents.flatMap(({ files }) => files)) {
    if (replaced.has(file.id)) continue;
    let fresh: Awaited<ReturnType<FileShelf['seal']>>;
    try {
      const plain = await from.files.open(file);
      fresh = plain && (await to.files.seal(plain, file));
      // 開けたのに置けないのは、空きがないため。書類を外さずに、やめる
      if (plain && !fresh) return await giveUp('not-kept');
    } catch {
      return giveUp('not-kept');
    }
    replaced.set(file.id, fresh);
  }
  const fresh: Shown = {
    ...{ id: newId, copy: null, unread: null, pending: null },
    contents: EMPTY,
  };
  const files = added().map(toUnsent);
  const put = await rewrite(to.shelf.vault, fresh, replaceFiles(product, replaced), { files });
  if (put.pending?.refused === 'unreadable') return giveUp('unreadable');
  let isThere = false as boolean;
  const outcome = await to.shelf.change(
    [newId],
    ({ products }) => {
      isThere = products.has(newId);
      return Promise.resolve(isThere ? null : { put: [put] });
    },
    { mustKeep: true },
  );
  if (isThere) {
    // 重なって押された。先のほうが入れたので、こちらのファイルは使わない
    await to.files.drop(files.map((file) => file.id));
    return finish([]);
  }
  if (outcome !== 'done') return giveUp(outcome === 'failed' ? 'not-kept' : 'trouble');
  const missing = [...replaced].flatMap(([fileId, file]) => (file ? [] : [fileId]));
  return finish(documentsWith(product, missing));
}

/** 本人が決めた。送れない変更を捨てる */
export async function dropLeftover(
  shelf: Shelf,
  id: string,
  seen: string,
): Promise<WriteProblem | null> {
  let isChanged = false as boolean;
  const outcome = await shelf.change(
    [id],
    ({ products }) => {
      const shown = products.get(id);
      isChanged = !shown || heldMark(shown) !== seen;
      return Promise.resolve(shown && !isChanged ? { put: [withoutPending(shown)] } : null);
    },
    { mustKeep: true },
  );
  if (isChanged) return 'changed';
  return outcome === 'done' ? null : outcome === 'failed' ? 'not-kept' : 'trouble';
}
