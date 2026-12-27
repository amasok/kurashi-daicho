import type { AgentToken, RecordKey } from '@torisetsu/crypto';
import {
  type CalendarDate,
  dateInJapan,
  documentsInUse,
  hasManual,
  type Kind,
  kindOf,
  linksOf,
  manualToFetch,
  matchesSearch,
  nearestDeadline,
  nearestWarranty,
  pictureOf,
  searchKeys,
  sitePictureToFetch,
  warrantyExpiry,
} from '@torisetsu/domain/library';
import { openCursor, sealCursor } from './cursor.ts';
import { entriesOf, payingNow, shownKind } from './entries.ts';
import type { AgentSession, McpDependencies, SealedProduct } from './ports.ts';
import { type AnyProduct, HIDDEN, openProduct } from './records.ts';
import { openRecordKey } from './session.ts';

// 返す項目は 1 つずつ選ぶ。記録をそのまま返すと、ファイルの ID と鍵や、後から足した項目が出てしまう

export interface ProductFilter {
  readonly query?: string | undefined;
  readonly expiresWithinDays?: number | undefined;
  readonly kind?: Kind | undefined;
  readonly waitingForManual?: boolean | undefined;
}

export type ReadRefusal =
  | 'unauthenticated'
  | 'daily-limit'
  | 'cursor-mismatch'
  /** ないか、消してある。ほかの人のものも同じ */
  | 'not-found'
  | 'unreadable';

const DAY = 24 * 60 * 60_000;

type Refused = { readonly refusal: ReadRefusal };

/** 1 回で読める分だけを探す。残りがあれば、続きの `cursor` を付ける */
export async function findProducts(
  { sessions, products, now }: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  {
    cursor,
    query,
    expiresWithinDays,
    kind,
    waitingForManual,
  }: ProductFilter & {
    readonly cursor?: string | undefined;
  },
) {
  const at = now();
  const counted = await sessions.countCall(session, at);
  if (counted !== 'counted') return { refusal: counted } satisfies Refused;

  const key = await openRecordKey(session, token);
  const asked = ['find_products', query, expiresWithinDays, waitingForManual, kind];
  const after = cursor === undefined ? 0 : await openCursor(session, key, cursor, asked);
  if (after === undefined) return { refusal: 'cursor-mismatch' } satisfies Refused;
  const page = await products.page(session, after, at);
  if (!page) return { refusal: 'unauthenticated' } satisfies Refused;

  const today = dateInJapan(at);
  const filter = {
    ...{ query, kind, waitingForManual },
    until: expiresWithinDays === undefined ? undefined : dateInJapan(at + expiresWithinDays * DAY),
  };
  const opened = await openPage(session, key, page.products);
  const found = opened.flatMap(({ sealed, product }) =>
    product && matches(product, filter, today) ? [summaryOf(sealed, product, today)] : [],
  );
  const unreadable = opened.filter(({ product }) => !product).length;
  const last = page.products.at(-1);
  return {
    products: found,
    /** 開けないか、新しすぎて読めないものの数 */
    unreadable,
    cursor: page.more && last ? await sealCursor(session, key, last.change, asked) : undefined,
  };
}

export async function getProduct(
  { sessions, products, now }: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  id: string,
) {
  const at = now();
  const counted = await sessions.countCall(session, at);
  if (counted !== 'counted') return { refusal: counted } satisfies Refused;
  const sealed = await products.find(session, id, at);
  if (sealed === undefined) return { refusal: 'unauthenticated' } satisfies Refused;
  if (sealed === null || sealed === 'deleted') return { refusal: 'not-found' } satisfies Refused;
  const product = await openProduct(session, await openRecordKey(session, token), sealed);
  if (product === HIDDEN) return { refusal: 'not-found' } satisfies Refused;
  return product
    ? detailOf(sealed, product, dateInJapan(at))
    : ({ refusal: 'unreadable' } satisfies Refused);
}

/** 開けないものは、`product` が undefined になる。見せないものは、並びに入れない */
export const openPage = async (
  session: AgentSession,
  key: RecordKey,
  products: readonly SealedProduct[],
) => {
  const opened = await Promise.all(
    products.map(async (sealed) => ({
      sealed,
      product: await openProduct(session, key, sealed),
    })),
  );
  return opened.flatMap(({ sealed, product }) => (product === HIDDEN ? [] : [{ sealed, product }]));
};

/** 画面と同じに探す。期限と説明書で絞るときは、手放したものを除く */
function matches(
  product: AnyProduct,
  {
    query,
    kind,
    until,
    waitingForManual,
  }: Omit<ProductFilter, 'expiresWithinDays'> & { readonly until: CalendarDate | undefined },
  today: CalendarDate,
): boolean {
  if (kind !== undefined && kindOf(product) !== kind) return false;
  if (query !== undefined && !matchesSearch(searchKeys(product), query)) return false;
  if (until !== undefined) {
    const nearest = nearestDeadline(product, today);
    if (!nearest || nearest.dueOn > until) return false;
  }
  return !waitingForManual || (product.disposedOn === undefined && !hasManual(product));
}

type Head = Pick<SealedProduct, 'id' | 'version'>;

/** 書類かリンクがなければ、取ってくる途中でも、説明書はまだない */
const manualStatusOf = (product: AnyProduct) =>
  hasManual(product)
    ? 'attached'
    : manualToFetch(product)
      ? 'found'
      : product.manual?.status === 'failed'
        ? 'failed'
        : 'none';

/** 製品の写真。分かれ方は、説明書と同じ */
const pictureStatusOf = (product: AnyProduct) =>
  pictureOf(product)
    ? 'attached'
    : sitePictureToFetch(product)
      ? 'found'
      : product.sitePicture?.status === 'failed'
        ? 'failed'
        : 'none';

function headOf({ id, version }: Head, product: AnyProduct) {
  const { name, nickname, maker, model, purchasedOn, disposedOn } = product;
  const manual = manualStatusOf(product);
  const kind = shownKind(product);
  return {
    id,
    version,
    kind,
    name,
    nickname,
    maker,
    model,
    purchasedOn,
    disposedOn,
    manual,
  } as const;
}

export const summaryOf = (sealed: Head, product: AnyProduct, today: CalendarDate) => ({
  ...headOf(sealed, product),
  warrantyExpiresOn: nearestWarranty(product, today)?.expiresOn,
  nextDeadline: nearestDeadline(product, today),
  payments: payingNow(product, today),
});

export function detailOf(sealed: Head, product: AnyProduct, today: CalendarDate) {
  const { price, note, siteUrl, purchasedOn } = product;
  return {
    ...headOf(sealed, product),
    price,
    note,
    siteUrl,
    picture: pictureStatusOf(product),
    warranties: product.warranties.map((warranty) => {
      const { id, type, startsOn, months, endsOn } = warranty;
      const expiresOn = warrantyExpiry(warranty, purchasedOn);
      return { id, type, startsOn, months, endsOn, expiresOn };
    }),
    ...entriesOf(product, today),
    documents: documentsInUse(product).map(({ type, name, files }) => ({
      type,
      name,
      pages: files.reduce((total, { pages }) => total + pages, 0),
    })),
    links: linksOf(product).map(({ id, type, name, url }) => ({ id, type, name, url })),
  };
}
