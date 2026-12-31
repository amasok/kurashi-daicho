import { isHolding, isStock, type LotFigures, scaled, yenOf, yieldCostOf } from './asset.ts';
import { isMonth, type LotDividend } from './dividend.ts';
import type { HeldLot } from './holding.ts';
import { accepts, kindOf } from './kinds.ts';
import { type Benefit, MAX_PRICE, type NewerProduct, type Product } from './product.ts';
import { nameKey } from './similar.ts';

// 株主優待の 1 年分を円にして、利回りに足す (docs/assets.md の「株主優待」)。記録に足す・直すのは
// `benefit-record.ts`

type AnyProduct = Product | NewerProduct;

/** `amount` は金額 (金券・品物)、`percent` は何 % 引き、`yearly` は 1 年で合計いくら引き */
export const BENEFIT_KINDS = ['amount', 'percent', 'yearly'] as const;
export type BenefitKind = (typeof BENEFIT_KINDS)[number];
export const isBenefitKind = (kind: string): kind is BenefitKind =>
  BENEFIT_KINDS.some((known) => known === kind);

/** 優待を入れられるか */
export const takesBenefits = (product: Pick<AnyProduct, 'kind' | 'asset'>): boolean =>
  accepts(kindOf(product), 'asset') && isStock(product.asset);

/** 優待の円として使えるか。1 円から */
export const isBenefitYen = (yen: number | undefined): yen is number =>
  yen !== undefined && Number.isSafeInteger(yen) && yen >= 1 && yen <= MAX_PRICE;
/** 段階の値として使えるか */
export const isBenefitValue = (kind: BenefitKind, value: number | undefined): value is number =>
  kind === 'percent' ? isHolding(value) && value <= 100 : isBenefitYen(value);

interface ScaledStep {
  readonly step: Benefit['steps'][number];
  readonly from: bigint;
}

/** 株数の多い順の段階。持ち主ごとに直さないように、優待ごとに 1 回だけ作る。同じ株数なら、後のもの */
const scaledSteps = ({ steps }: Pick<Benefit, 'steps'>): ScaledStep[] =>
  steps
    .flatMap((step) => (isHolding(step.quantity) ? [{ step, from: scaled(step.quantity) }] : []))
    .reverse()
    .sort((a, b) => b.step.quantity - a.step.quantity);

/** 満たす中で、いちばん上の段階。`@param quantity` 1 人分の株数。0.0001 株を 1 とする */
const reachedStep = (steps: readonly ScaledStep[], quantity: bigint) =>
  steps.find(({ from }) => from <= quantity)?.step;

/** @returns 1 年分の円。まだ円に直せなければ undefined で、0 円とはみなさない */
function yenOfStep(
  { kind, months, spend, cap }: Benefit,
  value: number | undefined,
): number | undefined {
  if (!isBenefitKind(kind) || !isBenefitValue(kind, value)) return undefined;
  const limits = [spend, cap];
  if (limits.some((limit) => limit !== undefined && !isBenefitYen(limit))) return undefined;
  if (kind === 'amount') {
    const isDated = months.length > 0 && months.every(isMonth);
    return isDated ? yenOf([value, new Set(months).size], []) : undefined;
  }
  if (kind === 'percent' && spend === undefined) return undefined;
  const off = kind === 'percent' ? yenOf([spend ?? 0, value], [100]) : value;
  // 使う額より多くは引かれない
  return off === undefined ? undefined : Math.min(off, cap ?? Infinity, spend ?? Infinity);
}

/**
 * 1 人が `quantity` 株を持っているときの、1 年分の円
 * @returns 株数が足りなければ 'short'、まだ円に直せなければ 'unpriced'
 */
export function benefitWorth(benefit: Benefit, quantity: number): number | 'short' | 'unpriced' {
  const step = isHolding(quantity)
    ? reachedStep(scaledSteps(benefit), scaled(quantity))
    : undefined;
  return step ? (yenOfStep(benefit, step.value) ?? 'unpriced') : 'short';
}

export interface BenefitRow {
  readonly benefit: Benefit;
  /**
   * - `counted`: 円に直して、利回りに入れた
   * - `unpriced`: もらえるが、額か使う前提がまだなく、入れていない
   * - `short`: 株数が足りない
   * - `unused`: 「使わない」にしてある
   */
  readonly state: 'counted' | 'unpriced' | 'short' | 'unused';
  /** 数えた 1 年分の円。`counted` だけ */
  readonly yen?: number;
  /** `yen` を、渡した持ち分に株数で分けたもの。`counted` だけ。並びは `BenefitYear.byLot` と同じ */
  readonly byLot?: readonly number[];
  /** もらえる人の数。持ち主を入れていない持ち分は、まとめて 1 人 */
  readonly holders: number;
}

export interface BenefitYear {
  readonly rows: readonly BenefitRow[];
  /** 1 年分の合計 (円) */
  readonly yen: number;
  /** もらえるのに、円に直せず、入れていない優待の数 */
  readonly unpriced: number;
  /** `yen` を、渡した持ち分に株数で分けたもの。渡した並びのとおりで、足すと `yen` になる */
  readonly byLot: readonly number[];
}

/** 持ち主ごとに合わせた株数。証券会社と区分は、まとめる */
interface Owner {
  readonly lots: { readonly index: number; readonly quantity: bigint }[];
  quantity: bigint;
}

function ownersOf(lots: readonly Pick<HeldLot, 'holder' | 'quantity'>[]): Owner[] {
  const owners = new Map<string | null, Owner>();
  lots.forEach(({ holder, quantity: held }, index) => {
    if (!isHolding(held)) return;
    const key = holder?.trim() ? nameKey(holder) : null;
    const owner = owners.get(key) ?? { lots: [], quantity: 0n };
    const quantity = scaled(held);
    owner.lots.push({ index, quantity });
    owner.quantity += quantity;
    owners.set(key, owner);
  });
  return [...owners.values()];
}

/**
 * 1 年分の優待。金額の優待は、もらえる人ごとに数える。割引の優待は、使う前提の額が家で 1 つなので、いちばん
 * 多く持つ人の段階で、1 回だけ数える
 * @param lots 数える持ち分。「だれの分」で絞ったら、その分だけを渡す
 */
export function benefitYear(
  product: Pick<AnyProduct, 'kind' | 'asset' | 'benefits'>,
  lots: readonly Pick<HeldLot, 'holder' | 'quantity'>[],
): BenefitYear {
  const benefits = takesBenefits(product) ? (product.benefits ?? []) : [];
  const owners = benefits.length > 0 ? ownersOf(lots) : [];
  const rows = benefits.map((benefit): BenefitRow => {
    const steps = scaledSteps(benefit);
    const reached = owners.flatMap((owner) => {
      const step = reachedStep(steps, owner.quantity);
      return step ? [{ owner, step }] : [];
    });
    const holders = reached.length;
    if (benefit.unused) return { benefit, state: 'unused', holders };
    if (holders === 0) return { benefit, state: 'short', holders };
    const isEach = benefit.kind === 'amount';
    const counted = isEach
      ? reached
      : [reached.reduce((most, each) => (each.owner.quantity > most.owner.quantity ? each : most))];
    const yens = counted.map(({ step }) => yenOfStep(benefit, step.value));
    // 1 人分でも円に直せなければ、残りの人の分だけを、この優待の額として見せない
    if (!yens.every((yen) => yen !== undefined)) return { benefit, state: 'unpriced', holders };
    const shares = isEach
      ? reached.map(({ owner }) => owner.lots)
      : [reached.flatMap(({ owner }) => owner.lots)];
    const byLot = lots.map(() => 0);
    yens.forEach((yen, index) => {
      spread(yen, shares[index] ?? [], byLot);
    });
    return { benefit, state: 'counted', yen: sum(yens), byLot, holders };
  });
  const byLot = lots.map((_, index) => sum(rows.map((row) => row.byLot?.[index] ?? 0)));
  return {
    ...{ rows, byLot, yen: sum(rows.map(({ yen = 0 }) => yen)) },
    unpriced: rows.filter(({ state }) => state === 'unpriced').length,
  };
}

export interface BenefitMonths {
  /** 1 月から 12 月まで。権利が決まる月に置いた円 */
  readonly byMonth: readonly number[];
  /** 月に分けられない円。割引は、いつ使うかが分からない */
  readonly undated: number;
}

/**
 * 数えた優待を、権利が決まる月に分ける。`byMonth` と `undated` を全部足すと、残した持ち分の `byLot` の合計に
 * なる。持ち分をしぼって割り切れないときの端数は、早い月に寄せる
 * @param keeps 残す持ち分か。`byLot` の番号で聞く
 */
export function benefitMonths(
  { rows }: Pick<BenefitYear, 'rows'>,
  keeps: (index: number) => boolean,
): BenefitMonths {
  const byMonth = Array.from({ length: 12 }, () => 0);
  let undated = 0;
  for (const { benefit, byLot = [] } of rows) {
    const yen = sum(byLot.filter((_, index) => keeps(index)));
    // 数えなかった優待の月は、範囲を確かめていない
    if (yen === 0) continue;
    const months = benefit.kind === 'amount' ? [...new Set(benefit.months)] : [];
    if (months.length === 0) undated += yen;
    months
      .sort((a, b) => a - b)
      .forEach((month, index) => {
        const extra = index < yen % months.length ? 1 : 0;
        byMonth[month - 1] = (byMonth[month - 1] ?? 0) + Math.floor(yen / months.length) + extra;
      });
  }
  return { byMonth, undated };
}

/** 株数の割合で分ける。端数は、足すと元の額になるように、前から順に寄せる */
function spread(yen: number, lots: Owner['lots'], byLot: number[]): void {
  const whole = lots.reduce((total, { quantity }) => total + quantity, 0n);
  let [passed, given] = [0n, 0];
  for (const { index, quantity } of lots) {
    passed += quantity;
    const until = Number((BigInt(yen) * passed) / whole);
    byLot[index] = (byLot[index] ?? 0) + until - given;
    given = until;
  }
}

const sum = (values: readonly number[]): number => values.reduce((all, each) => all + each, 0);

/** 1 つの持ち分の、配当と優待を合わせた 1 年分。`yearly` は両方の合計で、`gross` と `net` は現金の配当だけ */
export type LotYield = Pick<LotFigures, 'value' | 'cost'> &
  Pick<LotDividend, 'yearly' | 'gross' | 'net'>;

/**
 * 優待も入れた利回りに使う持ち分。`dividendTotal` に渡す。買値か値段のない持ち分は、株数で分けた優待も一緒に
 * 外れるので、残りの持ち分の利回りが高く見えない。配当の予定がなくても、優待があれば、どの持ち分も入る
 * @param held 数える持ち分のすべて。配当の予定がなければ `dividend` は undefined
 */
export function yieldsWithBenefits<L extends Pick<HeldLot, 'quantity'>>(
  { byLot, yen }: Pick<BenefitYear, 'byLot' | 'yen'>,
  held: readonly {
    readonly lot: L;
    readonly figures: LotFigures;
    readonly dividend: LotDividend | undefined;
  }[],
): (LotYield & { readonly lot: L })[] {
  return held.flatMap(({ lot, figures, dividend }, index) => {
    if (!dividend && (yen === 0 || !isHolding(lot.quantity))) return [];
    const { yearly = 0, gross = 0, net = 0 } = dividend ?? {};
    const [value, cost] = [figures.value, yieldCostOf(figures)];
    return [{ lot, value, cost, yearly: yearly + (byLot[index] ?? 0), gross, net }];
  });
}
