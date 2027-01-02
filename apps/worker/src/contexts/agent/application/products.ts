import type { AgentToken } from '@torisetsu/crypto';
import {
  accepts,
  type CalendarDate,
  dateInJapan,
  documentsInUse,
  hasManual,
  isLinkedTo,
  type Kind,
  type LinkingKind,
  kindOf,
  linkingKindsOf,
  linksOf,
  manualToFetch,
  matchesSearch,
  nearestDeadline,
  nearestWarranty,
  type NewerProduct,
  pictureOf,
  type Product,
  searchKeys,
  sitePictureToFetch,
  targetIdsOf,
  warrantyExpiry,
  warrantyOf,
} from '@torisetsu/domain/library';
import { allRead } from './all-read.ts';
import type { UsdRate } from '@torisetsu/domain/rates';
import { assetOf, assetSummary, holdsAsset } from './assets.ts';
import { careOf, careSoonOf } from './care.ts';
import { shownTargets } from './contract-targets.ts';
import { openCursor, sealCursor } from './cursor.ts';
import { fuelOf } from './fuel.ts';
import { entriesOf, payingNow, shownKind, unknownNow, warrantyNotice } from './entries.ts';
import { rateNow } from './rates.ts';
import { outlookSummary, suppliesOf } from './purchases.ts';
import { priceShower } from './price-sheets.ts';
import type { AgentSession, CallOutcome, SealedProduct, ToolDependencies } from './ports.ts';
import {
  type AnyProduct,
  type AssetsRefusal,
  HIDDEN,
  type LimitedKind,
  openProduct,
  refusesAssets,
} from './records.ts';
import { enterCall, openVaultKeys, type VaultKeys } from './session.ts';

// 返す項目は 1 つずつ選ぶ。記録をそのまま返すと、ファイルの ID と鍵や、後から足した項目が出てしまう

export interface ProductFilter {
  readonly query?: string | undefined;
  readonly expiresWithinDays?: number | undefined;
  readonly kind?: Kind | undefined;
  /** そろそろ買う目安の消耗品だけ */
  readonly buySoon?: boolean | undefined;
  /** そろそろやることのある、車と家だけ */
  readonly careSoon?: boolean | undefined;
  readonly waitingForManual?: boolean | undefined;
  /** この記録を対象にしている、契約と消耗品だけ。解約したものも入る */
  readonly targetId?: string | undefined;
}

export type ReadRefusal =
  | Exclude<CallOutcome, 'counted'>
  | AssetsRefusal
  | 'cursor-mismatch'
  /** ないか、消してある。ほかの人のものも同じ */
  | 'not-found'
  | 'unreadable';

const DAY = 24 * 60 * 60_000;

type Refused = { readonly refusal: ReadRefusal };

/** 1 回で読める分だけを探す。残りがあれば、続きの `cursor` を付ける */
export async function findProducts(
  { sessions, products, rates, now }: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
  {
    cursor,
    query,
    expiresWithinDays,
    kind,
    buySoon,
    careSoon,
    waitingForManual,
    targetId,
    ...rest
  }: ProductFilter & {
    readonly cursor?: string | undefined;
  },
) {
  allRead(rest);
  const closed = kind === 'asset' ? refusesAssets(uncounted) : undefined;
  if (closed) return { refusal: closed } satisfies Refused;
  const at = now();
  const session = await enterCall(sessions, uncounted, at);
  if ('refusal' in session) return session;

  const keys = await openVaultKeys(session, token);
  const asked = [
    'find_products',
    query,
    expiresWithinDays,
    waitingForManual,
    kind,
    buySoon,
    careSoon,
    // 渡していなければ、前の版が渡した cursor と同じ並びにする
    ...(targetId === undefined ? [] : [{ targetId }]),
  ];
  const after = cursor === undefined ? 0 : await openCursor(session, keys.current, cursor, asked);
  if (after === undefined) return { refusal: 'cursor-mismatch' } satisfies Refused;
  const page = await products.page(session, after, at);
  if (!page) return { refusal: await sessions.whyClosed(session, at) } satisfies Refused;

  const today = dateInJapan(at);
  const filter = {
    ...{ query, kind, buySoon, waitingForManual, targetId },
    until: expiresWithinDays === undefined ? undefined : dateInJapan(at + expiresWithinDays * DAY),
  };
  const opened = await openPage(session, keys, page.products, today, ['asset']);
  const rate = await rateNow(
    rates,
    opened.map(({ product }) => product),
    today,
  );
  const matched = opened.flatMap(({ sealed, product }) =>
    product && matches(product, filter, today) ? [{ sealed, product }] : [],
  );
  const show = await priceShower(
    products,
    session,
    keys,
    matched.map(({ product }) => product),
    at,
  );
  const found = matched
    .map(({ sealed, product }) => summaryOf(sealed, show(sealed.id, product), today, rate))
    // 目安の計算は重いので、2 度しない
    .filter((summary) => !careSoon || summary.careSoon);
  const unreadable = opened.filter(({ product }) => !product).length;
  const last = page.products.at(-1);
  return {
    products: found,
    /** 開けないか、新しすぎて読めないものの数 */
    unreadable,
    cursor:
      page.more && last ? await sealCursor(session, keys.current, last.change, asked) : undefined,
  };
}

export async function getProduct(
  { sessions, products, rates, now }: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
  id: string,
) {
  const at = now();
  const session = await enterCall(sessions, uncounted, at);
  if ('refusal' in session) return session;
  const sealed = await products.find(session, id, at);
  if (sealed === undefined) {
    return { refusal: await sessions.whyClosed(session, at) } satisfies Refused;
  }
  if (!sealed || sealed.deleted) return { refusal: 'not-found' } satisfies Refused;
  const keys = await openVaultKeys(session, token);
  const today = dateInJapan(at);
  const product = await openProduct(session, keys, sealed, today, ['asset']);
  if (product === HIDDEN) return { refusal: 'not-found' } satisfies Refused;
  if (!product) return { refusal: 'unreadable' } satisfies Refused;
  const show = await priceShower(products, session, keys, [product], at);
  const rate = await rateNow(rates, [product], today);
  // ID だけの並びの代わりに、名前の付いた `targets` を返す
  const { targetIds, ...detail } = detailOf(sealed, show(id, product), today, rate);
  if (targetIds) {
    const targets = await shownTargets(
      products,
      session,
      keys,
      { from: kindOf(product), ids: targetIds },
      at,
    );
    return targets
      ? { ...detail, targets }
      : ({ refusal: await sessions.whyClosed(session, at) } satisfies Refused);
  }
  const linking = linkingKindsOf(product);
  if (linking.length === 0) return detail;
  const page = await products.page(session, 0, at);
  if (!page) return { refusal: await sessions.whyClosed(session, at) } satisfies Refused;
  const opened = await openPage(session, keys, page.products, today);
  const related = (from: LinkingKind) =>
    opened.flatMap(({ sealed: found, product: each }) =>
      each && kindOf(each) === from && isLinkedTo(each, id) ? [summaryOf(found, each, today)] : [],
    );
  return {
    ...detail,
    relatedContracts: related('contract'),
    relatedSupplies: linking.includes('supply') ? related('supply') : undefined,
    /** 保管庫のすべてを見たか。続きは `find_products` の `targetId` で読む */
    relatedComplete: !page.more && opened.every(({ product: each }) => each),
  };
}

/** 開けないものは、`product` が undefined になる。見せないものは、並びに入れない */
export const openPage = async (
  session: AgentSession,
  keys: VaultKeys,
  products: readonly SealedProduct[],
  today: CalendarDate,
  shows: readonly LimitedKind[] = [],
) => {
  const opened = await Promise.all(
    products.map(async (sealed) => ({
      sealed,
      product: await openProduct(session, keys, sealed, today, shows),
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
    buySoon,
    waitingForManual,
    targetId,
  }: Omit<ProductFilter, 'expiresWithinDays' | 'careSoon'> & {
    readonly until: CalendarDate | undefined;
  },
  today: CalendarDate,
): boolean {
  if (kind !== undefined && kindOf(product) !== kind) return false;
  if (targetId !== undefined && !isLinkedTo(product, targetId)) return false;
  if (query !== undefined && !matchesSearch(searchKeys(product), query)) return false;
  if (until !== undefined) {
    const nearest = nearestDeadline(product, today);
    if (!nearest || nearest.dueOn > until) return false;
  }
  if (buySoon && outlookSummary(product, today)?.status !== 'soon') return false;
  if (!waitingForManual) return true;
  const isWaiting = product.disposedOn === undefined && !hasManual(product);
  const kindOfProduct = kindOf(product);
  // 消耗品と資産の説明書は、探してもらわない
  const isSought = kindOfProduct !== 'supply' && !holdsAsset(product);
  return isWaiting && isSought && accepts(kindOfProduct, 'documents');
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

function headOf({ id, version }: Head, product: ShownProduct) {
  const { name, nickname, maker, model, place, purchasedOn, disposedOn } = product;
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
    place,
    purchasedOn,
    disposedOn,
    manual,
  } as const;
}

/** 答えを作るのに渡す記録。エージェントが書き換える前の内容 (`agent` の中) は、型から外して答えに入れない */
type ShownProduct = Omit<Product, 'agent'> | Omit<NewerProduct, 'agent'>;

/** @param rate ドル建てを円にする、いまのレート。なければ、円の額を返さない */
export const summaryOf = (
  sealed: Head,
  product: ShownProduct,
  today: CalendarDate,
  rate?: UsdRate,
) => ({
  ...headOf(sealed, product),
  warrantyExpiresOn: nearestWarranty(product, today)?.expiresOn,
  nextDeadline: nearestDeadline(product, today),
  payments: payingNow(product, today),
  ...unknownNow(product, today),
  outlook: outlookSummary(product, today),
  careSoon: careSoonOf(product, today),
  ...assetSummary(product, today, rate),
});

/** @param rate `summaryOf` と同じ */
export function detailOf(sealed: Head, product: ShownProduct, today: CalendarDate, rate?: UsdRate) {
  const { price, shop, orderNumber, siteUrl, purchasedOn } = product;
  const targetIds = targetIdsOf(product);
  // 前の画面で「人」に入ったメモには、番号が書いてあるかもしれない
  const note = accepts(kindOf(product), 'note') ? product.note : undefined;
  return {
    ...headOf(sealed, product),
    targetIds: targetIds.length > 0 ? targetIds : undefined,
    price,
    shop,
    orderNumber,
    note,
    siteUrl,
    picture: pictureStatusOf(product),
    warranties: product.warranties.map((warranty) => {
      const { id, type, name, maker, model, covers, contact, startsOn, months, endsOn } = warranty;
      const expiresOn = warrantyExpiry(warranty, purchasedOn);
      return {
        ...{ id, type, name, maker, model, covers, contact, startsOn, months, endsOn, expiresOn },
        noticeDays: warrantyNotice(product, warranty),
      };
    }),
    ...entriesOf(product, today),
    ...suppliesOf(product, today),
    ...careOf(product, today),
    ...fuelOf(product, today),
    ...assetOf(product, today, rate),
    documents: documentsInUse(product).map(({ type, name, files, warrantyId }) => ({
      type,
      name,
      warrantyId: warrantyOf(product, { warrantyId })?.id,
      pages: files.reduce((total, { pages }) => total + pages, 0),
    })),
    links: linksOf(product).map(({ id, type, name, url, warrantyId }) => ({
      ...{ id, type, name, url },
      warrantyId: warrantyOf(product, { warrantyId })?.id,
    })),
  };
}
