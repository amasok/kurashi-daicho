import {
  accepts,
  addFill,
  addMonths,
  type CalendarDate,
  careLogOf,
  type Fill,
  fillsOf,
  fuelEconomy,
  type FuelInterval,
  fuelIntervals,
  fuelPriceRise,
  fuelSpending,
  isPrice,
  kindOf,
  literPrice,
  MIN_FILLS,
  newestFills,
  type Product,
  removeFill,
  replaceFill,
  type Spending,
} from '@torisetsu/domain/library';
import { allRead } from './all-read.ts';
import { CARE_PROBLEMS, type CareProblem, changed, MOST_COUNTED } from './care.ts';
import type { AnyProduct } from './records.ts';

// 給油 (docs/care.md の「エージェント」)。返す項目は 1 つずつ選ぶ。形と長さは、もう確かめてある

export const holdsFuel = (product: AnyProduct): boolean => accepts(kindOf(product), 'fuel');

/**
 * エージェントが見て、足して、直せるのは、直近のこの回数の範囲だけ。アプリは、大きさの上限に近い車の給油を、番号の
 * 長さも入れて、この数までまとめる。残っている数や、それで変わる平均を返すと、番号の長さを推し量れる
 */
const SHOWN_FILLS = MIN_FILLS;

/** 直近の給油だけにする */
export const withRecentFuel = <Some extends AnyProduct>(product: Some) => ({
  ...product,
  fuel: fillsOf({ fuel: newestFills(product, SHOWN_FILLS) }),
});

/** 上限を超えて入ったやった記録で、燃費の計算が重くならないように、その間のものだけにする */
function countedFuel(product: AnyProduct) {
  const seen = withRecentFuel(product);
  const from = seen.fuel[0]?.on ?? '';
  const careLog = careLogOf(product).filter(({ on }) => on >= from);
  return { ...seen, careLog: careLog.slice(-MOST_COUNTED) };
}

/** 直近の範囲より古いか。もう年の合計に入れた給油かもしれず、足すとすぐ合計に入って、人が確かめられないこともある */
export function isTooOld(product: Product, on: CalendarDate): boolean {
  const { fuel } = withRecentFuel(product);
  const [oldest] = fuel;
  // 消して 10 回より少なくなっていても、まとめたものがあれば、その時期のものは足せない
  const isLimited = fuel.length === SHOWN_FILLS || product.fuelYears !== undefined;
  return isLimited && oldest !== undefined && on <= oldest.on;
}

/** 割り切れないときの、長い端数を落とす */
const plain = (value: number) => Number(value.toFixed(2));
const plainOr = (value: number | undefined) => (value === undefined ? undefined : plain(value));

const shownFill = (fill: Fill, intervals: readonly FuelInterval[]) => {
  const { id, on, price, quantity, odometer, partial, shop, note } = fill;
  return {
    ...{ id, on, price, quantity, odometer, full: !partial, shop, note },
    yenPerLiter: plainOr(literPrice(fill)),
    /** 前の満タンから、この満タンまで */
    kmPerLiter: plainOr(intervals.find((interval) => interval.id === id)?.perLiter),
  };
};

export const shownFillOnly = (fill: Fill) => shownFill(fill, []);

export function fuelOf(product: AnyProduct, today: CalendarDate) {
  if (!holdsFuel(product) || !product.fuel) return {};
  const seen = countedFuel(product);
  const intervals = fuelIntervals(seen, today);
  const economy = fuelEconomy(intervals);
  const rise = fuelPriceRise(seen, today);
  return {
    fuel: [...seen.fuel].reverse().map((fill) => shownFill(fill, intervals)),
    fuelSummary: {
      kmPerLiter: plainOr(economy?.perLiter),
      yenPerKm: plainOr(economy?.pricePerKm),
      priceRise: rise && {
        latest: plain(rise.latest),
        usual: plain(rise.usual),
        percent: Math.round(rise.rate * 100),
      },
      spending: recentAverage(seen, today),
    },
  };
}

/** 月の平均を出す、直近の月数の上限。`packages/domain` の `estimate.ts` と同じ */
const MOST_MONTHS = 6;

/**
 * 給油に払った額の、月の平均。絞った分が 6 か月に届かないのに 6 か月で割ると、少なく出る。届いている月数だけで出す
 * @returns 1 か月にも届かなければ undefined
 */
function recentAverage(
  seen: ReturnType<typeof countedFuel>,
  today: CalendarDate,
): Spending | undefined {
  const { fuel: fills } = seen;
  const [oldest] = fills;
  if (fills.length === SHOWN_FILLS && oldest) {
    if (oldest.on > addMonths(today, -1)) return undefined;
    for (let months = MOST_MONTHS; months > 0; months -= 1) {
      const from = addMonths(today, -months);
      if (oldest.on > from) continue;
      const paid = fills.flatMap(({ on, price }) =>
        on > from && on <= today && isPrice(price) ? [price] : [],
      );
      if (paid.length === 0) break;
      const total = paid.reduce((sum, price) => sum + price, 0);
      return { monthly: Math.round(total / months), months };
    }
  }
  return fuelSpending([seen], today);
}

/** 渡さなかった項目は変えない。null は「空にする」 */
export interface FuelChanges {
  /** 直すだけ。足すのは `recordFuel` */
  readonly fuel?:
    | readonly {
        readonly id: string;
        readonly on?: string | undefined;
        readonly price?: number | null | undefined;
        readonly quantity?: number | null | undefined;
        readonly odometer?: number | null | undefined;
        readonly full?: boolean | undefined;
        readonly shop?: string | null | undefined;
        readonly note?: string | null | undefined;
      }[]
    | undefined;
  readonly removeFuelIds?: readonly string[] | undefined;
}

export type FuelProblem =
  | Extract<CareProblem, 'unknown-item' | 'future-date' | 'too-large'>
  | 'invalid-fuel'
  /** 直近の範囲より古い */
  | 'old-fill';

const PROBLEMS = {
  invalid: 'invalid-fuel',
  changed: CARE_PROBLEMS.changed,
  'too-large': CARE_PROBLEMS['too-large'],
} as const satisfies Record<Extract<ReturnType<typeof addFill>, string>, FuelProblem>;

/** 空にするか、消す。もう空かどうかは見ない */
export const isEmptyingFuel = ({ fuel = [], removeFuelIds = [] }: FuelChanges): boolean =>
  removeFuelIds.length > 0 || fuel.some((change) => Object.values(change).includes(null));

/** 消す・直すの順に重ねる。人が確かめたことにはしないので、印は変えない */
export function applyFuel(
  product: Product,
  { fuel: changes = [], removeFuelIds = [], ...rest }: FuelChanges,
  today: CalendarDate,
): Product | FuelProblem {
  allRead(rest);
  if (changes.length + removeFuelIds.length === 0) return product;
  const { agent, editedAt, fuelFolded = [] } = product;
  const seen = new Set(withRecentFuel(product).fuel.map(({ id }) => id));
  let after = product;
  for (const id of removeFuelIds) {
    if (seen.has(id)) after = removeFill(after, id, editedAt);
    // 残っていても、合計にまとめてあっても、消していない。黙って「もう消えている」にしない
    else if ([...(product.fuel ?? []), ...fuelFolded].some((each) => each.id === id)) {
      return 'unknown-item';
    }
  }
  for (const { id: fillId, on: changedOn, price, quantity, odometer, full, ...others } of changes) {
    const { shop, note, ...unread } = others;
    allRead(unread);
    const found = seen.has(fillId) && after.fuel?.find(({ id }) => id === fillId);
    if (!found) return 'unknown-item';
    const on = (changedOn ?? found.on) as CalendarDate;
    if (on !== found.on) {
      if (on > today) return 'future-date';
      if (isTooOld(product, on)) return 'old-fill';
    }
    const next = replaceFill(
      after,
      {
        ...{ id: found.id, on },
        price: changed(price, found.price),
        quantity: changed(quantity, found.quantity),
        odometer: changed(odometer, found.odometer),
        partial: full === undefined ? found.partial : !full,
        shop: changed(shop, found.shop),
        note: changed(note, found.note),
      },
      editedAt,
    );
    if (typeof next === 'string') return PROBLEMS[next];
    after = next;
  }
  return agent ? { ...after, agent } : after;
}

/** 新しい給油。日付は、もう決めて、`isTooOld` で確かめてある */
export function withNewFill(
  product: Product,
  input: Parameters<typeof addFill>[1],
): Product | FuelProblem {
  const added = addFill(product, input, product.editedAt);
  return typeof added === 'string' ? PROBLEMS[added] : added;
}
