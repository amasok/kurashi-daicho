import type { AgentToken } from '@torisetsu/crypto';
import {
  askKey,
  type CalendarDate,
  changedItems,
  changesToCheck,
  currencyOf,
  dateInJapan,
  earningsDayOf,
  type EarningsProblem,
  type DatedPrice,
  fillRounds,
  pastDates,
  type Product,
  type Quote,
  rateOfPercent,
  isRoutinePaid,
  itemsToCheck,
  isStock,
  itemKey,
  quoteKey,
  uncheckedItems,
  setEarningsDay,
  setQuote,
  type StaleItem,
  staleItemsOf,
  withRate,
  keepsBalance,
  enteredQuote,
  enteredQuotes,
  mayBeSplit,
  type MissingDividend,
  missingDividends,
  monthsWithoutHold,
  needsBenefits,
  quoteToCompare,
  ratiosToDay,
  shownPrice,
  timesRatios,
  withShownPrice,
} from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
import { allRead } from './all-read.ts';
import {
  assetProblemOr,
  type AssetRefusal,
  currencyProblem,
  type DividendRound,
  hasAmounts,
  inUnits,
  isJustChecked,
  losesDividends,
  type PaidDividend,
  pricedPer,
  shownBond,
  shownQuote,
  shownUnsorted,
  withDividends,
  withPaidDividends,
  withPayoutRatio,
  withProfileText,
} from './assets.ts';
import {
  type BenefitChanges,
  benefitChangesOf,
  type FoundBenefits,
  foundBenefitsOf,
  losesBenefits,
  touchesBenefits,
  withFoundBenefits,
} from './benefits.ts';
import {
  type EnteredBalance,
  type LastBalance,
  shownStaleBalance,
  type StaleName,
  withGivenBalance,
} from './balance-updates.ts';
import type { GivenBalance } from './balances.ts';
import { openCursor, sealCursor } from './cursor.ts';
import { type EditProductRefusal, writeEdit } from './edit-product.ts';
import type { AgentSession, SealedProduct, ToolDependencies, WritingSession } from './ports.ts';
import { priceShower } from './price-sheets.ts';
import type { ReadRefusal } from './products.ts';
import { openPriced, type PricedProduct, refusesAssets, wholeOf } from './records.ts';
import { enterToWrite, openVaultKeys, type VaultKeys } from './session.ts';

// 更新が要る資産を返し、値段・債券の利率・配当・優待・会社のことを更新する (docs/assets.md の「エージェント」)

/**
 * 更新が要る資産だけを、1 回で読める分から返す。積立と再投資で足りない日も、日付だけを返し、額は返さない。数・買値・持ち主・口座・保管場所・評価額は返さない。
 * 値段を調べるのに要らず、調べる間に外へ出さないため。入った配当の記録がない月と株主優待は、「すべて」のトークンにだけ返す
 */
export async function listStaleAssets(
  { sessions, products, now }: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
  cursor: string | undefined,
) {
  if (uncounted.assetScope === 'none') return { refusal: 'assets-hidden' } as const;
  const at = now();
  // 書けないものを返しても、更新できない
  const session = await enterToWrite(sessions, uncounted, at);
  if ('refusal' in session) return session;

  const keys = await openVaultKeys(session, token);
  const asked = ['list_stale_assets'];
  const after = cursor === undefined ? 0 : await openCursor(session, keys.current, cursor, asked);
  if (after === undefined) return { refusal: 'cursor-mismatch' } as const;
  const page = await products.page(session, after, at);
  if (!page) return { refusal: await sessions.whyClosed(session, at) } as const;

  const today = dateInJapan(at);
  const opened = await Promise.all(
    page.products.map(async (sealed) => ({
      sealed,
      product: await openPriced(session, keys, sealed, today),
    })),
  );
  const found = opened.flatMap(({ sealed, product }) =>
    typeof product === 'string' ? [] : [{ sealed, product }],
  );
  const show = await priceShower(
    products,
    session,
    keys,
    found.map(({ product }) => product),
    at,
  );
  const last = page.products.at(-1);
  return {
    today,
    assets: found.flatMap(({ sealed, product }) => {
      const shown = show(sealed.id, product);
      return [...staleOf(sealed, shown, wholeOf(session, shown), at, today)];
    }),
    unreadable: opened.filter(({ product }) => product === 'unreadable').length,
    cursor:
      page.more && last ? await sealCursor(session, keys.current, last.change, asked) : undefined,
  };
}

/** 1 つの資産で、1 度に頼む日の数。残りは、入れた後の次の回に頼む */
const SHOWN_DATES = 12;

/** 値段の要る日。日付だけで、額は返さない */
const shownPastDates = (product: PricedProduct, today: CalendarDate) =>
  pastDates(product, today)
    .slice(0, SHOWN_DATES)
    .map(({ on, needsDistribution }) => ({ on, ...(needsDistribution && { needsDistribution }) }));

/** 次の決算発表日。会社のことを調べるときに、合っているかを見てもらい、なければ調べてもらう */
function shownEarnings(product: PricedProduct, items: readonly StaleItem[]) {
  const isAsked = (['earnings', 'dividends', 'profile'] as const).some((each) =>
    items.includes(each),
  );
  if (!isAsked || !isStock(product.asset)) return {};
  const earningsOn = earningsDayOf(product);
  return earningsOn === undefined ? { earningsOnMissing: true } : { earningsOn };
}

/** @param whole 「値段の更新だけ」のトークンなら undefined */
function staleOf(
  { id }: Pick<SealedProduct, 'id'>,
  product: PricedProduct,
  whole: Product | undefined,
  at: number,
  today: CalendarDate,
) {
  if (whole && keepsBalance(whole.asset)) return shownStaleBalance(id, whole, at, today);
  const items = staleItemsOf(product, at, today);
  const missing: readonly MissingDividend[] = whole ? missingDividends(whole, today) : [];
  const isUnchecked = whole ? needsBenefits(whole, at, today) : false;
  // 決算と一緒に優待も確かめてもらうので、比べられるように、古くなくても返す
  const benefits =
    whole && (isUnchecked || items.includes('earnings')) ? foundBenefitsOf(whole) : undefined;
  const stale: readonly StaleName[] = [
    ...items,
    ...(missing.length > 0 ? (['dividendPaid'] as const) : []),
    ...(isUnchecked ? (['benefits'] as const) : []),
  ];
  // これだけを理由には頼まない。配当を確かめるときに、一緒に調べてもらう
  const unset = items.includes('dividends') ? monthsWithoutHold(product) : [];
  const { name, asset } = product;
  const dates = shownPastDates(product, today);
  if (stale.length + dates.length === 0 || !asset) return [];
  const { type, code, purity } = asset;
  return [
    {
      ...{ id, name, code, type, ...shownUnsorted(product), purity, bond: shownBond(product) },
      ...{ currency: currencyOf(asset), pricedPer: pricedPer(product) },
      last: shownQuote(product, today),
      stale,
      ...(missing.length > 0 && { missingDividends: missing }),
      ...(unset.length > 0 && { holdUntilMissing: unset }),
      ...benefits,
      ...shownEarnings(product, items),
      ...(dates.length > 0 && { pastDates: dates }),
    },
  ];
}

export interface PastPrice {
  readonly on: string;
  readonly price?: number | undefined;
  readonly priceChecked?: boolean | undefined;
  readonly distribution?: number | undefined;
  /** その日の値段は、なかった */
  readonly none?: true | undefined;
}

/** 形と長さは、もう確かめてある。渡さなかった項目は変えない */
export interface AssetUpdate extends FoundBenefits, GivenBalance {
  readonly id: string;
  /** 渡した額の通貨 */
  readonly currency?: Currency | undefined;
  readonly price?: number | undefined;
  /** いつの値段か。`price` と一緒に渡す */
  readonly priceOn?: string | undefined;
  /** 前の値段と大きく違っていても、確かめてある */
  readonly priceChecked?: boolean | undefined;
  /** `pastDates` で頼んだ日の値段 */
  readonly dates?: readonly PastPrice[] | undefined;
  /** 変動金利の債券の、年の利率 (%) */
  readonly ratePercent?: number | undefined;
  readonly dividends?: readonly DividendRound[] | undefined;
  /** 実際に入った配当。値段の更新だけのトークンは渡せない */
  readonly paidDividends?: readonly PaidDividend[] | undefined;
  readonly payoutRatio?: number | undefined;
  readonly profile?: string | undefined;
  readonly earningsOn?: string | undefined;
  /** 過ぎた発表日の、次の日がまだ決まっていない */
  readonly earningsUndecided?: true | undefined;
}

const EARNINGS_PROBLEMS = {
  'not-stock': 'earnings-not-stock',
  'out-of-range': 'earnings-out-of-range',
  ahead: 'earnings-ahead',
  'too-large': 'too-large',
} as const satisfies Record<EarningsProblem, string>;

export type AssetUpdateRefusal =
  | ReadRefusal
  | EditProductRefusal
  | AssetRefusal
  /** 資産ではない */
  | 'not-asset'
  | 'disposed-asset'
  /** 渡した日が、いまの値段の日より前 */
  | 'older-price'
  /** 前の値段の 2 倍を超えるか、半分に満たない */
  | 'price-jump'
  /** 株式分割か併合かもしれない */
  | 'maybe-split'
  /** 前の日の値段と比べる値段が、まだ 1 つもない */
  | 'no-price'
  /** 分配金が、基準価額に比べて大きすぎる */
  | 'large-distribution'
  /** いまある予定が減るか、「いつまで持つか」がなくなる */
  | 'drops-dividends'
  /** 値段の更新だけのトークンが、入った配当を渡した */
  | 'paid-dividends-hidden'
  /** 値段の更新だけのトークンが、株主優待のことを渡した */
  | 'benefits-hidden'
  /** 値段の更新だけのトークンが、現金・預金の残高を渡した */
  | 'balance-hidden'
  /** 現金・預金ではないものに、残高を渡した */
  | 'not-cash'
  /** 渡した日が、いまの残高の日より前 */
  | 'older-balance'
  | (typeof EARNINGS_PROBLEMS)[EarningsProblem]
  /** 例外が出た。書けたかどうかは分からない */
  | 'write-failed';

type Result = { readonly id: string } & (
  | {
      readonly status: 'written' | 'unchanged';
      /** 頼んでいないか、もう済んでいて、使わなかった日 */
      readonly ignored?: readonly string[];
      /** まだ値段の要る日。続けて呼べば済むように返す */
      readonly pastDates?: ReturnType<typeof shownPastDates>;
      /** 入れた残高と、前の残高との差。桁の間違いに気づけるように返す */
      readonly balance?: EnteredBalance;
    }
  | {
      readonly status: 'refused';
      readonly refusal: AssetUpdateRefusal;
      /** 値段を比べた、前の値段 */
      readonly last?: ReturnType<typeof shownQuote>;
      /** 日付を比べた、いまの残高 */
      readonly lastBalance?: LastBalance;
      /** 断るもとになった、頼んだ日 */
      readonly date?: string | undefined;
    }
);

/** ほかの変更と重なったら、読み直して、もう 1 度だけ書く */
const MAX_ATTEMPTS = 2;

/** 1 度に渡せる数は、道具の引数で決めている。書いた後に送り直しても、同じ中身なら増えない */
export async function updateAssets(
  dependencies: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
  updates: readonly AssetUpdate[],
) {
  if (uncounted.assetScope === 'none') return { refusal: 'assets-hidden' } as const;
  // 記録を見る前に、範囲だけで断る。同じ月の記録があるかどうかを、断り方で伝えないため
  if (refusesAssets(uncounted) && updates.some(({ paidDividends }) => paidDividends)) {
    return { refusal: 'paid-dividends-hidden' } as const;
  }
  if (refusesAssets(uncounted) && updates.some(touchesBenefits)) {
    return { refusal: 'benefits-hidden' } as const;
  }
  if (refusesAssets(uncounted) && updates.some(({ balance }) => balance !== undefined)) {
    return { refusal: 'balance-hidden' } as const;
  }
  const { sessions, now } = dependencies;
  const at = now();
  const session = await enterToWrite(sessions, uncounted, at);
  if ('refusal' in session) return session;
  const keys = await openVaultKeys(session, token);

  const results: Result[] = [];
  for (const update of updates) {
    const result = await tryUpdate(dependencies, session, token, keys, update, at);
    results.push({ id: update.id, ...result });
  }
  return { results };
}

/** 例外が出ても、書けたか分からないことを返せるようにする */
async function tryUpdate(...args: Parameters<typeof updateOne>) {
  try {
    return await updateOne(...args);
  } catch {
    // 例外には、鍵や中身が入りうる
    args[0].reportError?.();
    return { status: 'refused', refusal: 'write-failed' } as const;
  }
}

async function updateOne(
  dependencies: ToolDependencies,
  session: WritingSession,
  token: AgentToken,
  keys: VaultKeys,
  given: AssetUpdate,
  at: number,
) {
  const { sessions, products } = dependencies;
  const today = dateInJapan(at);
  const refuse = (refusal: AssetUpdateRefusal, last?: ReturnType<typeof shownQuote>) =>
    ({ status: 'refused', refusal, ...(last && { last }) }) as const;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const sealed = await products.find(session, given.id, at);
    if (sealed === undefined) return refuse(await sessions.whyClosed(session, at));
    if (!sealed || sealed.deleted) return refuse('not-found');
    const product = await openPriced(session, keys, sealed, today);
    if (typeof product === 'string') return refuse(product);
    if (product.disposedOn !== undefined) return refuse('disposed-asset');

    const account = keepsBalance(product.asset) ? wholeOf(session, product) : undefined;
    if (account) {
      const { id, currency, balance: amount, balanceOn, ...others } = given;
      if (Object.values(others).some((value) => value !== undefined)) return refuse('only-balance');
      const amounts = { currency, balance: amount, balanceOn };
      const entered = withGivenBalance(account, amounts, today, at);
      if ('refusal' in entered) return { status: 'refused', ...entered } as const;
      const { after, balance } = entered;
      if (after === account) return { status: 'unchanged', balance } as const;
      const target = { id, version: sealed.version, at };
      const written = await writeEdit(dependencies, session, token, keys, {
        ...{ ...target, action: 'edit', before: account, after },
      });
      if (written === 'conflict') continue;
      return 'refusal' in written
        ? refuse(written.refusal)
        : ({ status: 'written', balance } as const);
    }
    if (given.balance !== undefined) return refuse('not-cash');
    const update = inUnits(product, given);
    if (typeof update === 'string') return refuse(update);
    const hasPrice = update.price !== undefined || update.dates !== undefined;
    const { dividends, paidDividends } = update;
    const hasDividends = hasAmounts({ dividends, dividendLog: paidDividends });
    const wrong = currencyProblem(product, update.currency, hasPrice || hasDividends);
    if (wrong) return refuse(wrong);

    const show = await priceShower(products, session, keys, [product], at);
    const shown = show(update.id, product);
    const isDropping = losesDividends(product, dividends);
    if (isDropping && !session.canDelete) return refuse('drops-dividends');
    const whole = touchesBenefits(update) ? wholeOf(session, product) : undefined;
    const benefits = whole && benefitChangesOf(whole, update);
    if (benefits === 'benefit-value') return refuse(benefits);
    const isRemoving = (benefits?.removeBenefitIds ?? []).length > 0;
    if (isRemoving && !session.canDelete) return refuse('cannot-delete');
    const isLosing = whole && benefits ? losesBenefits(whole, benefits) : false;
    if (isLosing && !session.canDelete) return refuse('drops-benefits');
    const filled = withPastPrices(product, shown, update, today, at);
    if ('refusal' in filled) {
      const { refusal, date } = filled;
      const last =
        date && isCompared(refusal) ? comparedPrice(shown, update, date, today) : undefined;
      return { ...refuse(refusal, last), date };
    }
    const after = applyUpdate(filled.product, shown, update, benefits, today, at);
    if (typeof after === 'string') {
      const last = isCompared(after) && comparedQuote(shown, update.priceOn, today);
      return refuse(after, last || undefined);
    }
    const left = shownPastDates(after, today);
    const rest = {
      ...(filled.ignored.length > 0 && { ignored: filled.ignored }),
      ...(left.length > 0 && { pastDates: left }),
    };
    if (after === product) return { status: 'unchanged', ...rest } as const;
    const priced = after.quotes?.find(
      (quote) => !product.quotes?.some((before) => isEqualQuote(before, quote)),
    );
    const asked =
      update.price !== undefined && priced && asksPrice(product, shown, priced, today)
        ? [quoteKey(priced), askKey(quoteKey(priced))]
        : [];
    const written = await writeEdit(dependencies, session, token, keys, {
      ...{ id: update.id, version: sealed.version, at },
      ...{ action: isDropping || isRemoving || isLosing ? 'empty' : 'edit', before: product },
      after: withShownPrice(after, show(update.id, after)),
      unchecked: [...filled.empty, ...asked],
      routine: routineItems(product, after, filled.doubted),
    });
    if (written === 'conflict') continue;
    return 'refusal' in written
      ? refuse(written.refusal)
      : ({ status: 'written', ...rest } as const);
  }
  return refuse('busy');
}

/** 分配金が、基準価額のこの数分の 1 を超えたら、桁か単位の間違いを疑う。1 回の決算では、ふつう数 % まで */
const LARGE_DISTRIBUTION = 10;

/** 比べた前の値段を、一緒に返すか */
export const isCompared = (refusal: AssetUpdateRefusal): boolean =>
  refusal === 'older-price' || refusal === 'price-jump' || refusal === 'maybe-split';

/** `on` の値段と比べた、前の値段。間に記録済みの株式分割があれば、比率で直してある */
export function comparedQuote(
  shown: Product,
  on: string | undefined,
  today: CalendarDate,
): ReturnType<typeof shownQuote> {
  const last = quoteToCompare(shown, (on ?? today) as CalendarDate, today);
  return last && { price: shownPrice(shown.asset, last.price), on: last.on };
}

/** 頼んだ日の値段と比べるもの。まだ値段のない資産では、一緒に渡された最新の値段 */
function comparedPrice(
  shown: Product,
  { price, priceOn }: Pick<AssetUpdate, 'price' | 'priceOn'>,
  date: string,
  today: CalendarDate,
): ReturnType<typeof shownQuote> {
  const last = comparedQuote(shown, date, today);
  if (last || price === undefined || priceOn === undefined) return last;
  const on = priceOn as CalendarDate;
  return { price: timesRatios(price, ratiosToDay(shown, on, date as CalendarDate)), on };
}

/** 桁や単位の間違いらしい、頼んだ日。`priceChecked` があれば、確かめてある */
function doubtfulDate(
  asset: Product['asset'],
  dates: readonly PastPrice[],
  lastFor: (date: string) => ReturnType<typeof shownQuote>,
): { readonly refusal: AssetUpdateRefusal; readonly date: string } | undefined {
  for (const { on, price, distribution = 0, priceChecked = false } of dates) {
    if (price === undefined || priceChecked) continue;
    const last = lastFor(on);
    if (!last) return { refusal: 'no-price', date: on };
    if (isJump(price, last.price)) return { refusal: 'price-jump', date: on };
    if (mayBeSplit(asset, last, { on: on as CalendarDate, price })) {
      return { refusal: 'maybe-split', date: on };
    }
    if (distribution * LARGE_DISTRIBUTION > price) {
      return { refusal: 'large-distribution', date: on };
    }
  }
  return undefined;
}

/**
 * 頼んだ日の値段で、積立と再投資を記録する。いまの値段 (`quotes`) は変えない。頼んでいない日は使わずに、
 * そのことだけを返す。調べている間に人が入れた日があっても、ほかの日と今日の値段は書けるように
 */
function withPastPrices(
  product: Product,
  shown: Product,
  update: AssetUpdate,
  today: CalendarDate,
  at: number,
):
  | {
      readonly product: Product;
      readonly ignored: readonly string[];
      readonly empty: readonly string[];
      /** `priceChecked` がなければ断っていた日 */
      readonly doubted: readonly string[];
    }
  | { readonly refusal: AssetUpdateRefusal; readonly date?: string | undefined } {
  const { dates = [] } = update;
  if (dates.length === 0) return { product, ignored: [], empty: [], doubted: [] };
  const asked = new Set<string>(pastDates(product, today).map(({ on }) => on));
  const wanted = dates.filter(({ on }) => asked.has(on));
  const lastFor = (date: string) => comparedPrice(shown, update, date, today);
  const doubtful = doubtfulDate(product.asset, wanted, lastFor);
  if (doubtful) return doubtful;
  // 口数は、次に調べても直らない。信じてよい値段と比べられなければ、確かめてもらう
  const trusted = { ...shown, quotes: trustedQuotes(shown, today) };
  const doubted = wanted
    .filter((date) =>
      doubtfulDate(product.asset, [{ ...date, priceChecked: false }], (on) =>
        comparedQuote(trusted, on, today),
      ),
    )
    .map(({ on }) => on);
  // 頼んだ日だけを使う。「ない」と返した次の営業日や、人が決めるのを待つ日は、値段を確かめていない
  const unasked = dates.flatMap(({ on }) => (asked.has(on) ? [] : [on]));
  const answers = wanted.map((date): DatedPrice => {
    // 確かめた印は `doubtfulDate` が使う。値段がなかった日は、`price` がないことで分かる
    const own: Omit<PastPrice, 'priceChecked' | 'none'> = date;
    const { on, price, distribution, ...rest } = own;
    allRead(rest);
    return { on: on as CalendarDate, price, distribution };
  });
  const filled = fillRounds(product, answers, today, at);
  if ('product' in filled) {
    const { empty } = filled;
    return { product: filled.product, ignored: [...unasked, ...filled.ignored], empty, doubted };
  }
  const refusal = assetProblemOr(filled.problem);
  // 理由を渡したので、記録は返らない
  return { refusal: typeof refusal === 'string' ? refusal : 'busy', date: filled.on };
}

/**
 * 頼むたびに回る更新で書いたので、人に確かめてもらわない項目の名前 (docs/assets.md の「確かめてもらうもの」)。
 * 会社のことと配当性向、入った配当、予定どおりの積立と再投資の買い増し
 * @param doubted 前の値段と大きく違う値段を入れた日。その日の買い増しは、次に調べても直らないので、確かめてもらう
 */
function routineItems(before: Product, after: Product, doubted: readonly string[]): string[] {
  const isNew = (list: readonly { readonly id: string }[] = [], id: string) =>
    !list.some((each) => each.id === id);
  const others = ({ asset, ...product }: Product): Product => {
    if (!asset) return product;
    const left = { ...asset };
    delete left.profile;
    delete left.payoutRatio;
    return { ...product, asset: left };
  };
  return [
    ...(changedItems(others(before), others(after)).includes('asset') ? [] : ['asset']),
    ...(after.dividendLog ?? [])
      .filter((record) => isNew(before.dividendLog, record.id) && isRoutinePaid(record))
      .map(({ id }) => itemKey('dividendLog', id)),
    ...(after.trades ?? [])
      .filter(({ id, on, from }) => {
        return from !== undefined && isNew(before.trades, id) && !doubted.includes(on);
      })
      .map(({ id }) => itemKey('trade', id)),
  ];
}

/**
 * まとめて入れても、人に確かめてもらう値段か。人が同じ日に入れた値段と違うか、前の日までに入れた値段の 2 倍を
 * 超えるか半分に満たないとき。同じ日にもう確かめてもらっているなら、まだ確かめてもらう
 * @param product 銘柄の記録のまま
 * @param shown まとめて入れた値段も合わせたもの
 */
export function asksPrice(
  product: Product,
  shown: Product,
  { on, price }: Pick<Quote, 'on' | 'price'>,
  today: CalendarDate,
): boolean {
  const key = quoteKey({ on });
  const own = enteredQuotes(product).find((quote) => quote.on === on);
  if (own && !uncheckedItems(product).includes(key)) return own.price !== price;
  if (itemsToCheck(shown).includes(askKey(key))) return true;
  const trusted = trustedQuotes(shown, today).filter((quote) => quote.on < on);
  // どれも今日入れたものなら、はじめのものと比べる。1 つもなければ、はじめての値段
  const [oldest] = enteredQuotes(shown).toSorted((a, b) => (a.on < b.on ? -1 : 1));
  if (trusted.length === 0 && oldest && itemsToCheck(shown).includes(askKey(quoteKey(oldest)))) {
    // 書き換えた値段を元にすると、続けて書いた値段に印が付かない。人が入れていた値段と比べる
    const before = changesToCheck(shown).changes.find(
      ({ key }) => key === quoteKey(oldest),
    )?.before;
    if (before === undefined) return true;
    trusted.push(before as Quote);
  }
  const quotes = trusted.length > 0 ? trusted : oldest ? [oldest] : [];
  const last = quoteToCompare({ ...shown, quotes }, on, today);
  return last !== undefined && isJump(price, last.price);
}

/**
 * 値段を比べる元にしてよいもの。人が入れたか確かめたものと、エージェントが前の日までに入れて、確かめてもらって
 * いないもの。同じ日に入れたものと比べると、少しずつ何度も動かして、印を付けずに何倍にもできるため
 */
const trustedQuotes = (shown: Product, today: CalendarDate): Quote[] =>
  enteredQuotes(shown).filter((quote) => {
    const key = quoteKey(quote);
    if (!uncheckedItems(shown).includes(key)) return true;
    return !itemsToCheck(shown).includes(askKey(key)) && dateInJapan(quote.checkedAt) < today;
  });

/** 2 倍を超えるか、半分に満たない */
const isJump = (price: number, last: number): boolean => price > last * 2 || price * 2 < last;

/**
 * @param shown まとめて入れた値段も合わせたもの。前の値段と比べるのに使う
 * @returns 何も変わらなければ、渡された記録をそのまま返す
 */
function applyUpdate(
  product: Product,
  shown: Product,
  // 通貨と優待と残高は `updateOne` が、日ごとの値段は `withPastPrices` が使う
  update: Omit<AssetUpdate, 'id' | 'currency' | 'dates' | keyof FoundBenefits | keyof GivenBalance>,
  benefits: BenefitChanges | undefined,
  today: CalendarDate,
  at: number,
): Product | AssetUpdateRefusal {
  const { price, priceOn, priceChecked, ratePercent, dividends, ...others } = update;
  const { paidDividends, payoutRatio, profile, earningsOn, earningsUndecided, ...rest } = others;
  allRead(rest);
  const steps: ((now: Product) => Product | AssetUpdateRefusal)[] = [
    (now) =>
      price === undefined || priceOn === undefined
        ? now
        : withPrice(now, shown, { price, on: priceOn as CalendarDate, priceChecked }, today, at),
    (now) => (ratePercent === undefined ? now : checkedRate(now, ratePercent, at)),
    (now) => (dividends ? withDividends(now, dividends, at) : now),
    (now) => (paidDividends ? withPaidDividends(now, paidDividends, today, at) : now),
    (now) =>
      benefits
        ? withFoundBenefits(now, benefits, (checkedAt) => isJustChecked(checkedAt, at), at)
        : now,
    (now) => (payoutRatio === now.asset?.payoutRatio ? now : withPayoutRatio(now, payoutRatio)),
    (now) => (profile === undefined ? now : changedProfile(now, profile, today, at)),
    (now) =>
      earningsOn === undefined && !earningsUndecided
        ? now
        : changedEarnings(now, earningsOn, today, at),
  ];
  let after = product;
  for (const step of steps) {
    const next = step(after);
    if (typeof next === 'string') return next;
    after = next;
  }
  const { agent } = product;
  return after !== product && agent ? { ...after, agent } : after;
}

function checkedRate(product: Product, percent: number, at: number): Product | AssetRefusal {
  const { asset } = product;
  const rate = rateOfPercent(percent);
  return asset?.bond?.floating && asset.bond.rate === rate && isJustChecked(asset.rateCheckedAt, at)
    ? product
    : assetProblemOr(withRate(product, rate, at));
}

function changedProfile(product: Product, text: string, today: CalendarDate, at: number) {
  const after = withProfileText(product, text, today, at);
  if (typeof after === 'string') return after;
  const [before, written] = [product.asset?.profile, after.asset?.profile];
  return before?.text === written?.text && before?.on === written?.on ? product : after;
}

function changedEarnings(
  product: Product,
  given: string | undefined,
  today: CalendarDate,
  at: number,
): Product | AssetUpdateRefusal {
  const on = given as CalendarDate | undefined;
  const after = setEarningsDay(product, on, today, at);
  if (typeof after === 'string') return EARNINGS_PROBLEMS[after];
  const { earningsOn, earningsCheckedAt } = product.asset ?? {};
  return earningsOn === on && isJustChecked(earningsCheckedAt, at) ? product : after;
}

interface GivenPrice {
  readonly price: number;
  readonly on: CalendarDate;
  readonly priceChecked?: boolean | undefined;
}

function withPrice(
  product: Product,
  shown: Product,
  given: GivenPrice,
  today: CalendarDate,
  at: number,
): Product | AssetUpdateRefusal {
  const checked = checkedPrice(shown, given, today, at);
  if (typeof checked === 'string') return checked === 'unchanged' ? product : checked;
  // 値段の記録に同じ日のものがあれば、それより後に確かめたことにする
  const beside = shown.quotes?.find(({ on }) => on === checked.on);
  const isBeside = beside && !product.quotes?.some((own) => isEqualQuote(own, beside));
  const checkedAt = isBeside ? Math.max(at, beside.checkedAt + 1) : at;
  return assetProblemOr(setQuote(product, { ...checked, checkedAt }, at));
}

const isEqualQuote = (a: Quote, b: Quote): boolean =>
  a.on === b.on && a.price === b.price && a.checkedAt === b.checkedAt;

/**
 * 渡された値段を、前の値段と比べる
 * @returns 書く日付と値段。確かめたばかりの同じ値段なら 'unchanged'
 */
export function checkedPrice(
  shown: Product,
  { price, on, priceChecked = false }: GivenPrice,
  today: CalendarDate,
  at: number,
): Pick<Quote, 'on' | 'price'> | 'unchanged' | AssetUpdateRefusal {
  if (on > today) return 'future-date';
  const last = enteredQuote(shown, today);
  // 古い値段を足しても、いまの値段は変わらない。確かめたことにもしない
  if (last && on < last.on) {
    // 休みの日に人が入れた値段と同じなら、それを確かめたことにする
    if (price !== last.price) return 'older-price';
    return checkedPrice(shown, { price, on: last.on }, today, at);
  }
  const compared = quoteToCompare(shown, on, today);
  if (compared && !priceChecked) {
    if (isJump(price, compared.price)) return 'price-jump';
    if (mayBeSplit(shown.asset, compared, { on, price })) return 'maybe-split';
  }
  if (last?.on === on && last.price === price && isJustChecked(last.checkedAt, at)) {
    return 'unchanged';
  }
  return { on, price };
}
