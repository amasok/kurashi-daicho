import { markItemChecked } from './agent-mark.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { isPrice } from './estimate.ts';
import { itemKey } from './items.ts';
import { isOdometer } from './odometer.ts';
import {
  type Fill,
  type FoldedFill,
  type FuelYear,
  MAX_FILLS,
  MAX_FOLDED_FILLS,
  MAX_LITERS,
  MIN_QUANTITY,
  type Product,
} from './product.ts';

// 古い給油は、消さずに、年ごとの合計にまとめる。2 台が別々にまとめても、給油 1 つにつき 1 度だけ数える
// (docs/care.md の「古い分をまとめる」)

type Folded = Pick<Product, 'fuelYears' | 'fuelFolded'>;
type WithFuel = Folded & Pick<Product, 'fuel'>;

/** 合計に入れる値 */
type Amount = Pick<FuelYear, 'year' | 'count' | 'price' | 'quantity'>;

export const isLiters = (quantity: number | undefined): quantity is number =>
  quantity !== undefined && quantity >= MIN_QUANTITY && quantity <= MAX_LITERS;

/** 足し引きを繰り返しても、小数の小さなずれがたまらないようにする。0.001 L まで */
export const rounded = (value: number): number => Number(value.toFixed(3));

/** 壊れた値を足して、JSON に書けない数にしない。書けないと、記録ごと読めなくなる */
const total = (value: number): number =>
  Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, rounded(value)));

/** 範囲を外れた金額と量は、足さない。回数には数える */
const amountOf = ({ on, price, quantity }: Fill): Amount => ({
  year: Number(on.slice(0, 4)),
  count: 1,
  price: isPrice(price) ? price : 0,
  quantity: isLiters(quantity) ? rounded(quantity) : 0,
});

/** まとめたときの値。直していないものは、値を持たない */
const foldedAmount = ({ year, price = 0, quantity = 0 }: FoldedFill): Amount | undefined =>
  year === undefined ? undefined : { year, count: 1, price, quantity };

const isOlder = (a: Fill, b: Fill): boolean => a.on < b.on || (a.on === b.on && a.id < b.id);

/** 年ごとに足し引きする。何も残らない年は外す */
function summed(
  years: readonly FuelYear[],
  added: readonly Amount[],
  subtracted: readonly Amount[] = [],
): FuelYear[] {
  const sums = new Map<number, FuelYear>();
  const add = (each: FuelYear, sign: 1 | -1) => {
    const { year } = each;
    const before = sums.get(year) ?? { year, count: 0, price: 0, quantity: 0 };
    const [froms, tos] = [
      [before.from, each.from].filter((value) => value !== undefined),
      [before.to, each.to].filter((value) => value !== undefined),
    ];
    sums.set(year, {
      // 知らない項目は、引く側の古い値で上書きしない
      ...(sign > 0 ? { ...before, ...each } : { ...each, ...before }),
      count: before.count + sign * total(each.count),
      price: before.price + sign * total(each.price),
      quantity: before.quantity + sign * total(each.quantity),
      ...(froms.length > 0 && { from: Math.min(...froms) }),
      ...(tos.length > 0 && { to: Math.max(...tos) }),
    });
  };
  for (const each of years) add(each, 1);
  for (const each of added) add(each, 1);
  for (const each of subtracted) add(each, -1);
  return [...sums.values()]
    .map((each) => ({
      ...each,
      count: total(each.count),
      price: total(each.price),
      quantity: total(each.quantity),
    }))
    .filter(({ count, price, quantity }) => count > 0 || price > 0 || quantity > 0)
    .sort((a, b) => a.year - b.year);
}

/** 新しい画面が上限を上げていて、もう超えていれば、その数までは残す */
const newest = (folded: readonly FoldedFill[], ...versions: readonly Folded[]): FoldedFill[] =>
  folded.slice(
    -Math.max(MAX_FOLDED_FILLS, ...versions.map(({ fuelFolded = [] }) => fuelFolded.length)),
  );

/** 直近の `count` 回。まとめるときに残すものと同じ選び方をする */
export const newestFills = ({ fuel = [] }: Pick<Product, 'fuel'>, count: number): Fill[] =>
  [...fuel].sort((a, b) => (isOlder(a, b) ? -1 : 1)).slice(-count);

/**
 * 直近の `keep` 回を残し、それより古い給油を、年ごとの合計にまとめる。「確かめていない」印も外す。
 * 入っているものだけで決まるので、どの端末でも同じものがまとまる
 */
export function foldFills(product: Product, keep: number): Product {
  const { fuel = [], fuelYears = [], fuelFolded = [] } = product;
  if (fuel.length <= keep) return product;
  const sorted = newestFills(product, fuel.length);
  const gone = sorted.slice(0, Math.max(0, fuel.length - keep));
  const kept = fuel.filter((fill) => !gone.includes(fill));
  const amounts = gone.map((fill) => {
    const { odometer } = fill;
    return { ...amountOf(fill), ...(isOdometer(odometer) && { from: odometer, to: odometer }) };
  });
  const added = gone.map((fill): FoldedFill => {
    const { year, price, quantity } = amountOf(fill);
    return { id: fill.id, ...(fill.edited && { year, price, quantity }) };
  });
  const marked = gone.reduce((each, { id }) => markItemChecked(each, itemKey('fuel', id)), product);
  return {
    ...without(marked, ['fuel']),
    ...(kept.length > 0 && { fuel: kept }),
    fuelYears: summed(fuelYears, amounts),
    fuelFolded: newest([...fuelFolded, ...added], product),
  };
}

/** 上限の数に収める。`versions` のどれかがもう超えていれば、その数までは残す */
export const withinFills = (product: Product, ...versions: readonly WithFuel[]): Product =>
  foldFills(product, Math.max(MAX_FILLS, ...versions.map(({ fuel = [] }) => fuel.length)));

interface FuelVersions {
  readonly base: WithFuel | null;
  readonly mine: WithFuel;
  readonly theirs: WithFuel;
}

/** どちらかがまとめた給油の ID。もう片方が直すか消していても、合計に入っているほうを正とする */
export const foldedIds = (...versions: readonly Folded[]): ReadonlySet<string> =>
  new Set(versions.flatMap(({ fuelFolded = [] }) => fuelFolded.map(({ id }) => id)));

/** 2 台の合計を、給油 1 つにつき 1 度だけ数えるように合わせる */
export function mergeFolded(versions: FuelVersions): Folded {
  const { base, mine, theirs } = versions;
  const isSame = (a: Folded, b: Folded) =>
    isEqual([a.fuelYears ?? [], a.fuelFolded ?? []], [b.fuelYears ?? [], b.fuelFolded ?? []]);
  if (isSame(mine, theirs) || (base && isSame(base, mine))) return withValues(theirs, versions);
  if (base && isSame(base, theirs)) return withValues(mine, versions);
  return withValues(base ? fromBase({ base, mine, theirs }) : withoutBase(mine, theirs), versions);
}

/**
 * 片方がまとめ、もう片方が直していた。直しは捨てるが、ほかの端末がもう受け取っていることがあるので、合計に
 * 入れた値を残す。残さないと、直した値で数えたと取り違える
 */
function withValues(
  { fuelYears, fuelFolded }: Folded,
  { base, mine, theirs }: FuelVersions,
): Folded {
  const before = amountsIn(base);
  const edited = new Set(
    [mine, theirs].flatMap(({ fuel = [] }) => fuel.flatMap((fill) => (fill.edited ? fill.id : []))),
  );
  const folded = fuelFolded?.map((entry) => {
    const value = before.get(entry.id);
    if (entry.year !== undefined || !value || !edited.has(entry.id)) return entry;
    return { ...entry, year: value.year, price: value.price, quantity: value.quantity };
  });
  return { ...(fuelYears && { fuelYears }), ...(folded && { fuelFolded: folded }) };
}

const amountsIn = (version: WithFuel | null): ReadonlyMap<string, Amount> =>
  new Map((version?.fuel ?? []).map((fill) => [fill.id, amountOf(fill)]));

/**
 * 両方の合計を足し、元の合計を引くと、両方がまとめた給油だけが 2 度入っている。その、選ばないほうの値を引く。
 * 両方が直していれば、相手の値を選ぶ
 */
function fromBase({ base, mine, theirs }: FuelVersions & { readonly base: WithFuel }): Folded {
  const known = foldedIds(base);
  const before = amountsIn(base);
  const own = new Map((mine.fuelFolded ?? []).map((entry) => [entry.id, entry]));
  const unchosen: Amount[] = [];
  const shared = (theirs.fuelFolded ?? []).map((entry) => {
    const other = own.get(entry.id);
    if (!other || known.has(entry.id)) return entry;
    const from = before.get(entry.id);
    const value = foldedAmount(entry) ?? from;
    const isMine = isEqual(value, from);
    const left = isMine ? value : (foldedAmount(other) ?? from);
    // 元にない給油を両方がまとめていることは、元が両方の共通の祖先なら起きない
    if (left) unchosen.push(left);
    return isMine ? other : entry;
  });
  return {
    fuelYears: summed(
      [...(theirs.fuelYears ?? []), ...(mine.fuelYears ?? [])],
      [],
      [...(base.fuelYears ?? []), ...unchosen],
    ),
    fuelFolded: joined(shared, mine, theirs, known),
  };
}

/** 元が分からない。回数の多いほうに、もう片方だけがまとめていて、自分の並びにまだあった給油を足す */
function withoutBase(mine: WithFuel, theirs: WithFuel): Folded {
  const countOf = ({ fuelYears = [] }: Folded) =>
    fuelYears.reduce((sum, { count }) => sum + total(count), 0);
  const [larger, smaller] = countOf(mine) > countOf(theirs) ? [mine, theirs] : [theirs, mine];
  const [counted, listed] = [foldedIds(larger), amountsIn(larger)];
  const left = (smaller.fuelFolded ?? []).flatMap((entry) => {
    const value = listed.get(entry.id);
    return value && !counted.has(entry.id) ? [foldedAmount(entry) ?? value] : [];
  });
  // 走行距離の範囲だけは、もう片方の分も合わせる
  const ranges = (smaller.fuelYears ?? []).map((each) => ({
    ...each,
    ...{ count: 0, price: 0, quantity: 0 },
  }));
  return {
    fuelYears: summed([...ranges, ...(larger.fuelYears ?? [])], left),
    fuelFolded: joined(theirs.fuelFolded ?? [], mine, theirs),
  };
}

/**
 * まとめた給油の ID を合わせる。30 個に切るときに、新しくまとめたものを残すように、元からあるものを前に置く
 * @param known 元で、もうまとめてあった ID
 */
const joined = (
  shared: readonly FoldedFill[],
  mine: Folded,
  theirs: Folded,
  known: ReadonlySet<string> = new Set(),
): FoldedFill[] => {
  const ids = foldedIds(theirs);
  const others = (mine.fuelFolded ?? []).filter(({ id }) => !ids.has(id));
  const all = [...shared, ...others];
  const sorted = [
    ...all.filter(({ id }) => known.has(id)),
    ...all.filter(({ id }) => !known.has(id)),
  ];
  return newest(sorted, mine, theirs);
};
