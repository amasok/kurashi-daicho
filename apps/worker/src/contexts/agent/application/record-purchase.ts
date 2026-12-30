import type { AgentToken } from '@torisetsu/crypto';
import {
  type CalendarDate,
  dateInJapan,
  latestStock,
  maybeSamePurchase,
  type Product,
  purchasesOf,
} from '@torisetsu/domain/library';
import { type AddProductRefusal, insert, sealNew } from './add-product.ts';
import { allRead } from './all-read.ts';
import type { EditProductRefusal } from './edit-product.ts';
import {
  duplicatesSince,
  isGone,
  MAX_ATTEMPTS,
  recordInto,
  type RecordPlan,
  searchByName,
  startSearch,
  type Target,
} from './named-target.ts';
import type { AgentSession, SealedProduct, ToolDependencies } from './ports.ts';
import { summaryOf } from './products.ts';
import {
  holdsPurchases,
  shownPurchase,
  shownRise,
  shownStock,
  withNewPurchase,
} from './purchases.ts';
import { enterToWrite, openVaultKeys } from './session.ts';

/** 形と長さは、もう確かめてある。`id` か `name` の片方だけがある */
export interface PurchaseToRecord {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  /** なければ、`priceUnknown` がある */
  readonly price?: number | undefined;
  /** 人に聞いても、金額が分からなかった */
  readonly priceUnknown?: boolean | undefined;
  /** なければ、日本の今日 */
  readonly on?: string | undefined;
  readonly quantity?: number | undefined;
  readonly unit?: string | undefined;
  readonly shop?: string | undefined;
  readonly note?: string | undefined;
  /** 同じ名前も似た名前もなければ、登録も一緒に行う */
  readonly createIfMissing?: boolean | undefined;
  /** 同じ日・同じ金額か、金額が分からなくても、別の買い物だと分かっている記録の ID */
  readonly notDuplicateOf?: readonly string[] | undefined;
  readonly cursor?: string | undefined;
}

export type RecordPurchaseRefusal =
  | AddProductRefusal
  | EditProductRefusal
  /** 消耗品ではないので、買った記録を入れられない */
  | 'not-supply';

const refuse = (refusal: RecordPurchaseRefusal) => ({ refusal });

/**
 * 消耗品の買った記録を 1 つ足す (docs/stage-4.md の「買った記録を足す」)。
 * どれに足すかが 1 つに決まらないか、もう記録してあるかもしれなければ、書かずに返す
 */
export async function recordPurchase(
  dependencies: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
  input: PurchaseToRecord,
) {
  const { sessions, adder, manuals, now } = dependencies;
  const at = now();
  const today = dateInJapan(at);
  // 引数の間違いなので、回数に数えない
  if (input.on !== undefined && input.on > today) return refuse('future-date');
  const session = await enterToWrite(sessions, uncounted, at);
  if ('refusal' in session) return session;

  const keys = await openVaultKeys(session, token);
  const { id, name, price, quantity, unit, shop, note, on: givenOn, cursor, ...others } = input;
  const { createIfMissing, priceUnknown, notDuplicateOf, ...rest } = others;
  allRead(rest);
  const on = (givenOn ?? today) as CalendarDate;
  const purchase = { on, price, quantity, unit, shop, note };
  const since = duplicatesSince(givenOn, at);
  const known: ReadonlySet<string> = new Set(notDuplicateOf);
  const plan = (product: Product, sealed: SealedProduct): PurchasePlan => {
    const duplicates = purchasesOf(product).filter(
      (each) => maybeSamePurchase(each, { price }) && each.on >= since && each.on <= on,
    );
    const unsure = duplicates.filter((each) => !known.has(each.id));
    if (unsure.length > 0) {
      // 同じ金額のものが 1 つでもあれば、送り直しとみるほうが確か
      const isPriced = price === undefined || unsure.some((each) => each.price === price);
      return {
        answer: {
          status: isPriced ? 'duplicate' : 'unpriced-duplicate',
          duplicates: duplicates.map(shownPurchase),
          product: summaryOf(sealed, product, today),
        },
      };
    }
    const purchaseId = crypto.randomUUID();
    const after = withNewPurchase(product, purchaseId, purchase);
    if (typeof after === 'string') return refuse(after);
    return {
      after,
      done: (written: Written) => ({ ...recordedOf(written, purchaseId, today), created: false }),
    };
  };
  const record = (target: Target) =>
    recordInto(dependencies, session, token, keys, target, at, plan, (product) =>
      holdsPurchases(product) ? undefined : 'not-supply',
    );
  if (id !== undefined) return record({ id });
  if (name === undefined) throw new Error('no target');

  const asked = [
    ...['record_purchase', name, price, givenOn, quantity, unit, shop, note],
    ...[createIfMissing, priceUnknown],
    [...known].sort(),
  ];
  let place = await startSearch(session, keys, cursor, asked);
  if (!place) return refuse('cursor-mismatch');
  const search = { name, holds: holdsPurchases, asked, at };
  let unreadable = 0;
  let sealed: Awaited<ReturnType<typeof sealNew>> | undefined;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const found = await searchByName(dependencies, session, keys, search, place);
    if ('refusal' in found) return found;
    unreadable += found.unreadable;
    if (found.status === 'found') {
      const result = await record(found.target);
      if (!('refusal' in result)) return { ...result, unreadable };
      return isGone(result, cursor) ? refuse('cursor-mismatch') : result;
    }
    if (found.status !== 'missing') return { ...found, unreadable };
    if (!createIfMissing) return { status: 'missing', unreadable } as const;

    const standard = quantity === undefined ? undefined : { quantity, unit };
    sealed ??= await sealNew(
      session,
      token,
      keys,
      { kind: 'supply', name, standard },
      manuals,
      at,
      { purchase },
    );
    if (!sealed.fits) return refuse('too-large');
    const outcome = await insert({ sessions, adder }, session, sealed, found.next.after, at);
    if (typeof outcome === 'object') return outcome;
    if (outcome === 'done') {
      const { productId, product } = sealed;
      const written = { id: productId, version: 1, product };
      return {
        ...recordedOf(written, product.purchases?.[0]?.id, today),
        created: true,
        unreadable,
      };
    }
    place = found.next;
  }
  return refuse('busy');
}

type PurchasePlan = RecordPlan<
  RecordPurchaseRefusal,
  {
    /** `unpriced-duplicate` は、今回は分かる金額が、記録のほうにない */
    readonly status: 'duplicate' | 'unpriced-duplicate';
    readonly duplicates: readonly ReturnType<typeof shownPurchase>[];
    readonly product: ReturnType<typeof summaryOf>;
  },
  ReturnType<typeof recordedOf> & { readonly created: false }
>;

interface Written {
  readonly id: string;
  readonly version: number;
  readonly product: Product;
}

function recordedOf(written: Written, purchaseId: string | undefined, today: CalendarDate) {
  const { product } = written;
  const purchase = product.purchases?.find(({ id }) => id === purchaseId);
  const stock = purchase && latestStock(product, purchase.on);
  return {
    status: 'recorded',
    purchase: purchase && shownPurchase(purchase),
    product: summaryOf(written, product, today),
    priceRise: shownRise(product, today),
    /** 買った日に数えた、家にある量。今回の分が入っているとは限らない */
    sameDayStock: stock && stock.on === purchase.on ? shownStock(stock) : undefined,
  } as const;
}
