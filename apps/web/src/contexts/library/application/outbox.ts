import {
  type CalendarDate,
  type Disposal,
  type Conflict,
  expiredDocuments,
  filesInUse,
  fittedRecord,
  itemsToCheck,
  markItemChecked,
  MAX_FILES,
  MAX_LIVE_RECORD_BYTES,
  type MergeResult,
  mergeProducts,
  type NewerProduct,
  type Product,
  isKnownFormat,
  parseProduct,
  sameContent,
  type Side,
  type ProductDocument,
  withoutExpired,
} from '@torisetsu/domain/library';
import { BEFORE_MOVE, contentMark, recordMark } from './held.ts';
import type { Copy, MovedTo, Pending, RefusedCode, SealedRecord, UnsentFile } from './ports.ts';
import { type OpenedProduct, type RecordVault, sealRecord } from './records.ts';
import { editable, hasUnread, latestOf, opened, type Shown } from './shelf.ts';

/** 人が選んだもの。`conflicts` の key ごとに、残す側 */
export type Choices = Readonly<Partial<Record<string, Side>>>;

/** 送信待ちを、次にどうするか */
export type Decision =
  /** そのまま送る */
  | { readonly step: 'send' }
  /** サーバーのいまの記録と同じ。送らずに片付ける */
  | { readonly step: 'settled' }
  /** サーバーのいまの記録とまとめた。作り直してから送る */
  | { readonly step: 'rewrite'; readonly product: Product }
  /** 人に選んでもらう */
  | { readonly step: 'choose'; readonly conflicts: readonly Conflict[]; readonly theirs: Product }
  /** 別の保管庫へ移してある。送信待ちを、移した先へ付け替えるまで送らない */
  | { readonly step: 'moved'; readonly to: MovedTo }
  /** サーバーにない。登録し直すか、捨てるかを選んでもらう */
  | { readonly step: 'gone' }
  | { readonly step: 'update-required' }
  /** サーバーのいまの記録を、まだ受け取っていないか読めない */
  | { readonly step: 'wait' };

/**
 * docs/stage-3.md の「変更の重なり」の表。
 * @param complete 最後まで受け取っている。まだなら、控えがなくても、サーバーにないとは言えない
 */
export function decide(shown: Shown, complete: boolean, choices: Choices = {}): Decision {
  const { copy, pending, contents } = shown;
  if (!pending || !contents.mine) return { step: 'wait' };
  // 前に送ったものが書けたかどうかを、先に確かめる。知らない形の記録は、使っているファイルが
  // 分からず、送るとファイルが外れるので、送らない
  if (pending.started) return { step: editable(contents.mine) ? 'send' : 'update-required' };
  if (hasUnread(shown)) return { step: 'wait' };
  const { base, review } = pending;
  if (!copy) {
    if (!base && !review) return { step: 'send' };
    return { step: complete ? 'gone' : 'wait' };
  }
  const mine = editable(contents.mine);
  if (copy.state.record === null) {
    const { movedTo } = copy.state;
    if (movedTo) return mine ? { step: 'moved', to: movedTo } : { step: 'update-required' };
    return { step: mine?.deletedAt === undefined ? 'gone' : 'settled' };
  }
  const theirs = editable(contents.copy);
  if (!mine || !theirs) return { step: 'update-required' };
  const known = !review && base?.generation === copy.generation ? base : null;
  const isMoved = known?.version === BEFORE_MOVE;
  if (known && !isMoved && known.version > copy.state.version) return { step: 'wait' };
  if (known?.version === copy.state.version) {
    return { step: sameContent(mine, theirs) ? 'settled' : 'send' };
  }
  const versions = { base: known && editable(contents.base), mine, theirs };
  const merged = merge(versions, choices);
  if (merged.status === 'update-required') return { step: 'update-required' };
  if (merged.status === 'conflicted') {
    return { step: 'choose', conflicts: merged.conflicts, theirs };
  }
  return sameContent(merged.product, theirs)
    ? { step: 'settled' }
    : { step: 'rewrite', product: merged.product };
}

export const isPending = ({ pending }: Shown): boolean => pending !== null;

/** 3 つの記録をまとめる。消すほうに決まったら、ほかの変更を混ぜない */
export function merge(
  versions: { base: Product | null; mine: Product; theirs: Product },
  choices: Choices = {},
): MergeResult {
  const { theirs } = versions;
  // 捨てるなら、まだ送っていない変更は送らない
  const discarded = (deletedAt: number): MergeResult => ({
    status: 'merged',
    product: theirs.deletedAt === undefined ? withDeletion(theirs, deletedAt) : theirs,
  });
  const result = mergeProducts(versions, choices);
  if (result.status === 'update-required') return result;
  if (result.status === 'merged') {
    const { deletedAt } = result.product;
    return deletedAt === undefined ? result : discarded(deletedAt);
  }
  // 消すと決まれば、ほかの項目は聞かない
  const chosen = choices.deletion && versions[choices.deletion].deletedAt;
  if (chosen !== undefined) return discarded(chosen);
  return result;
}

/** ほかの項目には触らない。直した日時も変えない */
export function withDeletion(product: Product, deletedAt: number | null): Product {
  const marked = { ...product };
  delete marked.deletedAt;
  // 消したときに付いた印だけなら外す。残すと、上限に近い記録は大きすぎて戻せない
  if (
    deletedAt === null &&
    marked.agent?.action === 'edited' &&
    itemsToCheck(marked).length === 0
  ) {
    delete marked.agent;
  }
  return deletedAt === null ? marked : { ...marked, deletedAt };
}

/** 手放した記録だけを変える。前の画面で取り消して、日のないまま残ったものも片付ける。人がするので、確かめたことにする */
export function withDisposal(
  product: Product,
  disposedOn: CalendarDate | null,
  editedAt: number,
  disposal: Disposal = {},
): Product {
  const checked = markItemChecked(markItemChecked(product, 'disposedOn'), 'disposal');
  const marked = { ...checked, editedAt };
  delete marked.disposedOn;
  delete marked.disposal;
  if (disposedOn === null) return marked;
  const isBlank = Object.keys(disposal).length === 0;
  return { ...marked, disposedOn, ...(!isBlank && { disposal }) };
}

/**
 * もう戻せないと、サーバーの時計で分かる書類
 * @param checkedAt 控えが最新だと確かめた日時。まだ確かめていなければ null
 */
export function expiredOf(
  { copy, unread, contents }: Shown,
  checkedAt: number | null,
): readonly ProductDocument[] {
  const product = editable(contents.copy);
  // 自分が書いただけの控えの日時は、端末の時計
  if (!copy || copy.written || unread || !product || checkedAt === null) return [];
  return expiredDocuments({ product, changedAt: copy.state.changedAt, checkedAt });
}

/**
 * 人が直したついでに、もう戻せない書類を外す。それだけのために送ることはしない。
 * 違う所をすべて人に選んでもらう間は、選ぶものを増やさないように、外さない
 */
export const tidied = (shown: Shown, product: Product, checkedAt: number | null): Product =>
  shown.pending?.review ? product : withoutExpired(product, expiredOf(shown, checkedAt));

/** サーバーの、いまの記録を元にする */
const baseOf = (copy: Copy | null): Pending['base'] => {
  if (!copy || copy.state.record === null) return null;
  const { generation, state } = copy;
  const { version, keyVersion, record } = state;
  return { generation, version, keyVersion, record };
};

/** 送信待ちを、`product` を送るものに作り直す。元は、サーバーのいまの記録にする */
export async function rewrite(
  vault: RecordVault,
  shown: Shown,
  product: Product | NewerProduct,
  { review = false, files = [] }: { review?: boolean; files?: readonly UnsentFile[] } = {},
): Promise<Shown> {
  const base = review ? null : baseOf(shown.copy);
  const version = (base?.version ?? 0) + 1;
  return waiting(vault, shown, base, version, product, { review, files });
}

/**
 * 送信待ちを、保管庫のいまの鍵で暗号化し直す。中身も元の版も変えない。
 * 前の鍵で送ったものと取り違えないように、送信の ID は新しくする
 */
export async function reseal(vault: RecordVault, shown: Shown): Promise<Shown> {
  const { pending, contents } = shown;
  if (!pending || pending.started || !contents.mine) return shown;
  // 見たことのある版より、前の鍵には戻さない
  if (pending.mine.keyVersion >= vault.keyVersion) return shown;
  const sealed = await sealRecord(vault, shown.id, pending.mine.version, contents.mine.product);
  const mine = { ...sealed, writeId: crypto.randomUUID() };
  const sameAs = { now: recordMark(mine.record), first: contentMark(pending) };
  return { ...shown, pending: { ...pending, revision: crypto.randomUUID(), mine, sameAs } };
}

/**
 * 直している間に、別の保管庫へ移されていた。移した先でまとめられるように、直し始めたときの内容を元にして
 * 送信待ちに置く
 */
export async function enqueueMoved(
  vault: RecordVault,
  shown: Shown,
  { start, product }: { readonly start: Product; readonly product: Product },
): Promise<Shown> {
  const { copy } = shown;
  if (!copy) return shown;
  const version = Math.max(1, copy.state.version - 1);
  const base = {
    generation: copy.generation,
    ...(await sealRecord(vault, shown.id, version, start)),
  };
  const queued = await waiting(vault, shown, base, version + 1, product, { review: false });
  return { ...queued, contents: { ...queued.contents, base: opened(start) } };
}

/** まだ送っていないファイルのうち、これから送る記録が指しているもの */
function unsentFiles(
  files: readonly UnsentFile[],
  products: readonly (Product | NewerProduct | null)[],
): readonly UnsentFile[] {
  const used = new Set(products.flatMap((product) => (product ? fileIdsOf(product) : [])));
  return [...new Map(files.map((file) => [file.id, file])).values()].filter(({ id }) =>
    used.has(id),
  );
}

/** 消した書類のファイルも入れる。戻せるように */
export const fileIdsOf = ({ documents }: Pick<Product, 'documents'>): string[] =>
  documents.flatMap(({ files }) => files.map(({ id }) => id));

/** 前の送信待ちと同じ中身なら、中身の印を引き継ぐ。まとめて変わったものには引き継がない */
function sameAsBefore(
  shown: Shown,
  product: Product | NewerProduct,
  { record }: SealedRecord,
): Pick<Pending, 'sameAs'> {
  const before = shown.pending && latestOf(shown);
  if (!shown.pending || !before) return {};
  return sameContent(before.product as Product, product as Product)
    ? { sameAs: { now: recordMark(record), first: contentMark(shown.pending) } }
    : {};
}

async function waiting(
  vault: RecordVault,
  shown: Shown,
  base: Pending['base'],
  version: number,
  edited: Product | NewerProduct,
  { review, files = [] }: { review: boolean; files?: readonly UnsentFile[] },
): Promise<Shown> {
  const product = fitted(edited);
  const sealed = await sealRecord(vault, shown.id, version, product);
  // 読めない形のものは、大きさを直しても送れない
  const refused = !isReadable(product)
    ? 'unreadable'
    : isTooLarge(product, sealed.record.length)
      ? 'too-large'
      : hasTooManyFiles(product)
        ? 'too-many-files'
        : null;
  const { contents } = shown;
  const sameBase = shown.pending?.base === base;
  return {
    ...shown,
    pending: {
      revision: crypto.randomUUID(),
      base,
      mine: { ...sealed, writeId: crypto.randomUUID() },
      started: null,
      next: null,
      review,
      refused,
      files: unsentFiles([...(shown.pending?.files ?? []), ...files], [product]),
      ...sameAsBefore(shown, product, sealed),
    },
    contents: {
      ...contents,
      base: base && (sameBase ? contents.base : contents.copy),
      mine: opened(product),
      next: null,
    },
  };
}

/**
 * 何を足したときも、大きすぎると断る前に、古い給油をまとめる (docs/care.md)。知らない形の記録は変えない。
 * まとめると読めなくなるなら、まとめない。端末に残した変更を、開けない形に置き換えないため
 */
function fitted(product: Product | NewerProduct): Product | NewerProduct {
  if (!isKnownFormat(product)) return product;
  const smaller = fittedRecord(product);
  return smaller === product || isReadable(smaller) ? smaller : product;
}

/**
 * 送った後に、どの端末でも読み直せるか。読めないものを送ると、記録ごと開けなくなる。
 * 新しい画面が書いた形は、この画面では確かめられないので、開けたときのまま信じる
 */
export const isReadable = (product: Product | NewerProduct): boolean =>
  !isKnownFormat(product) || parseProduct(JSON.stringify(product)).status === 'editable';

// 消す印の分は空けてあるので、消すときは確かめない
const isTooLarge = ({ deletedAt }: Product | NewerProduct, bytes: number) =>
  deletedAt === undefined && bytes > MAX_LIVE_RECORD_BYTES;

const hasTooManyFiles = (product: Product | NewerProduct): boolean =>
  product.deletedAt === undefined && filesInUse(product as Product).length > MAX_FILES;

/**
 * 保存した内容を、送信待ちに入れる。送り始めた後なら「次」に置く
 * @param product いま端末にある記録に、まとめ終わったもの
 * @param files 一緒に足した、まだ送っていないファイル
 */
export async function enqueue(
  vault: RecordVault,
  shown: Shown,
  product: Product,
  files: readonly UnsentFile[] = [],
): Promise<Shown> {
  const { pending, copy } = shown;
  if (!pending) {
    const current = editable(shown.contents.copy);
    // 何も変わっていなければ、送らない
    return current && sameContent(current, product)
      ? shown
      : rewrite(vault, shown, product, { files });
  }
  if (pending.started) {
    const later = fitted(product);
    const next = await sealRecord(vault, shown.id, pending.mine.version + 1, later);
    return {
      ...shown,
      pending: {
        ...pending,
        revision: crypto.randomUUID(),
        next,
        ...(!isReadable(later) && { refused: 'unreadable' as const }),
        ...sameAsBefore(shown, later, next),
        files: unsentFiles(
          [...pending.files, ...files],
          [shown.contents.mine?.product ?? null, product],
        ),
      },
      contents: { ...shown.contents, next: opened(later) },
    };
  }
  const { base, mine, review } = pending;
  const before = editable(shown.contents.base);
  const unmoved =
    copy?.generation === base?.generation && copy?.state.version === base?.version && !review;
  // 元に戻しただけなら、送るものがない
  if (before && unmoved && sameContent(before, product)) return withoutPending(shown);
  return waiting(vault, shown, base, mine.version, product, { review, files });
}

/**
 * 端末に置く前に断る理由。直せば保存できる
 * @param before 変える前の製品。まとめた結果、枚数か大きさの上限を超えたものは、減らせるように、増やすときだけ断る。
 * 減らした後もまだ大きすぎれば、収まるまでは、送らずに端末に残す
 */
export function saveProblem(
  { pending }: Shown,
  product: Product,
  before: Product | null,
): 'too-large' | 'too-many-files' | null {
  const count = before ? filesInUse(before).length : 0;
  if (hasTooManyFiles(product) && filesInUse(product).length > count) return 'too-many-files';
  const isLarge = pending?.next
    ? isTooLarge(product, pending.next.record.length)
    : pending?.refused === 'too-large';
  const isShrinking = before !== null && jsonBytes(product) < jsonBytes(before);
  return isLarge && !isShrinking ? 'too-large' : null;
}

const jsonBytes = (product: Product): number =>
  new TextEncoder().encode(JSON.stringify(product)).length;

/** まだ 1 度も送っていない書類。サーバーは、そのファイルを製品に付けていない */
export function isUnsentDocument({ pending, contents }: Shown, documentId: string): boolean {
  // 前に送ったものが書けたか分からない
  if (!pending || pending.review) return false;
  const { copy, base, mine } = contents;
  // 送り始めていれば、もう書けているかもしれない
  const known = [copy, base, pending.started ? mine : null];
  return !known.some((opened) => opened?.product.documents.some(({ id }) => id === documentId));
}

/** 1 度も送らないまま消した書類を、並びからなくす。残しても、ファイルがないので戻せない */
function withoutUnsent(shown: Shown, product: Product): Product {
  const unsent = new Set(shown.pending?.files.map(({ id }) => id));
  return {
    ...product,
    documents: product.documents.filter(
      ({ id, deletedAt, files }) =>
        deletedAt === undefined ||
        !files.some((file) => unsent.has(file.id)) ||
        !isUnsentDocument(shown, id),
    ),
  };
}

export const withoutPending = (shown: Shown): Shown => ({
  ...shown,
  pending: null,
  contents: { ...shown.contents, base: null, mine: null, next: null },
});

/**
 * 送ったものは書けていないと分かった。「次」があれば、それだけを残す
 * @param review 書けたかどうかを、もう確かめられない
 */
export async function unstart(
  vault: RecordVault,
  shown: Shown,
  { review = false }: { review?: boolean } = {},
): Promise<Shown> {
  const { pending, contents } = shown;
  if (!pending?.started) return shown;
  if (!pending.next && !review) {
    return {
      ...shown,
      pending: { ...pending, revision: crypto.randomUUID(), started: null },
    };
  }
  const latest = latestOf(shown);
  // 開けないものは、消さずに残す
  if (!latest) return shown;
  const { base, mine } = pending;
  const before = editable(contents.base);
  const deletedAt = latest.product.deletedAt;
  // 消すときは、まだ送っていない編集を混ぜない
  const product =
    before && before.deletedAt === undefined && deletedAt !== undefined
      ? withDeletion(before, deletedAt)
      : latest.product;
  const isReviewed = pending.review || review;
  const stopped = { ...shown, pending: { ...pending, started: null } };
  const left =
    editable(latest) && !isReviewed ? withoutUnsent(stopped, product as Product) : product;
  return waiting(vault, shown, base, mine.version, left, { review: isReviewed });
}

/** 送ったものが書けた。「次」があれば、書けた版を元にして、送信待ちに進める */
export function advancePending(shown: Shown, generation: number): Shown {
  const { pending, contents } = shown;
  if (!pending?.next) return withoutPending(shown);
  const { version, keyVersion, record } = pending.mine;
  const mine = editable(contents.mine);
  const sent = new Set(mine ? filesInUse(mine).map(({ id }) => id) : []);
  return {
    ...shown,
    pending: {
      revision: crypto.randomUUID(),
      base: { generation, version, keyVersion, record },
      mine: { ...pending.next, writeId: crypto.randomUUID() },
      started: null,
      next: null,
      review: false,
      refused: null,
      files: unsentFiles(
        pending.files.filter(({ id }) => !sent.has(id)),
        [contents.next?.product ?? null],
      ),
      ...(pending.sameAs && { sameAs: pending.sameAs }),
    },
    contents: { ...contents, base: contents.mine, mine: contents.next, next: null },
  };
}

export const refuse = (shown: Shown, refused: RefusedCode | null): Shown =>
  shown.pending
    ? { ...shown, pending: { ...shown.pending, revision: crypto.randomUUID(), refused } }
    : shown;

/**
 * 世代が変わった。手元のものと違えば、黙って替えずに、選んでもらう形にする
 * @param received サーバーにあるもの。`product` は、完全に消した印なら null。なければ null
 */
export async function reconcile(
  vault: RecordVault,
  before: Shown,
  received: { readonly copy: Copy; readonly product: OpenedProduct | null } | null,
): Promise<Shown | null> {
  const { pending } = before;
  const after: Shown = {
    ...before,
    copy: received?.copy ?? null,
    unread: null,
    contents: { ...before.contents, copy: received?.product ?? null },
  };
  // まだ一度も送っていない新しい製品は、前の世代と関わりがない
  if (pending && !pending.base && !pending.started && !pending.review) return after;
  const mine = latestOf(before);
  // 開けない送信待ちは、触らずに残す
  if (pending && !mine) return after;
  if (!mine) return received ? withoutPending(after) : null;
  const theirs = received?.product;
  const same = theirs
    ? sameContent(mine.product as Product, theirs.product as Product)
    : received !== null && mine.product.deletedAt !== undefined;
  if (same) return withoutPending(after);
  return rewrite(vault, after, mine.product, { review: true });
}
