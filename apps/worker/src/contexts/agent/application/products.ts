import { type AgentToken, decryptRecord, type RecordKey } from '@torisetsu/crypto';
import {
  type CalendarDate,
  dateInJapan,
  documentsInUse,
  hasManual,
  linksOf,
  matchesSearch,
  nearestWarranty,
  type NewerProduct,
  parseProduct,
  type Product,
  searchKeys,
  warrantyExpiry,
} from '@torisetsu/domain/library';
import { openCursor, sealCursor } from './cursor.ts';
import { fromBase64Url } from './encoding.ts';
import type { AgentSession, McpDependencies, SealedProduct } from './ports.ts';
import { openRecordKey } from './session.ts';

// 返す項目は 1 つずつ選ぶ。記録をそのまま返すと、ファイルの ID と鍵や、後から足した項目が出てしまう

export interface ProductFilter {
  readonly query?: string | undefined;
  readonly expiresWithinDays?: number | undefined;
  readonly waitingForManual?: boolean | undefined;
}

export type ReadRefusal =
  | 'unauthenticated'
  | 'daily-limit'
  | 'cursor-mismatch'
  /** ないか、消してある。ほかの人のものも同じ */
  | 'not-found'
  | 'unreadable';

type Refused = { readonly refusal: ReadRefusal };
type AnyProduct = Product | NewerProduct;

/** 1 回で読める分だけを探す。残りがあれば、続きの `cursor` を付ける */
export async function findProducts(
  { sessions, products, now }: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  {
    cursor,
    query,
    expiresWithinDays,
    waitingForManual,
  }: ProductFilter & {
    readonly cursor?: string | undefined;
  },
) {
  const at = now();
  const counted = await sessions.countCall(session, at);
  if (counted !== 'counted') return { refusal: counted } satisfies Refused;

  const key = await openRecordKey(session, token);
  const asked = ['find_products', query, expiresWithinDays, waitingForManual];
  const after = cursor === undefined ? 0 : await openCursor(session, key, cursor, asked);
  if (after === undefined) return { refusal: 'cursor-mismatch' } satisfies Refused;
  const page = await products.page(session, after, at);
  if (!page) return { refusal: 'unauthenticated' } satisfies Refused;

  const today = dateInJapan(at);
  const opened = await openPage(session, key, page.products);
  const found = opened.flatMap(({ sealed, product }) =>
    product && matches(product, { query, expiresWithinDays, waitingForManual }, today)
      ? [summaryOf(sealed, product, today)]
      : [],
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
  if (sealed === null) return { refusal: 'not-found' } satisfies Refused;
  const product = await openProduct(session, await openRecordKey(session, token), sealed);
  return product ? detailOf(sealed, product) : ({ refusal: 'unreadable' } satisfies Refused);
}

/** 開けないものは、`product` が undefined になる */
export const openPage = (
  session: AgentSession,
  key: RecordKey,
  products: readonly SealedProduct[],
) =>
  Promise.all(
    products.map(async (sealed) => ({
      sealed,
      product: await openProduct(session, key, sealed),
    })),
  );

/** 開けない・形が合わない・新しすぎて読めない、はどれも undefined にする */
async function openProduct(
  { vaultId, keyVersion }: AgentSession,
  key: RecordKey,
  sealed: SealedProduct,
): Promise<AnyProduct | undefined> {
  if (sealed.keyVersion !== keyVersion) return undefined;
  const { id, version } = sealed;
  let json: string;
  try {
    const context = { vault: vaultId, keyVersion, type: 'product', id, version };
    const plaintext = await decryptRecord(key, context, fromBase64Url(sealed.record));
    try {
      json = new TextDecoder('utf-8', { fatal: true }).decode(plaintext);
    } finally {
      plaintext.fill(0);
    }
  } catch {
    return undefined;
  }
  const parsed = parseProduct(json);
  return parsed.status === 'invalid' ? undefined : parsed.product;
}

/** 画面と同じに探す。期限と説明書で絞るときは、手放したものを除く */
function matches(
  product: AnyProduct,
  { query, expiresWithinDays, waitingForManual }: ProductFilter,
  today: CalendarDate,
): boolean {
  if (query !== undefined && !matchesSearch(searchKeys(product), query)) return false;
  if (expiresWithinDays !== undefined) {
    const nearest = nearestWarranty(product, today);
    if (product.disposedOn !== undefined || !nearest || nearest.phase === 'expired') return false;
    if (nearest.daysLeft > expiresWithinDays) return false;
  }
  return !waitingForManual || (product.disposedOn === undefined && !hasManual(product));
}

type Head = Pick<SealedProduct, 'id' | 'version'>;

function headOf({ id, version }: Head, product: AnyProduct) {
  const { name, nickname, maker, model, purchasedOn, disposedOn } = product;
  const manual = hasManual(product) ? 'attached' : 'none';
  return { id, version, name, nickname, maker, model, purchasedOn, disposedOn, manual } as const;
}

export const summaryOf = (sealed: Head, product: AnyProduct, today: CalendarDate) => ({
  ...headOf(sealed, product),
  warrantyExpiresOn: nearestWarranty(product, today)?.expiresOn,
});

export function detailOf(sealed: Head, product: AnyProduct) {
  const { price, note, purchasedOn } = product;
  return {
    ...headOf(sealed, product),
    price,
    note,
    warranties: product.warranties.map((warranty) => {
      const { id, type, startsOn, months, endsOn } = warranty;
      const expiresOn = warrantyExpiry(warranty, purchasedOn);
      return { id, type, startsOn, months, endsOn, expiresOn };
    }),
    documents: documentsInUse(product).map(({ type, name, files }) => ({
      type,
      name,
      pages: files.reduce((total, { pages }) => total + pages, 0),
    })),
    links: linksOf(product).map(({ type, name, url }) => ({ type, name, url })),
  };
}
