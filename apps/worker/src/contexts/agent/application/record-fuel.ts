import type { AgentToken } from '@torisetsu/crypto';
import {
  type CalendarDate,
  maybeSamePurchase,
  odometerMismatch,
  type OdometerReading,
  type Product,
} from '@torisetsu/domain/library';
import { allRead } from './all-read.ts';
import { newCareId } from './care.ts';
import {
  type FuelProblem,
  fuelOf,
  holdsFuel,
  isTooOld,
  shownFillOnly,
  withNewFill,
  withRecentFuel,
} from './fuel.ts';
import { duplicatesSince, type RecordPlan, recordToNamed } from './named-target.ts';
import type { AgentSession, SealedProduct, ToolDependencies } from './ports.ts';
import { summaryOf } from './products.ts';

/** 形と長さは、もう確かめてある。`id` か `name` の片方だけと、`price` か `quantity` の、少なくとも片方がある */
export interface FuelToRecord {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  /** なければ、日本の今日 */
  readonly on?: string | undefined;
  readonly price?: number | undefined;
  readonly quantity?: number | undefined;
  readonly odometer?: number | undefined;
  /** 満タンにしたか。なければ、分からない */
  readonly full?: boolean | undefined;
  readonly shop?: string | undefined;
  readonly note?: string | undefined;
  /** 前の記録とつじつまの合わない走行距離でも、正しいと分かっている */
  readonly odometerChecked?: boolean | undefined;
  /** 同じ日・同じ金額でも、別の 1 回だと分かっている給油の ID */
  readonly notDuplicateOf?: readonly string[] | undefined;
  readonly cursor?: string | undefined;
}

type FuelAnswer = { readonly product: ReturnType<typeof summaryOf> } & (
  | {
      readonly status: 'duplicate';
      readonly duplicates: readonly ReturnType<typeof shownFillOnly>[];
    }
  | {
      readonly status: 'odometer';
      /** いちばん日付の近い、つじつまの合わない記録 */
      readonly odometerMismatch: OdometerReading;
    }
);
type FuelPlan = RecordPlan<FuelProblem | 'not-car', FuelAnswer, ReturnType<typeof recordedOf>>;

/** 車の給油を 1 つ足す (docs/care.md の「エージェント」)。確かめることがあれば、書かずに返す */
export function recordFuel(
  dependencies: ToolDependencies,
  session: AgentSession,
  token: AgentToken,
  input: FuelToRecord,
) {
  return recordToNamed(dependencies, session, token, input, {
    asked: [
      ...['record_fuel', input.name, input.on, input.price, input.quantity, input.odometer],
      ...[input.full, input.shop, input.note, input.odometerChecked],
      [...(input.notDuplicateOf ?? [])].sort(),
    ],
    holds: holdsFuel,
    otherwise: 'not-car',
    plan: (product, sealed, at, today): FuelPlan => planOf(product, sealed, input, at, today),
  });
}

function planOf(
  product: Product,
  sealed: SealedProduct,
  input: Omit<FuelToRecord, 'id' | 'name' | 'cursor'>,
  at: number,
  today: CalendarDate,
): FuelPlan {
  const { on: givenOn, price, quantity, odometer, full, shop, note, ...checks } = input;
  const { odometerChecked, notDuplicateOf, ...rest } = checks;
  allRead(rest);
  const on = (givenOn ?? today) as CalendarDate;
  const shown = { product: summaryOf(sealed, product, today) };
  const [since, known] = [duplicatesSince(givenOn, at), new Set(notDuplicateOf)];
  const seen = withRecentFuel(product);
  const duplicates = seen.fuel.filter(
    (each) => each.on >= since && each.on <= on && maybeSamePurchase(each, { price }),
  );
  if (duplicates.some((each) => !known.has(each.id))) {
    return { answer: { status: 'duplicate', duplicates: duplicates.map(shownFillOnly), ...shown } };
  }
  // 足したものが、範囲のいちばん古いものになることがある。送り直しを「足していない」と断らないように、二重を先に見る
  if (isTooOld(product, on)) return { refusal: 'old-fill' };
  const mismatch =
    odometer === undefined || odometerChecked
      ? undefined
      : odometerMismatch(seen, { on, odometer });
  if (mismatch) {
    const odometerMismatch = { on: mismatch.on, odometer: mismatch.odometer };
    return { answer: { status: 'odometer', odometerMismatch, ...shown } };
  }

  const id = newCareId();
  // 分からなければ、満タンでないとする。満タンを取り違えても、次の満タンまでの区間が長くなるだけで、燃費は狂わない
  const after = withNewFill(product, {
    ...{ id, on, price, quantity, odometer, partial: !full, shop, note },
  });
  if (typeof after === 'string') return { refusal: after };
  return { after, done: (written) => recordedOf(written, id, full === undefined, today) };
}

function recordedOf(
  written: Pick<SealedProduct, 'id' | 'version'> & { readonly product: Product },
  id: string,
  assumedPartial: boolean,
  today: CalendarDate,
) {
  const { product } = written;
  const { fuel = [], fuelSummary } = fuelOf(product, today);
  return {
    status: 'recorded',
    assumedPartial,
    fill: fuel.find((each) => each.id === id),
    fuelSummary,
    product: summaryOf(written, product, today),
  } as const;
}
