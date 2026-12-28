import type { AgentToken } from '@torisetsu/crypto';
import {
  type CalendarDate,
  dateInJapan,
  isSameName,
  MAX_LIVE_RECORD_BYTES,
  type Product,
  purchasesOf,
  similarTo,
} from '@torisetsu/domain/library';
import { type AddProductRefusal, insert, sealNew } from './add-product.ts';
import { openCursorWithState, sealCursor } from './cursor.ts';
import { type EditProductRefusal, isEditable, writeEdit } from './edit-product.ts';
import type { AgentSession, McpDependencies, SealedProduct } from './ports.ts';
import { openPage, summaryOf } from './products.ts';
import {
  holdsPurchases,
  type NewPurchase,
  shownPurchase,
  shownRise,
  withNewPurchase,
} from './purchases.ts';
import { type AnyProduct, HIDDEN, openProduct } from './records.ts';
import { openVaultKeys, type VaultKeys } from './session.ts';

/** 形と長さは、もう確かめてある。`id` か `name` の片方だけがある */
export interface PurchaseToRecord {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly price: number;
  /** なければ、日本の今日 */
  readonly on?: string | undefined;
  readonly quantity?: number | undefined;
  readonly unit?: string | undefined;
  readonly shop?: string | undefined;
  readonly note?: string | undefined;
  /** 同じ名前も似た名前もなければ、登録も一緒に行う */
  readonly createIfMissing?: boolean | undefined;
  /** 同じ日・同じ金額でも、別の買い物だと分かっている記録の ID */
  readonly notDuplicateOf?: readonly string[] | undefined;
  readonly cursor?: string | undefined;
}

export type RecordPurchaseRefusal =
  | AddProductRefusal
  | EditProductRefusal
  /** 消耗品ではないので、買った記録を入れられない */
  | 'not-supply';

const refuse = (refusal: RecordPurchaseRefusal) => ({ refusal });

/** 探した後か読んだ後に、ほかの書き込みが挟まったら、確かめ直して、もう 1 度だけ書く */
const MAX_ATTEMPTS = 2;

const HOUR = 60 * 60_000;

interface Opened {
  readonly sealed: SealedProduct;
  readonly product: AnyProduct;
}

/** 1 回で読めない保管庫で、続きに引き継ぐもの。候補の中身は、見つけた回に返してある */
interface Seen {
  /** 同じ名前のもの */
  readonly sameId: string | undefined;
  /** 似た名前のものがあったか */
  readonly hasSimilar: boolean;
}

/**
 * 消耗品の買った記録を 1 つ足す (docs/stage-4.md の「買った記録を足す」)。
 * どれに足すかが 1 つに決まらないか、もう記録してあるかもしれなければ、書かずに返す
 */
export async function recordPurchase(
  dependencies: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  input: PurchaseToRecord,
) {
  const { sessions, products, adder, manuals, now } = dependencies;
  const at = now();
  const today = dateInJapan(at);
  // 引数の間違いなので、回数に数えない
  if (input.on !== undefined && input.on > today) return refuse('future-date');
  if (!session.canWrite) return refuse('view-only');
  const counted = await sessions.countCall(session, at);
  if (counted !== 'counted') return refuse(counted);

  const keys = await openVaultKeys(session, token);
  const { id, name, price, quantity, unit, shop, note, createIfMissing, cursor } = input;
  const on = (input.on ?? today) as CalendarDate;
  const purchase = { on, price, quantity, unit, shop, note };
  const recording: Recording = {
    purchase,
    // 日付を省いた呼び出しは、日付が変わってから送り直されることがある
    since: input.on === undefined ? dateInJapan(at - HOUR) : on,
    known: new Set(input.notDuplicateOf),
    at,
  };
  const record = (target: string, found?: Opened, isTarget?: (product: AnyProduct) => boolean) =>
    recordInto(dependencies, session, token, keys, target, recording, found, isTarget);
  if (id !== undefined) return record(id);
  if (name === undefined) throw new Error('no target');

  const asked = [
    ...['record_purchase', name, price, input.on, quantity, unit, shop, note],
    createIfMissing,
    [...recording.known].sort(),
  ];
  const start =
    cursor === undefined
      ? { after: 0, seen: { sameId: undefined, hasSimilar: false } }
      : await openSeen(session, keys, cursor, asked);
  if (!start) return refuse('cursor-mismatch');
  let { after, seen } = start;
  const { isSame, isSimilar } = matcherOf(name);
  let unreadable = 0;
  let sealed: Awaited<ReturnType<typeof sealNew>> | undefined;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const page = await products.page(session, after, at);
    if (!page) return refuse(await sessions.whyClosed(session, at));
    const opened = await openPage(session, keys, page.products);
    unreadable += opened.filter(({ product }) => !product).length;
    const supplies = opened.flatMap(({ sealed: found, product }) =>
      product && holdsPurchases(product) ? [{ sealed: found, product }] : [],
    );
    const same = supplies.filter(({ product }) => isSame(product));
    const similar = supplies.filter(({ product }) => isSimilar(product));
    const summaries = (found: readonly Opened[]) =>
      found.map((each) => summaryOf(each.sealed, each.product, today));

    const { sameId } = seen;
    const sameIds = new Set([
      ...(sameId === undefined ? [] : [sameId]),
      ...same.map((each) => each.sealed.id),
    ]);
    if (sameIds.size > 1) {
      return { status: 'ambiguous', candidates: summaries(same), unreadable } as const;
    }
    const [target] = sameIds;
    seen = { sameId: target, hasSimilar: seen.hasSimilar || similar.length > 0 };
    const last = page.products.at(-1);
    if (page.more && last) {
      return {
        status: 'unfinished',
        candidates: summaries([...same, ...similar]),
        cursor: await sealCursor(session, keys.current, last.change, asked, [
          seen.sameId ?? null,
          seen.hasSimilar,
        ]),
        unreadable,
      } as const;
    }
    if (target !== undefined) {
      const result = await record(target, same[0], isSame);
      if (!('refusal' in result)) return { ...result, unreadable };
      // 前の回で見つけたものが、名前を変えたか消えた。同じ cursor では、何度呼ばれても進めない
      const isGone = result.refusal === 'busy' || result.refusal === 'not-found';
      return cursor !== undefined && isGone ? refuse('cursor-mismatch') : result;
    }
    if (seen.hasSimilar) {
      return { status: 'ambiguous', candidates: summaries(similar), unreadable } as const;
    }
    if (!createIfMissing) return { status: 'missing', unreadable } as const;

    const standard = quantity === undefined ? undefined : { quantity, unit };
    sealed ??= await sealNew(
      session,
      token,
      keys,
      { kind: 'supply', name, standard },
      manuals,
      at,
      purchase,
    );
    if (sealed.bytes > MAX_LIVE_RECORD_BYTES) return refuse('too-large');
    const outcome = await insert({ sessions, adder }, session, sealed, page.latest, at);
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
    after = page.latest;
  }
  return refuse('busy');
}

interface Recording {
  readonly purchase: NewPurchase;
  /** この日からの、同じ金額の記録を、二重かもしれないとみなす */
  readonly since: CalendarDate;
  readonly known: ReadonlySet<string>;
  readonly at: number;
}

/**
 * @param found もう開いてあれば、1 度目は読み直さない
 * @param isTarget 名前で探したとき、書く直前に名前が変わっていないかを確かめる
 */
async function recordInto(
  dependencies: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  keys: VaultKeys,
  id: string,
  { purchase, since, known, at }: Recording,
  found?: Opened,
  isTarget: (product: AnyProduct) => boolean = () => true,
) {
  const { sessions, products } = dependencies;
  const today = dateInJapan(at);
  let opened = found;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (!opened) {
      const sealed = await products.find(session, id, at);
      if (sealed === undefined) return refuse(await sessions.whyClosed(session, at));
      if (!sealed || sealed.deleted) return refuse('not-found');
      const product = await openProduct(session, keys, sealed);
      if (product === HIDDEN) return refuse('not-found');
      if (!product) return refuse('unreadable');
      opened = { sealed, product };
    }
    const { sealed, product } = opened;
    if (!holdsPurchases(product)) return refuse('not-supply');
    if (!isTarget(product)) return refuse('busy');
    if (!isEditable(product)) return refuse('unreadable');

    const duplicates = purchasesOf(product).filter(
      ({ on, price }) => price === purchase.price && on >= since && on <= purchase.on,
    );
    if (duplicates.some((each) => !known.has(each.id))) {
      return {
        status: 'duplicate',
        duplicates: duplicates.map(shownPurchase),
        product: summaryOf(sealed, product, today),
      } as const;
    }
    const purchaseId = crypto.randomUUID();
    const after = withNewPurchase(product, purchaseId, purchase);
    if (typeof after === 'string') return refuse(after);
    const written = await writeEdit(dependencies, session, token, keys, {
      ...{ id, version: sealed.version, action: 'edit', at },
      ...{ before: product, after },
    });
    if (written === 'conflict') {
      opened = undefined;
      continue;
    }
    if ('refusal' in written) return written;
    return { ...recordedOf(written, purchaseId, today), created: false };
  }
  return refuse('busy');
}

function recordedOf(
  written: { readonly id: string; readonly version: number; readonly product: Product },
  purchaseId: string | undefined,
  today: CalendarDate,
) {
  const { product } = written;
  const purchase = product.purchases?.find(({ id }) => id === purchaseId);
  return {
    status: 'recorded',
    purchase: purchase && shownPurchase(purchase),
    product: summaryOf(written, product, today),
    priceRise: shownRise(product, today),
  } as const;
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
async function openSeen(
  session: AgentSession,
  keys: VaultKeys,
  cursor: string,
  asked: readonly unknown[],
): Promise<{ readonly after: number; readonly seen: Seen } | undefined> {
  const opened = await openCursorWithState(session, keys.current, cursor, asked);
  if (!opened || !Array.isArray(opened.state)) return undefined;
  const [sameId, hasSimilar] = opened.state as unknown[];
  if (typeof hasSimilar !== 'boolean') return undefined;
  if (sameId !== null && !(typeof sameId === 'string' && ID.test(sameId))) return undefined;
  return { after: opened.after, seen: { sameId: sameId ?? undefined, hasSimilar } };
}
