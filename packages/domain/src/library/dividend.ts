import {
  isBond,
  isCash,
  isCrypto,
  isGold,
  isHolding,
  isMmf,
  isKnownWrapper,
  isUnitPrice,
  dollarsInYen,
  inCents,
  type LotFigures,
  perOf,
  ONE,
  ratioOf,
  scaled,
  yenOf,
  yieldCostOf,
} from './asset.ts';
import { bondOf, interestOf, interestPerPar, interestYen } from './bond.ts';
import { addMonths, type CalendarDate, parseCalendarDate } from './calendar-date.ts';
import { isDollar } from './currency.ts';
import { type HeldLot, holdsAny } from './holding.ts';
import { accepts, kindOf } from './kinds.ts';
import { mmfPlans } from './mmf.ts';
import type { Asset, Dividend, DividendRecord, Lot, NewerProduct, Product } from './product.ts';
import { nameKey } from './similar.ts';

// 配当の予定から求める、1 年の配当・税引き後の目安・利回り (docs/assets.md の A-3)。記録に足す・直すのは
// `dividend-record.ts`

type AnyProduct = Product | NewerProduct;

/** 配当か利子が入るか。金と暗号資産と現金には、入らない。預金の利子は、残高に入る */
export const paysDividends = (product: Pick<AnyProduct, 'kind' | 'asset'>): boolean =>
  accepts(kindOf(product), 'asset') &&
  !isGold(product.asset) &&
  !isCrypto(product.asset) &&
  !isCash(product.asset);
/** 配当の予定と、高配当の印と、配当性向を入れられるか。債券の利子と MMF の分配金の予定は、利率から決まる */
export const plansDividends = (product: Pick<AnyProduct, 'kind' | 'asset'>): boolean =>
  paysDividends(product) && !isBond(product.asset) && !isMmf(product.asset);

/** 1 株あたりの額として使えるか */
export const isDividendAmount = (amount: number | undefined): amount is number =>
  isUnitPrice(amount) && amount > 0;
export const isMonth = (month: number): boolean =>
  Number.isInteger(month) && month >= 1 && month <= 12;

/** 「いつまで持つか」は、月と日だけを持つ。うるう年の日付にして確かめ、2 月 29 日も受け取る */
const LEAP_YEAR = 2000;
/** @returns 暦にない日なら undefined */
export const holdDayOf = (holdUntil: string | undefined): CalendarDate | undefined =>
  holdUntil === undefined ? undefined : parseCalendarDate(`${String(LEAP_YEAR)}-${holdUntil}`);

/** 今日以後で、はじめの「いつまで持つか」。2 月 29 日は、うるう年でなければ 28 日にする */
export function nextHoldOn(
  { holdUntil }: Pick<Dividend, 'holdUntil'>,
  today: CalendarDate,
): CalendarDate | undefined {
  const day = holdDayOf(holdUntil);
  if (!day) return undefined;
  const years = Number(today.slice(0, 4)) - LEAP_YEAR;
  const on = addMonths(day, years * 12);
  return on >= today ? on : addMonths(day, (years + 1) * 12);
}

/** 債券の、利子の予定。配当と同じ形にする */
function interestPlans({ asset }: Pick<AnyProduct, 'asset'>): Dividend[] {
  const interest = interestOf(asset);
  if (!interest) return [];
  const amount = interestPerPar(interest);
  return interest.months.map((month) => ({
    ...{ id: `interest-${String(month)}`, amount, month },
    checkedAt: asset?.rateCheckedAt ?? 0,
  }));
}

/**
 * 計算に使える予定。月の順。範囲を外れたものは入れない。債券なら、利率から求めた利子。MMF の見込みは、いまの残高で
 * これからの分だけを計算するので、`comingDividends` だけが返す
 */
export const dividendsOf = (
  product: Pick<AnyProduct, 'kind' | 'asset' | 'dividends'>,
): Dividend[] => {
  if (!paysDividends(product) || isMmf(product.asset)) return [];
  return isBond(product.asset)
    ? interestPlans(product)
    : (product.dividends ?? [])
        .filter(({ amount, month }) => isDividendAmount(amount) && isMonth(month))
        .sort((a, b) => a.month - b.month || (a.id < b.id ? -1 : 1));
};

/** 1 株 (投資信託は `per` 口) あたりの、1 年の配当。予定がなければ undefined */
export function yearlyDividend(product: Parameters<typeof dividendsOf>[0]): number | undefined {
  const dividends = dividendsOf(product);
  const interest = interestOf(product.asset);
  // 1 回分は丸めてあるので、足さない
  if (interest) return interest.rate / 1000;
  return dividends.length > 0
    ? // 足したときの、小数の誤差を落とす
      Number(dividends.reduce((sum, { amount }) => sum + amount, 0).toFixed(4))
    : undefined;
}

/**
 * 次に入るころ。その月の 1 日で返す。今月のものは、今月に実際に入った額を入れてあれば、来年にする
 */
export function nextPaidIn(
  { month }: Pick<Dividend, 'month'>,
  log: readonly Pick<DividendRecord, 'on'>[],
  today: CalendarDate,
): CalendarDate {
  const [year, now] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const isPaid =
    month === now && log.some(({ on }) => on <= today && on.slice(0, 7) === today.slice(0, 7));
  const later = month < now || isPaid ? 1 : 0;
  return `${String(year + later)}-${String(month).padStart(2, '0')}-01` as CalendarDate;
}

/** これから 1 年に、1 回ずつ入る予定。MMF は、利回りからの見込み。債券の、満期の月より後の利子は入れない */
export function comingDividends(
  product: Pick<AnyProduct, 'kind' | 'asset' | 'dividends' | 'dividendLog' | 'balances'>,
  today: CalendarDate,
): Dividend[] {
  if (isMmf(product.asset)) return paysDividends(product) ? mmfPlans(product, today) : [];
  const dividends = dividendsOf(product);
  const last = bondOf(product.asset)?.maturesOn.slice(0, 7);
  return last === undefined
    ? dividends
    : dividends.filter(
        (dividend) => nextPaidIn(dividend, product.dividendLog ?? [], today).slice(0, 7) <= last,
      );
}

/** 新しい順。同じ日なら、ID の順 */
export const dividendLogOf = ({ dividendLog = [] }: Pick<AnyProduct, 'dividendLog'>) =>
  [...dividendLog].sort((a, b) => (a.on === b.on ? (a.id < b.id ? -1 : 1) : a.on < b.on ? 1 : -1));

/** 所得税・復興特別所得税・住民税。10 万分の 1 の単位 */
const TAX = 20_315;
const WHOLE = 100_000;
/** 米国で先に引かれる 10 % */
const US_TAX = 10_000;
const US_NAMES = ['米国', 'アメリカ', 'アメリカ合衆国', 'US', 'USA'].map(nameKey);

/** 国内の税を引かない口座か。NISA と iDeCo */
const isExempt = ({ wrapper }: Pick<Lot, 'wrapper'>): boolean =>
  wrapper !== undefined &&
  isKnownWrapper(wrapper) &&
  (wrapper.startsWith('nisa') || wrapper === 'ideco');

/** 投資信託は、国内で買うものなので、中身が米国でも、分配金から米国の税は引かれない。米国の債券の利子からも、引かれない */
const hasUsTax = (asset: Asset | undefined): boolean =>
  asset?.type !== 'fund' &&
  !isBond(asset) &&
  asset?.region !== undefined &&
  US_NAMES.includes(nameKey(asset.region));

/** 税を引かないか。口座の区分が分からないものは、引く */
export const isUntaxed = (asset: Asset | undefined, lot: Pick<Lot, 'wrapper'>): boolean =>
  isExempt(lot) && !hasUsTax(asset);

/** 税引き後の目安 (円)。端数は切り捨てる */
export function afterTax(gross: number, asset: Asset | undefined, lot: Pick<Lot, 'wrapper'>) {
  const kept = [hasUsTax(asset) ? WHOLE - US_TAX : WHOLE, isExempt(lot) ? WHOLE : WHOLE - TAX];
  const top = kept.reduce((total, rate) => total * BigInt(rate), BigInt(gross));
  return Number(top / BigInt(WHOLE) ** BigInt(kept.length));
}

/** 1 つの持ち分に、1 回で入る額 (円)。ドル建ては、いまのレートで円にしたもの */
export interface DividendPayment {
  readonly dividend: Dividend;
  /** 税を引く前 */
  readonly gross: number;
  /** 税引き後の目安 */
  readonly net: number;
}

/** 1 つの持ち分の、1 年の配当と、利回りに使う額 */
export interface LotDividend extends Pick<LotFigures, 'value' | 'cost'> {
  /** ドル建てだけ。1 年分のドル (セント)。税を引く前 */
  readonly dollars?: number | undefined;
  readonly payments: readonly DividendPayment[];
  /** 利回りに使う、1 年分。満期が近い債券では、これから入る額 (`gross`) より多い */
  readonly yearly: number;
  readonly gross: number;
  readonly net: number;
}

/**
 * 1 回ごとに円へ四捨五入してから足す。どう分けて足しても、合計が合う
 * @param figures `lotFigures` の結果
 * @param today 債券の、満期の後の利子を入れないために使う
 * @param usdSen ドル建てを円にする、いまの 1 ドルの銭
 * @returns 予定がないか、ドル建てでレートが分からないか、いま持っている数が分からないか、もう持っていなければ undefined で、0 円とはみなさない
 */
export function lotDividend(
  product: Pick<AnyProduct, 'kind' | 'asset' | 'dividends' | 'dividendLog' | 'balances'>,
  lot: HeldLot,
  figures: LotFigures,
  today: CalendarDate,
  usdSen?: number,
): LotDividend | undefined {
  const { asset } = product;
  const per = perOf(asset);
  const dividends = comingDividends(product, today);
  const interest = interestOf(asset);
  const { quantity } = lot;
  if (dividends.length === 0 || !isHolding(quantity) || !isHolding(per)) return undefined;
  const payments = dividends.flatMap((dividend): DividendPayment[] => {
    const gross = interest
      ? interestYen(quantity, interest)
      : isDollar(asset)
        ? dollarsInYen(ratioOf([dividend.amount, quantity], [per]), usdSen)
        : yenOf([dividend.amount, quantity], [per]);
    return gross === undefined ? [] : [{ dividend, gross, net: afterTax(gross, asset, lot) }];
  });
  if (payments.length < dividends.length) return undefined;
  const sum = (name: 'gross' | 'net') => payments.reduce((all, each) => all + each[name], 0);
  const gross = sum('gross');
  const yearly = interest ? (payments[0]?.gross ?? 0) * interest.months.length : gross;
  // 1 年分をまとめてから、セントに丸める
  const amount = dividends.reduce((all, each) => all + scaled(each.amount), 0n);
  return {
    ...{ value: figures.value, cost: yieldCostOf(figures), payments, yearly, gross },
    net: sum('net'),
    ...(isDollar(asset) && {
      dollars: inCents({ top: amount * scaled(quantity), bottom: ONE * scaled(per) }),
    }),
  };
}

export interface DividendTotal {
  /** 利回りに使う、1 年分。税を引く前 */
  readonly yearly: number;
  /** これから 1 年に入る額。税を引く前 */
  readonly gross: number;
  /** 税引き後の目安 */
  readonly net: number;
  /** 取得額での利回り。0.042 なら 4.2 %。求められなければ undefined */
  readonly onCost: number | undefined;
  /** いまの値段での利回り */
  readonly onValue: number | undefined;
  /** 取得額が分からず、取得額での利回りに入れていない持ち分の数 */
  readonly uncosted: number;
  /** 評価額が分からず、いまの値段での利回りに入れていない持ち分の数 */
  readonly unvalued: number;
}

/**
 * 渡した持ち分の合計。利回りは、銘柄ごとの平均ではなく、合計どうしで割る。取得額か評価額の分からない
 * 持ち分は、その利回りから、配当も一緒に外す
 */
export function dividendTotal(
  lots: readonly Pick<LotDividend, 'yearly' | 'gross' | 'net' | 'value' | 'cost'>[],
): DividendTotal {
  const sum = (values: readonly number[]) => values.reduce((all, each) => all + each, 0);
  const against = (name: 'value' | 'cost') => {
    const known = lots.flatMap(({ yearly, [name]: base }) =>
      base === undefined ? [] : [{ yearly, base }],
    );
    const base = sum(known.map((each) => each.base));
    return {
      rate: base > 0 ? sum(known.map(({ yearly }) => yearly)) / base : undefined,
      missing: lots.length - known.length,
    };
  };
  const [cost, value] = [against('cost'), against('value')];
  return {
    yearly: sum(lots.map(({ yearly }) => yearly)),
    gross: sum(lots.map(({ gross }) => gross)),
    net: sum(lots.map(({ net }) => net)),
    onCost: cost.rate,
    onValue: value.rate,
    uncosted: cost.missing,
    unvalued: value.missing,
  };
}

/** 知らせる日数の、初めの値 */
const INITIAL_NOTICE: readonly number[] = [7];
/** 「いつまで持つか」を、何日前に知らせるか。[] なら知らせず、期限の画面にも出さない */
export const holdNoticeOf = ({ notice }: Pick<Dividend, 'notice'>): readonly number[] =>
  notice ?? INITIAL_NOTICE;

/** 期限の画面と通知に出す「いつまで持つか」。持ち分のないものには、出さない */
export const holdDays = (product: AnyProduct) =>
  holdsAny(product)
    ? dividendsOf(product).flatMap((dividend) => {
        const day = holdDayOf(dividend.holdUntil);
        return day ? [{ dividend, day, notice: holdNoticeOf(dividend) }] : [];
      })
    : [];
