import { MAX_AGENT_NAME_LENGTH } from '../agent/index.ts';
import { itemsToCheck, withBefore } from './agent-before.ts';
import { uncheckedItems } from './agent-mark.ts';
import { isAtPar, isCrypto, isGold, isUnitPrice, perOf } from './asset.ts';
import { removeQuote, setQuote } from './asset-record.ts';
import { type CalendarDate, parseCalendarDate } from './calendar-date.ts';
import { currencyOf, isKnownFormat } from './currency.ts';
import { without } from './entries.ts';
import { askKey, quoteKey } from './items.ts';
import {
  type AgentMark,
  type GoneQuote,
  MAX_LIVE_RECORD_BYTES,
  MAX_QUOTES,
  type NewerProduct,
  parseProduct,
  type Product,
  type Quote,
} from './product.ts';
import { newerQuote, quotesWithin } from './quote-limit.ts';
import { sealedBytes, sized } from './record-input.ts';

// エージェントがまとめて入れた値段の記録と、銘柄の記録との合わせ方 (docs/assets.md の「値段の記録」)。
// 書くのはサーバーだけで、画面は読むだけ

/** 製品の記録と同じ並びに置くが、製品としては見せない種類。前の版の画面では「製品」に見える */
export const PRICE_SHEET_KIND = 'prices';
const FORMAT = 3;
const NAME = '資産の値段（AI エージェント）';

/** 1 つの記録に入れる銘柄の数 */
export const PRICE_SHEET_ASSETS = 50;
/** 1 年に作る記録の数 */
export const PRICE_SHEET_PARTS = 4;
const MAX_AGENTS = 8;
/** 名前を残せなかったエージェント */
const SOME_AGENT = 'AI のエージェント';

const DAY = 24 * 60 * 60;

type AnyProduct = Product | NewerProduct;

/**
 * 日付 (`261230`)、値段、その日の日本の 0 時から確かめた時刻までの秒。人に確かめてもらう値段なら、終わりに 1。
 * 前の版は、4 つ目があっても残して読む
 */
type Entry = readonly [day: number, price: number, checked: number, asks?: number];

interface SheetPrices {
  readonly unit: string;
  readonly agent?: number;
  readonly quotes: readonly Entry[];
}

interface SheetAgent {
  readonly name: string;
  readonly by?: string;
}

export interface PriceSheet {
  readonly format: number;
  readonly kind: typeof PRICE_SHEET_KIND;
  readonly name: string;
  readonly warranties: readonly [];
  readonly documents: readonly [];
  readonly editedAt: number;
  readonly year: number;
  readonly agents: readonly SheetAgent[];
  readonly prices: Readonly<Record<string, SheetPrices>>;
}

export const newPriceSheet = (year: number, now: number): PriceSheet => ({
  ...{ format: FORMAT, kind: PRICE_SHEET_KIND, name: NAME, warranties: [], documents: [] },
  ...{ editedAt: now, year, agents: [], prices: {} },
});

type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;

/** 値段の記録か。中身は確かめない */
export const isPriceSheet = (record: unknown): boolean =>
  isFields(record) && record.kind === PRICE_SHEET_KIND;

/**
 * 復号して JSON を読んだものを確かめる。もっと新しい形か、形が合わなければ undefined。
 * おかしな数の値段と、おかしなエージェントの名前は、それだけを外す。そのまま写すと、資産の記録まで読めなくなるため
 */
export function readPriceSheet(value: unknown): PriceSheet | undefined {
  if (!isFields(value) || !isPriceSheet(value) || value.format !== FORMAT) return undefined;
  const { agents, prices, year, editedAt } = value;
  if (!isCount(year) || !isCount(editedAt) || !Array.isArray(agents) || !isFields(prices)) {
    return undefined;
  }
  if (!agents.every(isAgent) || !Object.values(prices).every(isPrices)) return undefined;
  const found = value as unknown as PriceSheet;
  return {
    ...found,
    agents: found.agents.map(readAgent),
    prices: Object.fromEntries(
      Object.entries(found.prices).map(([id, each]) => [
        id,
        { ...each, quotes: each.quotes.filter(isEntry) },
      ]),
    ),
  };
}

const isAgent = (value: unknown): boolean =>
  isFields(value) &&
  typeof value.name === 'string' &&
  (value.by === undefined || typeof value.by === 'string');

const isWritable = (text: string): boolean => text.trim() !== '' && text.isWellFormed();

const readAgent = (agent: SheetAgent): SheetAgent => ({
  ...without(agent, ['by']),
  name:
    isWritable(agent.name) && agent.name.length <= MAX_AGENT_NAME_LENGTH ? agent.name : SOME_AGENT,
  ...(agent.by !== undefined && isWritable(agent.by) && { by: agent.by }),
});

const isPrices = (value: unknown): boolean =>
  isFields(value) &&
  typeof value.unit === 'string' &&
  (value.agent === undefined || isCount(value.agent)) &&
  Array.isArray(value.quotes) &&
  value.quotes.every(
    (entry) =>
      Array.isArray(entry) && entry.length >= 3 && entry.every((each) => typeof each === 'number'),
  );

const isEntry = ([day, price, checked]: Entry): boolean =>
  isCount(day) && isUnitPrice(price) && isCount(checked);

/** 値段の通貨と、いくつ分か。違うものどうしは合わせない。値段の要らないものと、通貨の分からないものは undefined */
export function priceUnit(asset: AnyProduct['asset']): string | undefined {
  const currency = currencyOf(asset);
  if (!asset || !currency || isAtPar(asset)) return undefined;
  return `${currency} ${isGold(asset) ? 'gold' : String(perOf(asset))}`;
}

/** 暗号資産に替えるか持ち方を替えたので、値段の記録の単位と合わなくなったか */
export const isPriceLost = (
  before: Pick<AnyProduct, 'asset'>,
  after: Pick<AnyProduct, 'asset'>,
): boolean => isCrypto(after.asset) && priceUnit(before.asset) !== priceUnit(after.asset);

/** 日付の日本の 0 時 (秒) */
const startOf = (on: CalendarDate): number => Date.parse(on) / 1000 - 9 * 60 * 60;

const dayOf = (on: CalendarDate): number => Number(on.slice(2).replaceAll('-', ''));

/** 値段の記録に入れられる日付か。年を下 2 けたで持つので、2000 年からの 100 年だけ */
export const fitsSheet = (on: CalendarDate): boolean => on.startsWith('20');

const entryOf = ({ on, price, checkedAt }: Quote, asks: boolean): Entry => {
  const checked = Math.max(0, Math.ceil(checkedAt / 1000 - startOf(on)));
  return asks ? [dayOf(on), price, checked, 1] : [dayOf(on), price, checked];
};

function quoteOf([day, price, checked]: Entry): Quote | undefined {
  const digits = String(day).padStart(6, '0');
  const on = parseCalendarDate(`20${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`);
  // 1 万年より先の時刻は、日時として書けない
  if (!on || !isUnitPrice(price) || checked > DAY * 366 * 1000) return undefined;
  return { on, price, checkedAt: (startOf(on) + checked) * 1000 };
}

/** その銘柄の分。単位が違うものは、ないのと同じ */
function sheetQuotes(
  sheet: PriceSheet,
  id: string,
  unit: string,
): { readonly quote: Quote; readonly asks: boolean }[] {
  const found = Object.hasOwn(sheet.prices, id) ? sheet.prices[id] : undefined;
  if (found?.unit !== unit) return [];
  return found.quotes.flatMap((entry) => {
    const quote = quoteOf(entry);
    return quote ? [{ quote, asks: entry[3] === 1 }] : [];
  });
}

/** @param ids 銘柄の ID。移してきたものなら、前の ID も */
type Ids = readonly string[];

/**
 * 値段の記録を合わせて、画面と道具で見せる形にする。エージェントが入れた値段には印を付ける。
 * 返したものは、見せるためだけに使い、記録としては書かない
 * @returns 合わせるものがなければ、渡された記録をそのまま返す
 */
export function withSheets<T extends AnyProduct>(
  product: T,
  ids: Ids,
  sheets: readonly PriceSheet[],
): T {
  const unit = priceUnit(product.asset);
  const isIn = (sheet: PriceSheet): boolean => ids.some((id) => holdsPrices(sheet, id));
  if (unit === undefined || !sheets.some(isIn)) return product;
  const own = new Map((product.quotes ?? []).map((quote) => [quote.on, quote]));
  const gone = new Map((product.quotesGone ?? []).map(({ on, at }) => [on, at]));
  const all = new Map(own);
  const asking = new Set<CalendarDate>();
  let last: { readonly at: number; readonly agent: SheetAgent } | undefined;
  for (const sheet of sheets) {
    for (const id of ids) {
      for (const { quote, asks } of sheetQuotes(sheet, id, unit)) {
        if (quote.checkedAt <= (gone.get(quote.on) ?? -1)) continue;
        const before = all.get(quote.on);
        if (newerQuote(quote, before) !== quote) continue;
        all.set(quote.on, { ...before, ...quote });
        if (asks) asking.add(quote.on);
        else asking.delete(quote.on);
        if (quote.checkedAt > (last?.at ?? -1)) {
          last = { at: quote.checkedAt, agent: agentOf(sheet, id) };
        }
      }
    }
  }
  if (!last) return product;
  const quotes = quotesWithin([...all.values()], product);
  const marked = uncheckedItems(product);
  const added = quotes
    .filter((quote) => own.get(quote.on)?.price !== quote.price)
    .flatMap(({ on }) => {
      const key = quoteKey({ on });
      return asking.has(on) ? [key, askKey(key)] : [key];
    })
    .filter((key) => !marked.includes(key));
  const shown = { ...product, quotes };
  if (added.length === 0) return shown;
  const { agent } = product;
  const base = agent && without(agent, ['by']);
  const mark: AgentMark =
    agent && agent.at > last.at
      ? { ...agent, unchecked: [...marked, ...added] }
      : {
          ...base,
          ...last.agent,
          ...{ at: last.at, action: 'edited', unchecked: [...marked, ...added] },
        };
  // 知らない形の記録は、前の内容も分からない
  return { ...shown, agent: isKnownFormat(product) ? withBefore(product, mark) : mark };
}

const agentOf = ({ agents, prices }: PriceSheet, id: string): SheetAgent => {
  const { name, by } = agents[prices[id]?.agent ?? -1] ?? { name: SOME_AGENT };
  return { name, ...(by !== undefined && { by }) };
};

/** その銘柄が、もう入っているか */
export const holdsPrices = ({ prices }: PriceSheet, id: string): boolean =>
  Object.hasOwn(prices, id);

export const countPrices = ({ prices }: PriceSheet): number => Object.keys(prices).length;

/** まとめて書く、1 つの銘柄の値段 */
export interface SheetPrice {
  readonly id: string;
  readonly unit: string;
  readonly quote: Quote;
  /** 人に確かめてもらう */
  readonly asks?: boolean | undefined;
}

/** 残す数。直近のものと、そのほかの月ごとの最後のもの。1 つ目から順に、大きさの上限に収まるまで試す */
const KEPT = [10, 9, 8, 7, 6, 5, 4, 3, 2].map((recent) => ({ recent, months: 12 }));

/**
 * 値段を入れる。大きさの上限を超えるなら、どの銘柄も同じ数まで、古いものを外す
 * @returns どう減らしても収まらなければ undefined
 */
export function withSheetPrices(
  sheet: PriceSheet,
  prices: readonly SheetPrice[],
  agent: SheetAgent,
  now: number,
): PriceSheet | undefined {
  const { agents, index } = withAgent(sheet, prices, agent);
  const next: Record<string, SheetPrices> = Object.fromEntries(
    Object.entries(sheet.prices).map(([id, found]) => [
      id,
      renumbered(found, sheet.agents, agents),
    ]),
  );
  for (const { id, unit, quote, asks = false } of prices) {
    const before = next[id]?.unit === unit ? next[id].quotes : [];
    const entry = entryOf(quote, asks);
    next[id] = {
      unit,
      ...(index !== undefined && { agent: index }),
      quotes: [...before.filter(([day]) => day !== entry[0]), entry].sort((a, b) => a[0] - b[0]),
    };
  }
  const whole = { ...sheet, editedAt: now, agents, prices: next };
  for (const kept of KEPT) {
    const thinned = {
      ...whole,
      prices: Object.fromEntries(
        Object.entries(next).map(([id, found]) => [
          id,
          { ...found, quotes: thin(found.quotes, kept) },
        ]),
      ),
    };
    if (sealedBytes(thinned) <= MAX_LIVE_RECORD_BYTES) return thinned;
  }
  return undefined;
}

const thin = (
  quotes: readonly Entry[],
  { recent, months }: { readonly recent: number; readonly months: number },
): readonly Entry[] =>
  quotes
    .filter(([day], index) => {
      const next = quotes[index + 1];
      return (
        index >= quotes.length - recent ||
        !next ||
        Math.floor(next[0] / 100) !== Math.floor(day / 100)
      );
    })
    .slice(-(recent + months));

const isSameAgent = (a: SheetAgent, b: SheetAgent): boolean => a.name === b.name && a.by === b.by;

/** 書いたものがもう 1 つも残らないエージェントは外す。数の上限に達していれば、名前を残さない */
function withAgent(sheet: PriceSheet, prices: readonly SheetPrice[], agent: SheetAgent) {
  const written = new Set(prices.map(({ id }) => id));
  const used = new Set(
    Object.entries(sheet.prices).flatMap(([id, found]) =>
      written.has(id) || found.agent === undefined ? [] : [found.agent],
    ),
  );
  const left = sheet.agents.filter((found, index) => used.has(index) || isSameAgent(found, agent));
  const known = left.findIndex((found) => isSameAgent(found, agent));
  if (known >= 0) return { agents: left, index: known };
  return left.length < MAX_AGENTS
    ? { agents: [...left, agent], index: left.length }
    : { agents: left, index: undefined };
}

function renumbered(
  found: SheetPrices,
  before: readonly SheetAgent[],
  after: readonly SheetAgent[],
): SheetPrices {
  const name = found.agent === undefined ? undefined : before[found.agent];
  const agent = name ? after.findIndex((each) => isSameAgent(each, name)) : -1;
  return { ...without(found, ['agent']), ...(agent >= 0 && { agent }) };
}

/** 時計の進んだ端末で入れたものを、サーバーの時刻より先に認める幅 (ミリ秒) */
const CLOCK_MARGIN = 60 * 60_000;

/**
 * 値段の記録に書くものの、確かめた時刻。いま見えているものと、消した印より後にする
 * @param shown `withSheets` が返したもの
 * @returns どちらかが先の時刻で、書いても見えないか、いつまでも古く見えるなら undefined
 */
export function sheetCheckedAt(
  shown: Pick<AnyProduct, 'quotes' | 'quotesGone'>,
  on: CalendarDate,
  now: number,
): number | undefined {
  const floor = Math.max(
    shown.quotes?.find((quote) => quote.on === on)?.checkedAt ?? 0,
    shown.quotesGone?.find((gone) => gone.on === on)?.at ?? 0,
  );
  return floor > now + CLOCK_MARGIN ? undefined : Math.max(now, floor + 1);
}

/** 日付ごとに、後で消したほうを残す。数の上限を超えたら、先に消したものから外す。いま消したものは残る */
export function goneWithin(gone: readonly GoneQuote[]): readonly GoneQuote[] {
  const latest = new Map<CalendarDate, GoneQuote>();
  for (const each of gone) {
    if (each.at >= (latest.get(each.on)?.at ?? -1)) latest.set(each.on, each);
  }
  const byDate = (a: GoneQuote, b: GoneQuote) => (a.on < b.on ? -1 : 1);
  return [...latest.values()]
    .sort((a, b) => a.at - b.at || byDate(a, b))
    .slice(-MAX_QUOTES)
    .sort(byDate);
}

const withGone = (product: Product, shown: AnyProduct, on: CalendarDate, now: number): Product => {
  const checkedAt = shown.quotes?.find((quote) => quote.on === on)?.checkedAt ?? 0;
  const quotesGone = goneWithin([
    ...(product.quotesGone ?? []),
    { on, at: Math.max(now, checkedAt) },
  ]);
  return { ...product, quotesGone };
};

/**
 * 人が、見えている値段を入れるか直す。値段の記録にあるものは、そのまま残るので、それより後に確かめたことにする
 * @param shown `withSheets` が返したもの
 * @param before 日付を直すときの、前の日付
 */
export function setShownQuote(
  product: Product,
  shown: AnyProduct,
  quote: Quote,
  now: number,
  before?: CalendarDate,
): ReturnType<typeof setQuote> {
  const { quotes = [] } = shown;
  if (before !== undefined && !quotes.some(({ on }) => on === before)) return 'changed';
  const same = quotes.find(({ on }) => on === quote.on);
  const gone = product.quotesGone?.find(({ on }) => on === quote.on);
  const floor = Math.max(same?.checkedAt ?? -1, gone?.at ?? -1);
  const later = { ...quote, checkedAt: Math.max(quote.checkedAt, floor + 1) };
  const isOwn = product.quotes?.some(({ on }) => on === before);
  const written = setQuote(product, later, now, isOwn ? before : undefined);
  if (typeof written === 'string' || before === undefined || before === quote.on) return written;
  return sized(product, withGone(written, shown, before, now));
}

/**
 * 人が、見えている値段を消す。消した印は、いつも残す。値段の記録に同じものがあって見えていないだけのことも、
 * 移す前の保管庫の記録にあって、この人には開けないこともあるため
 */
export const removeShownQuote = (
  product: Product,
  shown: AnyProduct,
  on: CalendarDate,
  now: number,
): Product | 'too-large' => sized(product, withGone(removeQuote(product, on, now), shown, on, now));

/**
 * 見えている値段を、銘柄の記録に写す。確かめていない印も写す。人が確かめたときと、ID が変わるときに使う。
 * 大きさの上限に収まらないか、記録として読めない形になるなら、写さない
 */
export function withShownQuotes(product: Product, shown: AnyProduct): Product {
  const { quotes, agent } = shown;
  if (shown === product || !quotes) return product;
  const copied = sized(product, { ...product, quotes, ...(agent && { agent }) });
  if (copied === 'too-large') return product;
  return parseProduct(JSON.stringify(copied)).status === 'editable' ? copied : product;
}

/**
 * 人が、確かめてもらう項目を確かめる前の形。値段の記録にある、確かめてもらう値段だけは、確かめたことを残せるように、
 * 銘柄の記録に写す。それがなければ、そのまま返す
 */
export function withAskedQuotes(product: Product, shown: AnyProduct): Product | 'too-large' {
  const own = new Map(product.quotes?.map(({ on, price }) => [on, price]));
  const asked = itemsToCheck(shown);
  const isKept = (shown.quotes ?? []).every(
    (quote) => !asked.includes(askKey(quoteKey(quote))) || own.get(quote.on) === quote.price,
  );
  if (isKept) return product;
  const copied = withShownQuotes(product, shown);
  return copied === product ? 'too-large' : copied;
}
