import type { AgentToken } from '@torisetsu/crypto';
import {
  type CalendarDate,
  dateInJapan,
  isSameName,
  type Product,
  similarTo,
  withShownPrice,
} from '@torisetsu/domain/library';
import { openCursorWithState, sealCursor } from './cursor.ts';
import { type EditProductRefusal, isEditable, writeEdit } from './edit-product.ts';
import type { AgentSession, EditAction, McpDependencies, SealedProduct } from './ports.ts';
import { priceShower, type ShowPrices } from './price-sheets.ts';
import { openPage, type ReadRefusal, summaryOf } from './products.ts';
import { type AnyProduct, HIDDEN, type LimitedKind, openProduct } from './records.ts';
import { openVaultKeys, type VaultKeys } from './session.ts';

// 名前か ID で指された 1 つに、記録を 1 つ足す道具 (`record_purchase`・`record_stock`・`record_care`・`record_fuel`・`record_trade`) と、積立を決める `set_fund_plan` が、同じに行うこと。
// 決まりは docs/stage-4.md の「買った記録を足す」

/** 探した後か読んだ後に、ほかの書き込みが挟まったら、確かめ直して、もう 1 度だけ書く */
export const MAX_ATTEMPTS = 2;

const HOUR = 60 * 60_000;

/** 日付を省いた呼び出しは、日付が変わってから送り直されることがあるので、1 時間前の日付から二重とみなす */
export const duplicatesSince = (on: string | undefined, at: number): CalendarDate =>
  on === undefined ? dateInJapan(at - HOUR) : (on as CalendarDate);

interface Opened {
  readonly sealed: SealedProduct;
  readonly product: AnyProduct;
}

/** どこまで見たか。1 回で読めない保管庫では、続きに引き継ぐ。候補の中身は、見つけた回に返してある */
export interface SearchPlace {
  readonly after: number;
  /** 同じ名前のもの */
  readonly sameId: string | undefined;
  /** 似た名前のものがあったか */
  readonly hasSimilar: boolean;
}

/** 名前で見つけた 1 つか、ID で渡されたもの */
export interface Target {
  readonly id: string;
  /** もう開いてあれば、1 度目は読み直さない */
  readonly opened?: Opened | undefined;
  /** 名前で探したとき、書く直前に名前が変わっていないかを確かめる */
  readonly isTarget?: ((product: AnyProduct) => boolean) | undefined;
}

/** @returns `cursor` が使えなければ undefined */
export const startSearch = async (
  session: AgentSession,
  keys: VaultKeys,
  cursor: string | undefined,
  asked: readonly unknown[],
): Promise<SearchPlace | undefined> =>
  cursor === undefined
    ? { after: 0, sameId: undefined, hasSimilar: false }
    : openPlace(session, keys, cursor, asked);

type SearchResult = { readonly unreadable: number } & (
  | { readonly status: 'found'; readonly target: Target }
  | { readonly status: 'missing'; readonly next: SearchPlace }
  | { readonly status: 'ambiguous'; readonly candidates: readonly Summary[] }
  | {
      readonly status: 'unfinished';
      readonly candidates: readonly Summary[];
      readonly cursor: string;
    }
);
type Summary = ReturnType<typeof summaryOf>;

/** 1 回で読める分だけを、名前で探す。最後まで見て、1 つに決まれば 'found' */
export async function searchByName(
  { sessions, products }: McpDependencies,
  session: AgentSession,
  keys: VaultKeys,
  {
    name,
    holds,
    asked,
    at,
    shows,
  }: {
    readonly name: string;
    /** 探す種類か */
    readonly holds: (product: AnyProduct) => boolean;
    /** `cursor` を結び付ける引数 */
    readonly asked: readonly unknown[];
    readonly at: number;
    /** いつもは見せない種類のうち、探すもの */
    readonly shows?: readonly LimitedKind[] | undefined;
  },
  place: SearchPlace,
): Promise<SearchResult | { readonly refusal: ReadRefusal }> {
  const page = await products.page(session, place.after, at);
  if (!page) return { refusal: await sessions.whyClosed(session, at) };
  const today = dateInJapan(at);
  const all = await openPage(session, keys, page.products, today, shows);
  const unreadable = all.filter(({ product }) => !product).length;
  const found = all.flatMap(({ sealed, product }) =>
    product && holds(product) ? [{ sealed, product }] : [],
  );
  const { isSame, isSimilar } = matcherOf(name);
  const same = found.filter(({ product }) => isSame(product));
  const similar = found.filter(({ product }) => isSimilar(product));
  const shown = [...same, ...similar].map(({ product }) => product);
  const show = await priceShower(products, session, keys, shown, at);
  const summaries = (some: readonly Opened[]) =>
    some.map(({ sealed, product }) => summaryOf(sealed, show(sealed.id, product), today));

  const sameIds = new Set([
    ...(place.sameId === undefined ? [] : [place.sameId]),
    ...same.map((each) => each.sealed.id),
  ]);
  if (sameIds.size > 1) {
    return { status: 'ambiguous', candidates: summaries(same), unreadable } as const;
  }
  const [sameId] = sameIds;
  const hasSimilar = place.hasSimilar || similar.length > 0;
  const last = page.products.at(-1);
  if (page.more && last) {
    const state = [sameId ?? null, hasSimilar];
    return {
      status: 'unfinished',
      candidates: summaries([...same, ...similar]),
      cursor: await sealCursor(session, keys.current, last.change, asked, state),
      unreadable,
    } as const;
  }
  if (sameId !== undefined) {
    const target: Target = { id: sameId, opened: same[0], isTarget: isSame };
    return { status: 'found', target, unreadable } as const;
  }
  if (hasSimilar) {
    return { status: 'ambiguous', candidates: summaries(similar), unreadable } as const;
  }
  const next: SearchPlace = { after: page.latest, sameId, hasSimilar };
  return { status: 'missing', next, unreadable } as const;
}

/** 前の回で見つけたものが、名前を変えたか消えた。同じ `cursor` では、何度呼ばれても進めない */
export const isGone = (
  result: object | { readonly refusal: string },
  cursor: string | undefined,
): boolean =>
  cursor !== undefined &&
  'refusal' in result &&
  (result.refusal === 'busy' || result.refusal === 'not-found');

type Written = Exclude<
  Awaited<ReturnType<typeof writeEdit>>,
  'conflict' | { readonly refusal: unknown }
>;

/** 書く中身か、書かずに返すもの */
export type RecordPlan<Refusal extends string, Answer extends object, Done extends object> =
  | { readonly refusal: Refusal }
  | { readonly answer: Answer }
  | {
      readonly after: Product;
      readonly done: (written: Written) => Done;
      /** なければ 'edit'。消すか、空にするなら 'empty' */
      readonly action?: Exclude<EditAction, 'delete'>;
      /** 値の違いからは分からない、人に確かめてもらう項目 */
      readonly unchecked?: readonly string[];
    };

/** 1 つを開いて、`plan` のとおりに書く。読んだ後に変わっていたら、読み直して、`plan` からやり直す */
export async function recordInto<
  Refusal extends string,
  Answer extends object,
  Done extends object,
>(
  dependencies: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  keys: VaultKeys,
  { id, opened: found, isTarget = () => true }: Target,
  at: number,
  /** `show` は、見せるものに、まとめて入れた値段を合わせる */
  plan: (
    product: Product,
    sealed: SealedProduct,
    show: ShowPrices,
  ) => RecordPlan<Refusal, Answer, Done>,
  /** 記録を入れられない種類なら、断る理由 */
  refusalOf: (product: AnyProduct) => Refusal | undefined,
  shows?: readonly LimitedKind[],
): Promise<{ readonly refusal: Refusal | ReadRefusal | EditProductRefusal } | Answer | Done> {
  const { sessions, products } = dependencies;
  let opened = found;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (!opened) {
      const sealed = await products.find(session, id, at);
      if (sealed === undefined) return { refusal: await sessions.whyClosed(session, at) };
      if (!sealed || sealed.deleted) return { refusal: 'not-found' };
      const product = await openProduct(session, keys, sealed, dateInJapan(at), shows);
      if (product === HIDDEN) return { refusal: 'not-found' };
      if (!product) return { refusal: 'unreadable' };
      opened = { sealed, product };
    }
    const { sealed, product } = opened;
    const refusal = refusalOf(product);
    if (refusal) return { refusal };
    if (!isTarget(product)) return { refusal: 'busy' };
    if (!isEditable(product)) return { refusal: 'unreadable' };

    const show = await priceShower(products, session, keys, [product], at);
    const planned = plan(product, sealed, show);
    if ('refusal' in planned) return planned;
    if ('answer' in planned) return planned.answer;
    const written = await writeEdit(dependencies, session, token, keys, {
      ...{ id, version: sealed.version, action: planned.action ?? 'edit', at },
      ...{ before: product, after: withShownPrice(planned.after, show(id, planned.after)) },
      unchecked: planned.unchecked,
    });
    if (written === 'conflict') {
      opened = undefined;
      continue;
    }
    return 'refusal' in written ? written : planned.done(written);
  }
  return { refusal: 'busy' };
}

/** 新しいものを作らない道具の、はじめから終わりまで。`id` か `name` の、片方だけがある */
export async function recordToNamed<
  Refusal extends string,
  Answer extends object,
  Done extends object,
>(
  dependencies: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  {
    id,
    name,
    on,
    cursor,
  }: {
    readonly id?: string | undefined;
    readonly name?: string | undefined;
    readonly on?: string | undefined;
    readonly cursor?: string | undefined;
  },
  {
    asked,
    holds,
    otherwise,
    plan,
    shows,
  }: {
    /** `cursor` を結び付ける引数 */
    readonly asked: readonly unknown[];
    /** 記録を入れられる種類か */
    readonly holds: (product: AnyProduct) => boolean;
    /** 入れられない種類を断る理由 */
    readonly otherwise: Refusal;
    readonly plan: (
      product: Product,
      sealed: SealedProduct,
      at: number,
      today: CalendarDate,
      show: ShowPrices,
    ) => RecordPlan<Refusal, Answer, Done>;
    /** いつもは見せない種類のうち、記録を入れるもの */
    readonly shows?: readonly LimitedKind[];
  },
) {
  const { sessions, now } = dependencies;
  const at = now();
  const today = dateInJapan(at);
  // 引数の間違いなので、回数に数えない
  if (on !== undefined && on > today) return { refusal: 'future-date' } as const;
  if (!session.canWrite) return { refusal: 'view-only' } as const;
  const counted = await sessions.countCall(session, at);
  if (counted !== 'counted') return { refusal: counted };

  const keys = await openVaultKeys(session, token);
  const record = (target: Target) =>
    recordInto(
      ...([dependencies, session, token, keys, target, at] as const),
      (product, sealed, show) => plan(product, sealed, at, today, show),
      (product) => (holds(product) ? undefined : otherwise),
      shows,
    );
  if (id !== undefined) return record({ id });
  if (name === undefined) throw new Error('no target');

  const place = await startSearch(session, keys, cursor, asked);
  if (!place) return { refusal: 'cursor-mismatch' } as const;
  const found = await searchByName(
    dependencies,
    session,
    keys,
    { name, holds, asked, at, shows },
    place,
  );
  if ('refusal' in found) return found;
  const { unreadable } = found;
  if (found.status === 'missing') return { status: 'missing', unreadable } as const;
  if (found.status !== 'found') return found;
  const result = await record(found.target);
  if (!('refusal' in result)) return { ...result, unreadable };
  return isGone(result, cursor) ? ({ refusal: 'cursor-mismatch' } as const) : result;
}

/** 名前か呼び名で比べる。同じかどうかも、画面の検索と同じく、全角と半角などの違いを見ない */
function matcherOf(name: string) {
  const isLike = similarTo({ name });
  const namesOf = ({ name: own, nickname }: AnyProduct) =>
    nickname === undefined ? [own] : [own, nickname];
  const isSame = (product: AnyProduct) => namesOf(product).some((other) => isSameName(name, other));
  return {
    isSame,
    isSimilar: (product: AnyProduct) =>
      !isSame(product) && namesOf(product).some((other) => isLike({ name: other })),
  };
}

const ID = /^[0-9a-f-]{36}$/;

/** 共有の保管庫では、一緒に使う人も同じ鍵を持つので、引き継ぐものの形も確かめる */
async function openPlace(
  session: AgentSession,
  keys: VaultKeys,
  cursor: string,
  asked: readonly unknown[],
): Promise<SearchPlace | undefined> {
  const opened = await openCursorWithState(session, keys.current, cursor, asked);
  if (!opened || !Array.isArray(opened.state)) return undefined;
  const [sameId, hasSimilar] = opened.state as unknown[];
  if (typeof hasSimilar !== 'boolean') return undefined;
  if (sameId !== null && !(typeof sameId === 'string' && ID.test(sameId))) return undefined;
  return { after: opened.after, sameId: sameId ?? undefined, hasSimilar };
}
