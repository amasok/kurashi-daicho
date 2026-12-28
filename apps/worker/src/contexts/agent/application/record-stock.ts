import type { AgentToken } from '@torisetsu/crypto';
import {
  type CalendarDate,
  dateInJapan,
  isSameStock,
  latestStock,
  type Product,
  type Stock,
} from '@torisetsu/domain/library';
import {
  duplicatesSince,
  isGone,
  recordInto,
  type RecordPlan,
  searchByName,
  startSearch,
  type Target,
} from './named-target.ts';
import type { AgentSession, McpDependencies, SealedProduct } from './ports.ts';
import { summaryOf } from './products.ts';
import {
  holdsPurchases,
  type NewStock,
  shownGap,
  shownStock,
  type SupplyProblem,
  withNewStock,
} from './purchases.ts';
import { openVaultKeys } from './session.ts';

/** 形と長さは、もう確かめてある。`id` か `name` の片方だけがある */
export interface StockToRecord extends Omit<NewStock, 'on'> {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  /** なければ、日本の今日 */
  readonly on?: string | undefined;
  readonly cursor?: string | undefined;
}

/**
 * 消耗品の、家にある量を 1 つ足す (docs/supplies.md の「S-4c で足すもの」)。
 * どれに足すかが 1 つに決まらないか、もう同じ量で記録してあれば、書かずに返す
 */
export async function recordStock(
  dependencies: McpDependencies,
  session: AgentSession,
  token: AgentToken,
  input: StockToRecord,
) {
  const { sessions, now } = dependencies;
  const at = now();
  const today = dateInJapan(at);
  // 引数の間違いなので、回数に数えない
  if (input.on !== undefined && input.on > today) return { refusal: 'future-date' } as const;
  if (!session.canWrite) return { refusal: 'view-only' } as const;
  const counted = await sessions.countCall(session, at);
  if (counted !== 'counted') return { refusal: counted };

  const keys = await openVaultKeys(session, token);
  const { id, name, quantity, unit, cursor } = input;
  const on = (input.on ?? today) as CalendarDate;
  const since = duplicatesSince(input.on, at);
  const plan = (product: Product, sealed: SealedProduct): StockPlan => {
    // 数え直して戻ったのなら足すので、その日までの、いちばん後のものとだけ比べる
    const last = latestStock(product, on);
    if (last && last.on >= since && isSameStock(product, last, { quantity, unit })) {
      return { answer: resultOf('unchanged', sealed, product, last, today) };
    }
    const added = withNewStock(product, { on, quantity, unit });
    if (typeof added === 'string') return { refusal: added };
    const { after, stockId } = added;
    return {
      after,
      done: (written) => {
        const stock = written.product.stocks?.find((each) => each.id === stockId);
        return resultOf('recorded', written, written.product, stock, today);
      },
    };
  };
  const record = (target: Target) =>
    recordInto(dependencies, session, token, keys, target, at, plan, (product) =>
      holdsPurchases(product) ? undefined : 'not-supply',
    );
  if (id !== undefined) return record({ id });
  if (name === undefined) throw new Error('no target');

  const asked = ['record_stock', name, quantity, unit, input.on];
  const place = await startSearch(session, keys, cursor, asked);
  if (!place) return { refusal: 'cursor-mismatch' } as const;
  const search = { name, holds: holdsPurchases, asked, at };
  const found = await searchByName(dependencies, session, keys, search, place);
  if ('refusal' in found) return found;
  const { unreadable } = found;
  if (found.status === 'missing') return { status: 'missing', unreadable } as const;
  if (found.status !== 'found') return found;
  const result = await record(found.target);
  if (!('refusal' in result)) return { ...result, unreadable };
  return isGone(result, cursor) ? ({ refusal: 'cursor-mismatch' } as const) : result;
}

type StockResult = ReturnType<typeof resultOf>;
type StockPlan = RecordPlan<SupplyProblem | 'not-supply', StockResult, StockResult>;

const resultOf = (
  status: 'recorded' | 'unchanged',
  sealed: Pick<SealedProduct, 'id' | 'version'>,
  product: Product,
  stock: Stock | undefined,
  today: CalendarDate,
) => ({
  status,
  stock: stock && shownStock(stock),
  product: summaryOf(sealed, product, today),
  stockGap: shownGap(product, today),
});
