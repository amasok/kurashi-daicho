import { settled } from './documents.ts';
import { careWithin, withRemovedCare } from './care-limit.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { foldedIds, mergeFolded, withinFills } from './fuel-fold.ts';
import { fittedRecord } from './record-input.ts';
import { isKnownCareUnit } from './care-interval.ts';
import { isKnownAction } from './deadlines.ts';
import { isKnownHow } from './disposal.ts';
import {
  askedKeyOf,
  balanceKey,
  COIN_UNIT_FIELDS,
  itemKey,
  itemValue,
  type ListItem,
  LISTS,
  lotOfPlanKey,
  quoteKey,
  SINGLE_FIELDS,
  type SingleField,
} from './items.ts';
import { withMergedBefore } from './agent-before.ts';
import { goneRounds, markChecked, uncheckedItems } from './agent-mark.ts';
import { withoutFetched } from './manual.ts';
import { pictureOf } from './picture.ts';
import { dividendRecordsWithin, stocksWithin, withinLimit } from './purchase-limit.ts';
import { goneWithin } from './price-sheet.ts';
import { datedWithin, newerQuote, quotesWithin } from './quote-limit.ts';
import { isBenefitKind } from './benefit.ts';
import {
  asCrypto,
  canChangeCurrency,
  canChangeType,
  isUndone,
  withForeignType,
} from './asset-record.ts';
import { hasUnits, withCoinPer } from './coin.ts';
import { currencyOf, FOREIGN_TYPES, isDollar, withFormat } from './currency.ts';
import { isCrypto, isKnownAssetType, isKnownWrapper, isStock, isUnsorted, perOf } from './asset.ts';
import { isKnownFuel } from './vehicle.ts';
import { isTradeKind } from './holding.ts';
import { withRemoved } from './removed.ts';
import {
  foldedByEither,
  foldedTradeIds,
  mergeTradeSums,
  withinTrades,
  withoutStaleFolds,
} from './trade-fold.ts';
import { boughtRounds, mergeRounds, withFittedAgain } from './round-record.ts';
import { shortHash } from './short-hash.ts';
import { SPLIT_ORIGIN, splitSourceOf } from './split-source.ts';
import { withAlignedSplits, withCarriedAgain } from './stock-split-merge.ts';
import { withSplitDividends } from './stock-split-record.ts';
import { withoutAmounts } from './without-amounts.ts';
import { withoutFetchedPicture, withoutPictureBeside } from './site-picture.ts';
import {
  type AgentMark,
  type Asset,
  type Balance,
  type Cancellation,
  type CareRecord,
  type CareTask,
  type Deadline,
  type Disposal,
  type Benefit,
  type Dividend,
  type DividendRecord,
  type Fill,
  type HistoryEntry,
  isWhole,
  KNOWN_FIELDS,
  type Lot,
  MAX_WHOLE,
  type Payment,
  type Picture,
  type Product,
  type ProductDocument,
  type ProductLink,
  type ContractTarget,
  type Purchase,
  type Quote,
  type Schedule,
  type Standard,
  type Stock,
  type StockSplit,
  type Vehicle,
  type VehicleNumbers,
  type Trade,
  type TradeSum,
  type Warranty,
} from './product.ts';

/** 同じ製品の 3 つの記録 */
export interface ProductVersions {
  /** 自分が直し始めたときの記録。元が分からなければ null で、違う所をすべて人に選んでもらう */
  readonly base: Product | null;
  readonly mine: Product;
  /** 相手の記録。サーバーのいまの版か、いま端末にあるもの */
  readonly theirs: Product;
}

export type Side = 'mine' | 'theirs';

/** 人に選んでもらう、1 つの項目 */
export type Conflict = {
  /** 選んだ結果を mergeProducts に渡すときの名前 */
  readonly key: string;
} & (
  | {
      readonly item: Exclude<
        SingleField,
        | 'price'
        | 'picture'
        | 'cancellation'
        | 'disposal'
        | 'standard'
        | 'vehicle'
        | 'vehicleNumbers'
        | 'asset'
        | 'schedule'
      >;
      readonly mine: string | undefined;
      readonly theirs: string | undefined;
    }
  | {
      readonly item: 'price';
      readonly mine: number | undefined;
      readonly theirs: number | undefined;
    }
  | {
      readonly item: 'picture';
      readonly mine: Picture | undefined;
      readonly theirs: Picture | undefined;
    }
  | {
      readonly item: 'cancellation';
      readonly mine: Cancellation | undefined;
      readonly theirs: Cancellation | undefined;
    }
  | {
      readonly item: 'disposal';
      readonly mine: Disposal | undefined;
      readonly theirs: Disposal | undefined;
    }
  | {
      readonly item: 'standard';
      readonly mine: Standard | undefined;
      readonly theirs: Standard | undefined;
    }
  | {
      readonly item: 'vehicle';
      readonly mine: Vehicle | undefined;
      readonly theirs: Vehicle | undefined;
    }
  | {
      readonly item: 'vehicleNumbers';
      readonly mine: VehicleNumbers | undefined;
      readonly theirs: VehicleNumbers | undefined;
    }
  | {
      readonly item: 'asset';
      readonly mine: Asset | undefined;
      readonly theirs: Asset | undefined;
    }
  | {
      readonly item: 'schedule';
      readonly mine: Schedule | undefined;
      readonly theirs: Schedule | undefined;
    }
  /** 元が分からないときは、片方にしかないものも選んでもらう。ない側は undefined */
  | {
      readonly item: 'warranty';
      readonly mine: Warranty | undefined;
      readonly theirs: Warranty | undefined;
    }
  | {
      readonly item: 'document';
      readonly mine: ProductDocument | undefined;
      readonly theirs: ProductDocument | undefined;
    }
  | {
      readonly item: 'link';
      readonly mine: ProductLink | undefined;
      readonly theirs: ProductLink | undefined;
    }
  | {
      readonly item: 'deadline';
      readonly mine: Deadline | undefined;
      readonly theirs: Deadline | undefined;
    }
  | {
      readonly item: 'payment';
      readonly mine: Payment | undefined;
      readonly theirs: Payment | undefined;
    }
  | {
      readonly item: 'history';
      readonly mine: HistoryEntry | undefined;
      readonly theirs: HistoryEntry | undefined;
    }
  | {
      readonly item: 'purchase';
      readonly mine: Purchase | undefined;
      readonly theirs: Purchase | undefined;
    }
  | {
      readonly item: 'stock';
      readonly mine: Stock | undefined;
      readonly theirs: Stock | undefined;
    }
  | {
      readonly item: 'care';
      readonly mine: CareTask | undefined;
      readonly theirs: CareTask | undefined;
    }
  | {
      readonly item: 'careLog';
      readonly mine: CareRecord | undefined;
      readonly theirs: CareRecord | undefined;
    }
  | {
      readonly item: 'fuel';
      readonly mine: Fill | undefined;
      readonly theirs: Fill | undefined;
    }
  | {
      readonly item: 'lot';
      readonly mine: Lot | undefined;
      readonly theirs: Lot | undefined;
    }
  | {
      readonly item: 'dividend';
      readonly mine: Dividend | undefined;
      readonly theirs: Dividend | undefined;
    }
  | {
      readonly item: 'dividendLog';
      readonly mine: DividendRecord | undefined;
      readonly theirs: DividendRecord | undefined;
    }
  | {
      readonly item: 'benefit';
      readonly mine: Benefit | undefined;
      readonly theirs: Benefit | undefined;
    }
  | {
      readonly item: 'trade';
      readonly mine: Trade | undefined;
      readonly theirs: Trade | undefined;
    }
  | {
      readonly item: 'stockSplit';
      readonly mine: StockSplit | undefined;
      readonly theirs: StockSplit | undefined;
    }
  | {
      readonly item: 'target';
      readonly mine: ContractTarget | undefined;
      readonly theirs: ContractTarget | undefined;
    }
  /** 片方が製品を消し、もう片方が直した。消した側を選ぶと捨て、直した側を選ぶと戻す */
  | { readonly item: 'deletion'; readonly deletedBy: Side }
);

export type MergeResult =
  | { readonly status: 'merged'; readonly product: Product }
  | { readonly status: 'conflicted'; readonly conflicts: readonly Conflict[] }
  /** 知らない項目が重なった。送らずに残し、更新を促す */
  | { readonly status: 'update-required' };

type Fields = Readonly<Record<string, unknown>>;
type Versions<T> = Readonly<Record<Side, T>> & { readonly base: T | typeof UNKNOWN };
type Choices = Readonly<Partial<Record<string, Side>>>;

/** 元が分からない。どの値とも違うものとして比べる */
const UNKNOWN = Symbol('unknown');

/**
 * 3 つの記録を、項目ごとに比べてまとめる。保証・書類・リンク・期限・支払い・更新の記録・買った記録・家にある量・メンテ・給油・持ち分・配当・株主優待・売買・株式分割・対象は、ID ごとに 1 つの項目とみなす。
 * choices には、同じ 3 つの記録から出た conflicts に対して人が選んだものだけを渡す。
 */
export function mergeProducts(given: ProductVersions, choices: Choices = {}): MergeResult {
  const all: ProductVersions = {
    base: given.base && withoutStaleFolds(given.base),
    mine: withoutStaleFolds(given.mine),
    theirs: withoutStaleFolds(given.theirs),
  };
  const aligned = withAlignedSplits(all);
  const { sorted: typed, sortedBy } = withSortedCrypto(aligned) ?? withSortedType(aligned);
  const sorted = withOneCoinUnit(withOneCoinPer(typed), choices);
  const joining = withoutStalePicture(
    withOneCurrency({ ...sorted, mine: withoutStaleFetch(sorted) }, choices),
  );
  const { named, joinedBy } = withJoinedNames(joining);
  const { base, mine, theirs } = named;
  const versions: Versions<Product> = { base: base ?? UNKNOWN, mine, theirs };
  const conflicts: Conflict[] = [];
  /** 知らない項目が重なった所 */
  const overlaps: string[] = [];

  // 名前をそろえた後の記録で比べると、名前だけを付けた側が、何も直していないように見える
  const deletion = mergeDeletion({ ...joining, base: joining.base ?? UNKNOWN });
  const deletionChoice = deletion.deletedBy && choiceOf(choices, 'deletion');
  const discarded = deletion.deletedBy !== undefined && deletionChoice === deletion.deletedBy;
  if (deletion.deletedBy && !deletionChoice) {
    conflicts.push({ key: 'deletion', item: 'deletion', deletedBy: deletion.deletedBy });
  }

  const deletedAt = discarded ? versions[deletion.deletedBy].deletedAt : deletion.deletedAt;

  /**
   * 人が選んだ側。まだなら重なりに加える。
   * 製品を捨てるときは聞かずに、重なった項目だけを消した側にそろえる。重ならない変更は、「消したもの」から戻したときのために残す
   */
  const choose = (conflict: Conflict): Side => {
    const side = discarded ? deletion.deletedBy : choiceOf(choices, conflict.key);
    if (!side) conflicts.push(conflict);
    return side ?? 'theirs';
  };

  const singleEntries = SINGLE_FIELDS.map((item) => {
    const values = mapVersions(versions, (product) => product[item]);
    const { mine, theirs } = values;
    const changed =
      item === 'asset'
        ? hasOtherUnit(versions) || isCoinSplit(versions)
          ? undefined
          : changedAsset(values as Versions<Asset | undefined>)
        : changedSide(values);
    if (!changed && hasUnseenDifference(item, mine, theirs)) overlaps.push(item);
    // 項目の名前と値の型は、同じ製品から取り出したので、いつも合っている
    const side = changed ?? choose({ key: item, item, mine, theirs } as Conflict);
    const value = values[side];
    return [
      item,
      item === 'asset'
        ? withLatestChecks(value as Asset | undefined, {
            mine: versions.mine.asset,
            theirs: versions.theirs.asset,
          })
        : value,
    ] as const;
  });
  // 名前と値は、同じ製品から組で取り出したので、いつも合っている
  const singles = Object.fromEntries(singleEntries) as Pick<EveryField<Product>, SingleField>;

  const unknown = mapVersions(versions, (product) => unknownFields(product, KNOWN_FIELDS.product));
  const unknownFieldNames = new Set([...Object.keys(unknown.theirs), ...Object.keys(unknown.mine)]);
  const unknowns = [...unknownFieldNames].map((name) => {
    const values = mapVersions(unknown, (fields) => own(fields, name));
    const side = changedSide(values);
    if (!side) overlaps.push(name);
    return [name, values[side ?? 'theirs']] as const;
  });

  /** 消すと、印を残さずに並びからなくなるもの */
  const mergeList = <Item extends ListItem>(
    item: Item,
    excepted: ReadonlySet<string> = new Set(),
  ): ListOf<Item> => {
    const lists = mapVersions(versions, (product): readonly { readonly id: string }[] =>
      (product[LISTS[item]] ?? []).filter(({ id }) => !excepted.has(id)),
    );
    const merged = mergeItems(lists, (values, id) => {
      const isAsked =
        (item === 'lot' && isUndoneBesideTrades(versions, id)) ||
        (item === 'trade' &&
          isAdjustedBesideSplit(versions, values as Versions<Trade | undefined>));
      const side = isAsked
        ? undefined
        : ((item === 'dividend'
            ? changedDividend(values as Versions<Dividend | undefined>)
            : undefined) ??
          changedSide(values) ??
          (item === 'lot' && isUndoneByOne(versions, id)
            ? undefined
            : keptSide(values, (found) => (found === undefined ? Infinity : undefined))));
      if (side) return side;
      const { mine, theirs } = values;
      if (hasUnseenDifference(item, mine, theirs)) overlaps.push(id);
      // 項目の名前と値の型は、同じ並びから取り出したので、いつも合っている
      return choose({ key: itemKey(item, id), item, mine, theirs } as Conflict);
    });
    // `item` の並びから取り出して選んだだけなので、中身の型はいつも合っている
    return merged as unknown as ListOf<Item>;
  };
  const warranties = mergeList('warranty');
  const purchases = mergeList('purchase');
  const keptPurchases = withinLimit(purchases, mine, theirs);
  const stocks = mergeList('stock');
  const keptStocks = stocksWithin(stocks, mine, theirs);
  const { care, careLog } = withRemovedCare(mergeList('care'), mergeList('careLog'), all);
  const keptCareLog = careWithin(careLog, mine, theirs);
  // どちらかがまとめた給油は、もう合計に入っている
  const folded = foldedIds(mine, theirs);
  const edited = new Set((theirs.fuel ?? []).flatMap(({ id, edited }) => (edited ? [id] : [])));
  const fuel = mergeList('fuel', folded).map((fill) =>
    // 直したことは、直していないほうを選んでも残す。その値を、ほかの端末がもう受け取っているため
    edited.has(fill.id) && !fill.edited ? { ...fill, edited: true } : fill,
  );
  if (hasUnseenYears(versions)) overlaps.push('fuelYears');
  const dividendLog = mergeList('dividendLog');
  const keptDividendLog = dividendRecordsWithin(dividendLog, mine, theirs);
  if (hasUnseenSums(versions)) overlaps.push('tradeSums');
  const foldedTrades = countedTrades({ base, mine, theirs });
  const { lots, trades } = mergeLots(
    mergeList('lot'),
    mergeList('trade', foldedTrades),
    { base, mine, theirs },
    // 人が、なくすほうを選んだ持ち分は、売買があっても戻さない
    (id) => discarded || choiceOf(choices, itemKey('lot', id)) !== undefined,
  );
  const quotes = mergeQuotes(versions);
  const keptQuotes = quotesWithin(quotes, mine, theirs);
  const balances = mergeBalances(versions);
  const keptBalances = datedWithin(
    balances,
    ...[mine, theirs].map((side) => side.balances?.length ?? 0),
  );
  // 書いた順に人に聞くので、順番を変えない
  const optionalLists: { readonly [Item in OptionalListItem]: ListOf<Item> } = {
    link: mergeList('link'),
    deadline: mergeList('deadline'),
    payment: mergeList('payment'),
    history: mergeList('history'),
    purchase: keptPurchases,
    stock: keptStocks,
    care,
    careLog: keptCareLog,
    fuel,
    lot: lots,
    trade: trades,
    stockSplit: mergeList('stockSplit'),
    dividend: mergeList('dividend'),
    dividendLog: keptDividendLog,
    benefit: mergeList('benefit'),
    target: mergeList('target'),
  };
  /** 1 つもなければ、相手の持ち方に合わせる。形だけの違いを送らないため */
  const listed = <Item extends OptionalListItem>(item: Item): ListOf<Item> | undefined => {
    const list = optionalLists[item];
    return list.length > 0 || theirs[LISTS[item]]?.length === 0 ? list : undefined;
  };

  const documents = mergeItems(
    alignDeletions(mapVersions(versions, (product) => product.documents)),
    (values, id) => {
      const side =
        changedSide(values) ??
        keptSide(values, (document) => (document === undefined ? Infinity : document.deletedAt));
      if (side) return side;
      const { mine, theirs } = values;
      if (mine && theirs && hasHiddenDifference(mine, theirs)) overlaps.push(id);
      return choose({ key: `document:${id}`, item: 'document', mine, theirs });
    },
  );

  if (overlaps.length > 0) return { status: 'update-required' };
  if (conflicts.length > 0) return { status: 'conflicted', conflicts };
  const manual = mapVersions(versions, (product) => product.manual);
  const sitePicture = mapVersions(versions, (product) => product.sitePicture);
  const fills = mergeFolded({ base, mine, theirs });
  const sums = mergeTradeSums(
    { base, mine, theirs },
    (id) => lots.some((lot) => lot.id === id),
    isDollar(singles.asset),
  );
  // `Product` に足した項目をここに書き忘れると、両方の値が消えるので、型の誤りにする
  const joined = {
    format: mine.format,
    kind: mergeKind(versions),
    ...singles,
    warranties,
    documents,
    links: listed('link'),
    deadlines: listed('deadline'),
    payments: listed('payment'),
    history: listed('history'),
    purchases: listed('purchase'),
    stocks: listed('stock'),
    care: listed('care'),
    careLog: listed('careLog'),
    fuel: listed('fuel'),
    lots: listed('lot'),
    trades: listed('trade'),
    stockSplits: listed('stockSplit'),
    dividends: listed('dividend'),
    dividendLog: listed('dividendLog'),
    benefits: listed('benefit'),
    targets: listed('target'),
    quotes: keptQuotes.length > 0 || theirs.quotes?.length === 0 ? keptQuotes : undefined,
    quotesGone: mergeGone(mine, theirs),
    balances: keptBalances.length > 0 || theirs.balances?.length === 0 ? keptBalances : undefined,
    fuelYears: fills.fuelYears,
    fuelFolded: fills.fuelFolded,
    tradeSums: sums.tradeSums,
    tradeFolded: sums.tradeFolded,
    tradeFoldedIds: sums.tradeFoldedIds,
    rounds: mergeRounds(base, mine, theirs, lots),
    // 人に聞くほどのことではないので、両方が変えていれば、相手に合わせる
    manual: manual[changedSide(manual) ?? 'theirs'],
    sitePicture: sitePicture[changedSide(sitePicture) ?? 'theirs'],
    editedAt: Math.max(mine.editedAt, theirs.editedAt),
    deletedAt,
    // ほかの項目をまとめ終わってから、下で付ける
    agent: undefined,
  } satisfies EveryField<Product>;
  const product = withFormat(withEntered(joined, unknowns));
  // 上限で外したものに、「消した」という印を残さない
  const dropped = [
    ...purchases
      .filter((purchase) => !keptPurchases.includes(purchase))
      .map(({ id }) => itemKey('purchase', id)),
    ...stocks.filter((stock) => !keptStocks.includes(stock)).map(({ id }) => itemKey('stock', id)),
    ...careLog
      .filter((record) => !keptCareLog.includes(record))
      .map(({ id }) => itemKey('careLog', id)),
    ...[...folded].map((id) => itemKey('fuel', id)),
    ...[...foldedTrades].map((id) => itemKey('trade', id)),
    ...dividendLog
      .filter((record) => !keptDividendLog.includes(record))
      .map(({ id }) => itemKey('dividendLog', id)),
    ...[...(mine.quotes ?? []), ...(theirs.quotes ?? [])]
      .filter(({ on }) => !keptQuotes.some((quote) => quote.on === on))
      .map(quoteKey),
    ...balances.filter((balance) => !keptBalances.includes(balance)).map(balanceKey),
    // もう片方が買い増しを記録していれば、足さずに済ませたことにはならない
    ...[mine, theirs].flatMap((side) => [
      ...goneRounds(side, product),
      ...boughtRounds(side, product),
    ]),
  ];
  const agent = mergeAgent(
    versions,
    product,
    (key) => {
      const item = askedKeyOf(key) ?? key;
      const lotId = lotOfPlanKey(item);
      // 持ち分を選べば、その設定も見て選んだことになる
      const chosen = lotId === undefined ? item : itemKey('lot', lotId);
      return choiceOf(choices, chosen) !== undefined || dropped.includes(item);
    },
    sortedBy,
    joinedBy,
  );
  // 片方が写真を消し、もう片方がその絵を選んでいた。説明書も、片方が付けていることがある
  const merged = withCarriedAgain(
    withoutStaleFolds(
      withSplitDividends(settled(withFittedAgain({ ...product, ...(agent && { agent }) }))),
    ),
    all.theirs,
    all.mine,
  );
  return {
    status: 'merged',
    product: withReadableSums(
      fittedRecord(withinTrades(withinFills(merged, mine, theirs), mine, theirs)),
    ),
  };
}

/** `T` の項目を、省けるものも含めて、すべて書いたもの。省けるものだけは undefined にできる */
type EveryField<T> = {
  readonly [Name in keyof Required<T>]: Partial<Pick<T, Name>> extends Pick<T, Name>
    ? T[Name] | undefined
    : T[Name];
};

/** 並びの項目の、中身 */
type ListOf<Item extends ListItem> = NonNullable<Product[(typeof LISTS)[Item]]>;
/** 1 つもなければ省く並び。保証だけは、空でも置く */
type OptionalListItem = Exclude<ListItem, 'warranty'>;

/** 値のある項目だけの記録にする。知らない項目 `unknowns` は、名前が何であっても、ただの項目として写す */
const withEntered = (
  fields: EveryField<Product>,
  unknowns: readonly (readonly [string, unknown])[],
): Product =>
  Object.fromEntries(
    [...Object.entries(fields), ...unknowns].filter(([, value]) => value !== undefined),
  ) as unknown as Product;

/** 保証・書類・リンクの中で、ほかの所と別に比べる項目 */
const JOINED_FIELDS = {
  warranties: ['name', 'maker', 'model', 'covers', 'contact'],
  documents: ['warrantyId'],
  links: ['warrantyId'],
} as const;

/**
 * 同じ保証の、片方が名前を付け、もう片方が期限か知らせる日を直したら、両方を残す。書類とリンクの、結び付ける保証も
 * 同じ。片方だけが変えた名前を、3 つの記録に先に入れておき、残りの違いだけを比べる。両方が別の名前にしたものと、
 * 片方が消したものは、そのままにして人に聞く
 * @returns `joinedBy` は、保証とリンクの項目の名前ごとの、名前か結び付きを変えた側
 */
function withJoinedNames(all: ProductVersions): {
  readonly named: ProductVersions;
  readonly joinedBy: ReadonlyMap<string, ReadonlySet<Side>>;
} {
  type Item = Fields & { readonly id: string };
  const joinedBy = new Map<string, Set<Side>>();
  const { base } = all;
  if (!base) return { named: all, joinedBy };
  const versions = { base, mine: all.mine, theirs: all.theirs };
  const result: Record<keyof typeof versions, Product> = { ...versions };
  for (const list of ['warranties', 'documents', 'links'] as const) {
    const listOf = (product: Product) => (product[list] ?? []) as readonly unknown[] as Item[];
    const [before, theirs] = [base, all.theirs].map(
      (product) => new Map(listOf(product).map((item) => [item.id, item])),
    );
    const settled = new Map<string, Fields>();
    for (const mine of listOf(all.mine)) {
      const [old, other] = [before?.get(mine.id), theirs?.get(mine.id)];
      if (!old || !other || [mine, other].some((item) => isEqual(item, old))) continue;
      if (isEqual(mine, other) || !isEqual(mine.deletedAt, other.deletedAt)) continue;
      const fields = JOINED_FIELDS[list].flatMap((name) => {
        const values = { base: own(old, name), mine: own(mine, name), theirs: own(other, name) };
        const side = changedSide(values);
        if (!side) return [];
        if (list !== 'documents' && !isEqual(values.base, values[side])) {
          const key = itemKey(list === 'warranties' ? 'warranty' : 'link', mine.id);
          joinedBy.set(key, (joinedBy.get(key) ?? new Set<Side>()).add(side));
        }
        return [[name, values[side]] as const];
      });
      settled.set(mine.id, Object.fromEntries(fields));
    }
    if (settled.size === 0) continue;
    for (const side of ['base', 'mine', 'theirs'] as const) {
      const items = listOf(versions[side]).map((item) => {
        const fields = settled.get(item.id);
        return fields ? withoutUndefined({ ...item, ...fields }) : item;
      });
      result[side] = { ...result[side], [list]: items };
    }
  }
  return { named: result, joinedBy };
}

const withoutUndefined = (fields: Fields): Fields =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

/**
 * 片方だけが、分ける前の「海外株・ETF」を海外株か ETF に選び直していれば、はじめからそうだったとみなして比べる。
 * 分け直しただけで、もう片方の銘柄のことの直しと重ならないようにするため。1 つ前の画面が「海外株・ETF」に
 * したものも、選び直したほうに合わせる。ETF に当てはまらない優待があれば、そのままにして人に聞く
 * @returns `sortedBy` は、選び直した側
 */
function withSortedType(all: ProductVersions): {
  readonly sorted: ProductVersions;
  readonly sortedBy?: Side;
} {
  const sortedBy = isUnsorted(all.mine.asset) ? 'theirs' : 'mine';
  const other = sortedBy === 'mine' ? all.theirs : all.mine;
  const { asset } = all[sortedBy];
  const type = FOREIGN_TYPES.find((each) => each === asset?.type);
  if (!type || isUnsorted(asset)) return { sorted: all };
  const sort = (product: Product): Product =>
    product.asset && isUnsorted(product.asset)
      ? { ...product, asset: withForeignType(product.asset, type) }
      : product;
  const { base, mine, theirs } = all;
  if (!isUnsorted(other.asset)) {
    // 両方が同じほうを選んでいれば、元もそろえる。ほかの直しだけを比べる
    const isSame = other.asset?.type === type;
    return { sorted: isSame ? { base: base && sort(base), mine, theirs } : all };
  }
  if (!canChangeType(other, type)) return { sorted: all };
  return {
    sorted: { base: base && sort(base), mine: sort(mine), theirs: sort(theirs) },
    sortedBy,
  };
}

/**
 * 片方か両方が、「ほか」を暗号資産にしていれば、はじめからそうだったとみなして比べる。もう片方が足した
 * 売買や値段と、重なりにしないため。暗号資産で使わない配当を足していれば、そのままにして人に聞く
 * @returns どちらも替えていなければ undefined
 */
function withSortedCrypto(all: ProductVersions): ReturnType<typeof withSortedType> | undefined {
  const { base, mine, theirs } = all;
  if (base?.asset?.type !== 'other') return undefined;
  const sortedBy = isCrypto(mine.asset) ? 'mine' : isCrypto(theirs.asset) ? 'theirs' : undefined;
  if (!sortedBy) return undefined;
  const other = sortedBy === 'mine' ? theirs : mine;
  const isLeft = other.asset?.type === 'other';
  if (!isCrypto(other.asset) && !(isLeft && canChangeType(other, 'crypto'))) return undefined;
  const sort = (product: Product): Product =>
    product.asset?.type === 'other'
      ? { ...product, asset: asCrypto(product.asset, product) }
      : product;
  return {
    sorted: { base: sort(base), mine: sort(mine), theirs: sort(theirs) },
    ...(isLeft && { sortedBy }),
  };
}

/**
 * 暗号資産の、数と値段の持ち方 (`per`) が 2 つで違えば、比べる前にそろえる。数も値段もないほうを、もう片方に
 * 合わせる。両方にあれば、額の変わらない換算をする。片方だけが数か持ち方を変えていれば、変えたほうの持ち方に
 * する。もう片方が暗号資産でなければ、暗号資産を 1 つ分に合わせる。
 * どちらにも直せなければ、そのままにする
 */
function withOneCoinPer(all: ProductVersions): ProductVersions {
  const { base, mine, theirs } = all;
  const plain = [mine, theirs].filter(({ asset }) => !isCrypto(asset));
  if (plain.length === 2) return all;
  if (plain.some((side) => coinUnit(side.asset) !== 1 || !hasUnits(side))) return all;
  if (base && hasSameUnits(theirs, base)) {
    return { base: inUnitsOf(mine, base), mine, theirs: inUnitsOf(mine, theirs) };
  }
  if (base && hasSameUnits(mine, base)) {
    return { base: inUnitsOf(theirs, base), mine: inUnitsOf(theirs, mine), theirs };
  }
  const pers = plain.length > 0 ? [1] : [mine, theirs].map(({ asset }) => perOf(asset));
  // どの端末でも、同じほうにそろえる
  const isIn = (per: number) =>
    [mine, theirs].every((side) => !hasUnits(side) || perOf(side.asset) === per);
  const ordered = [...pers].sort((a, b) => Number(isIn(b)) - Number(isIn(a)) || b - a);
  for (const per of ordered) {
    const [left, right] = [withCoinPer(mine, per), withCoinPer(theirs, per)];
    const from = base && isCrypto(base.asset) ? withCoinPer(base, per) : base;
    if (left && right && (from || !base)) return { base: from ?? null, mine: left, theirs: right };
  }
  return all;
}

/** 暗号資産の、持ち方も、持ち方で意味の変わる数も、同じか */
const hasSameUnits = (a: Product, b: Product): boolean =>
  isCrypto(a.asset) &&
  isCrypto(b.asset) &&
  perOf(a.asset) === perOf(b.asset) &&
  // 銘柄の記号や名前だけを直したものは、持ち方を変えていない
  COIN_UNIT_FIELDS.every((name) => name === 'asset' || isEqual(a[name] ?? [], b[name] ?? []));

/**
 * `product` を、相手 (`changed`) の持ち方にする。桁が足りなければ、数を外す。`product` の数は元のままで、残すのは
 * 相手の数だけなので、外しても、消えるものも、違う単位の数が混ざることもない
 */
const inUnitsOf = ({ asset }: Product, product: Product): Product =>
  withCoinPer(product, perOf(asset)) ?? {
    ...without(product, COIN_UNIT_FIELDS),
    ...(product.asset && { asset: { ...product.asset, per: perOf(asset) } }),
  };

/** 数と値段の持ち方。同じなら、暗号資産でない種類の数も、そのまま枚数と読める */
const coinUnit = (asset: Asset | undefined): number | string =>
  isCrypto(asset) || perOf(asset) === 1 ? perOf(asset) : (asset?.type ?? '');

/** 暗号資産の持ち方が違ったままなので、残すほうを人に聞くか。替えていないほうに数がなければ、聞かない */
function isCoinSplit({ mine, theirs, base }: Versions<Product>): boolean {
  if (!isOtherCoinUnit(mine.asset, theirs.asset)) return false;
  const assets = mapVersions({ mine, theirs, base }, ({ asset }) => asset);
  const side = changedAsset(assets);
  // 配当だけを足していても、種類は聞く。選んだ後に、選ばなかったほうの数を残さない
  return !side || hasOtherUnit({ mine, theirs, base }) || hasUnits(side === 'mine' ? theirs : mine);
}

/** 片方の持ち分・売買・値段を、もう片方の種類では読めないか */
export const isOtherCoinUnit = (mine: Asset | undefined, theirs: Asset | undefined): boolean =>
  (isCrypto(mine) || isCrypto(theirs)) && coinUnit(mine) !== coinUnit(theirs);

/**
 * 暗号資産の持ち方をそろえられなかったときは、人が選んだほうの持ち分・売買・値段だけを残す。違う単位の数が、
 * 1 つの銘柄に混ざらないようにするため。まだ選んでいなければ、そのまま返して、銘柄のことを選んでもらう
 */
function withOneCoinUnit(all: ProductVersions, choices: Choices): ProductVersions {
  const { base, mine, theirs } = all;
  const versions: Versions<Product> = { base: base ?? UNKNOWN, mine, theirs };
  if (!isCoinSplit(versions)) return all;
  const { deletedBy } = mergeDeletion(versions);
  const isDiscarded = deletedBy !== undefined && choiceOf(choices, 'deletion') === deletedBy;
  const side = isDiscarded ? deletedBy : choiceOf(choices, 'asset');
  if (!side) return all;
  const kept = all[side];
  const left = {
    ...without(side === 'mine' ? theirs : mine, COIN_UNIT_FIELDS),
    ...Object.fromEntries(
      COIN_UNIT_FIELDS.flatMap((name) => (kept[name] ? [[name, kept[name]]] : [])),
    ),
  };
  return { base, mine: side === 'mine' ? mine : left, theirs: side === 'mine' ? left : theirs };
}

/** 両方にある配当の予定と入った額の、使うほうの中身 */
function sharedDividends(
  kept: Product,
  other: Product,
): Pick<Product, 'dividends' | 'dividendLog'> {
  const shared = <T extends { readonly id: string }>(mine: readonly T[], theirs: readonly T[]) =>
    mine.filter(({ id }) => theirs.some((each) => each.id === id));
  const dividends = shared(kept.dividends ?? [], other.dividends ?? []);
  const dividendLog = shared(kept.dividendLog ?? [], other.dividendLog ?? []);
  return {
    ...(dividends.length > 0 && { dividends }),
    ...(dividendLog.length > 0 && { dividendLog }),
  };
}

/**
 * 2 つの記録の通貨が違うときは、使うほうを先に決め、もう片方の額を外してから比べる。円の数とドルの数が、1 つの
 * 銘柄に混ざらないようにするため。決められなければ、そのまま返して、銘柄のことを選んでもらう
 */
function withOneCurrency(all: ProductVersions, choices: Choices): ProductVersions {
  const { base, mine, theirs } = all;
  if (currencyOf(mine.asset) === currencyOf(theirs.asset)) return all;
  const versions: Versions<Product> = { base: base ?? UNKNOWN, mine, theirs };
  const changed = hasOtherUnit(versions)
    ? undefined
    : changedAsset(mapVersions(versions, ({ asset }) => asset));
  const { deletedBy } = mergeDeletion(versions);
  const isDiscarded = deletedBy !== undefined && choiceOf(choices, 'deletion') === deletedBy;
  const side = changed ?? (isDiscarded ? deletedBy : choiceOf(choices, 'asset'));
  if (!side) return all;
  const { asset } = all[side];
  const other = side === 'mine' ? theirs : mine;
  const isBase = base && currencyOf(base.asset) === currencyOf(asset);
  const plain = withoutAmounts(other, isBase ? base : undefined);
  const { trades = [], tradeFoldedIds } = plain;
  // 元のものに戻した売買の「まとめ済み ID」を残すと、合計にも入らずに消える
  const back = new Set(tradeFoldedIds && trades.map(({ id }) => id));
  const foldedIds = tradeFoldedIds?.filter((id) => !back.has(id)) ?? [];
  const left = {
    ...without(plain, ['tradeFoldedIds']),
    ...(foldedIds.length > 0 && { tradeFoldedIds: foldedIds }),
    // 人が選んだなら、もう聞かない
    ...(!changed && asset && { asset }),
    // 元の記録がないと、外した額を、片方だけが足したものとして、選んだ後に聞いてしまう
    ...(!base && sharedDividends(all[side], other)),
  };
  return {
    base: base && (isBase ? base : withoutAmounts(base)),
    mine: side === 'mine' ? mine : left,
    theirs: side === 'mine' ? left : theirs,
  };
}

/**
 * 自分が取ってきた説明書は、相手がもう待っていなければ捨てる。ほかの端末が先に取ってきたか、人が説明書を
 * 足したか、製品を消したか、エージェントが別の URL に替えた
 */
function withoutStaleFetch({ base, mine, theirs }: ProductVersions): Product {
  if (!base) return mine;
  const isWaiting =
    theirs.manual?.documentId === base.manual?.documentId && theirs.deletedAt === undefined;
  return isWaiting ? mine : withoutFetched(mine, base);
}

/**
 * 公式サイトから取ってきた写真は、もう片方が待っていなければ捨てる。ほかの端末が先に取ってきたか、人が写真を
 * 付けたか消したか、製品を消したか、公式サイトが変わった。人が付けた写真とぶつかっても、どちらを残すかを
 * 聞かないように、相手が取ってきた分も同じに扱う
 */
function withoutStalePicture({ base, ...sides }: ProductVersions): ProductVersions {
  if (!base) return { base, ...sides };
  const documentId = base.sitePicture?.documentId;
  if (documentId === undefined) {
    // つながらない間に写真を付け、その後に渡された公式サイトから、ほかの端末が取ってきた
    return {
      base,
      mine: withoutPictureBeside(sides.mine, sides.theirs, base),
      theirs: withoutPictureBeside(sides.theirs, sides.mine, base),
    };
  }
  const isWaiting = (product: Product) =>
    product.sitePicture?.documentId === documentId &&
    product.deletedAt === undefined &&
    !pictureOf(product);
  const mine = isWaiting(sides.theirs) ? sides.mine : withoutFetchedPicture(sides.mine, base);
  const theirs = isWaiting(mine) ? sides.theirs : withoutFetchedPicture(sides.theirs, base);
  return { base, mine, theirs };
}

/** 端末が説明書か写真を取ってきたか、取ってこられなかっただけなら、人が消した製品を戻すかを聞かない */
function withoutFetchedChange(product: Product, base: Product): Product {
  const plain = { ...withoutFetchedPicture(withoutFetched(product, base), base) };
  delete plain.manual;
  delete plain.sitePicture;
  return plain;
}

/**
 * まだ確かめていない項目を、1 つずつまとめる。片方が確かめて外したものは、もう片方がその後に別の値を
 * 入れて、それが残ったときだけ「まだ」にする
 * @param product まとめ終わった、ほかの項目
 * @param isSettled 重なりの画面で人が値を見て選んだか、数の上限で外したので、もう確かめなくてよい項目か
 * @param sortedBy 「海外株・ETF」を分け直した側。値は先にそろえてあるので、違いからは分からない
 * @param joinedBy 保証の名前か、結び付ける保証を変えた側。`sortedBy` と同じく、先にそろえてある
 */
function mergeAgent(
  { base, mine, theirs }: Versions<Product>,
  product: Product,
  isSettled: (key: string) => boolean,
  sortedBy: Side | undefined,
  joinedBy: ReadonlyMap<string, ReadonlySet<Side>>,
): AgentMark | undefined {
  const latest = (mine.agent?.at ?? -1) > (theirs.agent?.at ?? -1) ? mine.agent : theirs.agent;
  if (!latest) return undefined;
  const [left, right] = [uncheckedItems(theirs), uncheckedItems(mine)];
  const isUnchecked = (key: string): boolean => {
    if (isSettled(key)) return false;
    if (left.includes(key) && right.includes(key)) return true;
    const [marked, other] = left.includes(key) ? [theirs, mine] : [mine, theirs];
    if (joinedBy.get(key)?.has(marked === mine ? 'mine' : 'theirs')) return true;
    const wasUnchecked = base !== UNKNOWN && uncheckedItems(base).includes(key);
    const isSorter = sortedBy !== undefined && marked === (sortedBy === 'mine' ? mine : theirs);
    // 元も選び直した形にそろえてあるので、中身の違いには出ない。前から印があれば、エージェントが書いたかを時刻で見る
    const wroteSince = (marked.agent?.at ?? -1) > ((base !== UNKNOWN && base.agent?.at) || -1);
    if (key === 'asset' && isSorter && (!wasUnchecked || wroteSince)) return true;
    if (!itemValue(marked, key).known) return !wasUnchecked;
    const value = comparedValue(marked, key);
    const isNew = !wasUnchecked || !isEqual(value, comparedValue(base, key));
    return (
      isNew &&
      !isEqual(value, comparedValue(other, key)) &&
      isEqual(value, comparedValue(product, key))
    );
  };
  const mark = { ...latest, unchecked: [...new Set([...left, ...right])].filter(isUnchecked) };
  return withMergedBefore(base === UNKNOWN ? undefined : base, mine, theirs, mark);
}

/** 変えたのが片方だけか、両方が同じ値にしたなら、残す側。両方が別の値にしていれば undefined */
function changedSide({ base, mine, theirs }: Versions<unknown>): Side | undefined {
  if (isEqual(mine, theirs) || isEqual(base, mine)) return 'theirs';
  return isEqual(base, theirs) ? 'mine' : undefined;
}

/**
 * 配当の予定は、まとめて保存すると、変えていないものの確かめた時刻も進む。時刻だけの違いでは、人に聞かない。
 * 中身が同じなら、後で確かめたほうを残す
 */
function changedDividend(values: Versions<Dividend | undefined>): Side | undefined {
  const { mine, theirs } = values;
  const contents = mapVersions(values, (found) => found && without(found, ['checkedAt']));
  if (mine && theirs && isEqual(contents.mine, contents.theirs)) {
    return mine.checkedAt > theirs.checkedAt ? 'mine' : 'theirs';
  }
  return changedSide(contents);
}

const ASSET_CHECKED_AT = [
  ...(['dividendsCheckedAt', 'benefitsCheckedAt'] as const),
  ...(['rateCheckedAt', 'earningsCheckedAt'] as const),
] as const;
/** どちらを残しても、後で確かめたほうを取るもの */
const JOINED_IN_ASSET = [
  ...(['dividendsCheckedAt', 'benefitsCheckedAt'] as const),
  ...(['earningsOn', 'earningsCheckedAt'] as const),
] as const;

/**
 * 残す側の銘柄のことに、配当と優待を確かめた時刻と次の決算発表日だけは、後で確かめたほうのものを入れる。片方が名前や会社のことを
 * 直していても、発表日が消えないようにする
 */
function withLatestChecks(
  chosen: Asset | undefined,
  { mine, theirs }: Readonly<Record<Side, Asset | undefined>>,
): Asset | undefined {
  if (!chosen || !isStock(chosen)) return chosen;
  const sides = [mine, theirs].filter((asset) => asset !== undefined && isStock(asset));
  const benefitsCheckedAt = Math.max(...sides.map((asset) => asset?.benefitsCheckedAt ?? -1));
  const checkedAt = (asset: Asset | undefined) => asset?.earningsCheckedAt ?? -1;
  const latest = sides.reduce((a, b) => (checkedAt(a) > checkedAt(b) ? a : b), chosen);
  // 予定を入れると、配当がないと確かめた時刻はなくなる。片方だけにあれば、残す側に合わせる
  const dividendsCheckedAt =
    mine?.dividendsCheckedAt !== undefined && theirs?.dividendsCheckedAt !== undefined
      ? Math.max(mine.dividendsCheckedAt, theirs.dividendsCheckedAt)
      : chosen.dividendsCheckedAt;
  const { earningsOn, earningsCheckedAt } = latest ?? chosen;
  return {
    ...without(chosen, JOINED_IN_ASSET),
    ...(dividendsCheckedAt !== undefined && { dividendsCheckedAt }),
    ...(benefitsCheckedAt >= 0 && { benefitsCheckedAt }),
    ...(earningsOn !== undefined && { earningsOn }),
    ...(earningsCheckedAt !== undefined && { earningsCheckedAt }),
  };
}

/** 項目の値。`withLatestChecks` が入れるものは、どちらの側が残ったかを見分けるときに比べない */
function comparedValue(product: Product, key: string): unknown {
  const { value } = itemValue(product, key);
  return key === 'asset' && value ? without(value as Asset, JOINED_IN_ASSET) : value;
}

/**
 * 配当がないことか、優待か、利率を確かめた時刻と、次の決算発表日だけの違いでは、人に聞かない。もう片方が変えた中身を残し、中身が同じなら、
 * 後で確かめたほうを残す
 */
function changedAsset(values: Versions<Asset | undefined>): Side | undefined {
  const { mine, theirs } = values;
  const contents = mapVersions(
    values,
    (found) => found && without(found, [...ASSET_CHECKED_AT, 'earningsOn']),
  );
  if (mine && theirs && isEqual(contents.mine, contents.theirs)) {
    const checkedAt = (asset: Asset) =>
      Math.max(...ASSET_CHECKED_AT.map((name) => asset[name] ?? 0));
    return checkedAt(mine) > checkedAt(theirs) ? 'mine' : 'theirs';
  }
  return changedSide(contents);
}

/**
 * 両方が変えたもののうち、片方が消していれば、直したほう。両方が直しているか、同じ日時に消していれば undefined。
 * deletedAt は、消していなければ undefined、並びから完全に消えたものは Infinity を返す。
 * 完全に消えたものは戻せないので、両方が消していれば、そちらに合わせる。
 */
function keptSide<T>(
  values: Versions<T>,
  deletedAt: (item: T) => number | undefined,
): Side | undefined {
  if (values.base === UNKNOWN) return undefined;
  const [mine, theirs] = [deletedAt(values.mine), deletedAt(values.theirs)];
  if (mine === undefined) return theirs === undefined ? undefined : 'mine';
  if (theirs === undefined) return 'theirs';
  return theirs === mine ? undefined : theirs > mine ? 'theirs' : 'mine';
}

/**
 * 片方が精錬分割を取り消し、もう片方が分割した分を直した。直したほうを黙って残すと、残りに戻した分と
 * 両方になり、金が増える
 */
function isUndoneByOne({ base, mine, theirs }: Versions<Product>, id: string): boolean {
  if (base === UNKNOWN) return false;
  const lot = base.lots?.find((each) => each.id === id);
  return [mine, theirs].some(
    (side) =>
      lot !== undefined && !side.lots?.some((each) => each.id === id) && isUndone(lot, base, side),
  );
}

/** 片方が精錬分割を取り消し、もう片方が、分割した分の持ち分は直さずに、売買だけを足すか直した */
function isUndoneBesideTrades(versions: Versions<Product>, id: string): boolean {
  if (!isUndoneByOne(versions, id)) return false;
  const tradesOf = ({ trades = [] }: Product) => trades.filter(({ lotId }) => lotId === id);
  const { base, mine, theirs } = mapVersions(versions, tradesOf);
  const isGone = ({ lots = [] }: Product) => !lots.some((lot) => lot.id === id);
  if (isGone(versions.mine) && isGone(versions.theirs)) return false;
  const left = isGone(versions.mine) ? theirs : mine;
  return base !== UNKNOWN && left.some((trade) => !base.some((each) => isEqual(each, trade)));
}

/**
 * 片方が精錬分割をしたか取り消し、もう片方が、分割の日より後の日付で、元の持ち分を実際の数に合わせた。分割で増減した
 * 本数がその数に入っているかは分からず、黙ってまとめると金が増減する
 */
function isAdjustedBesideSplit(
  { base, mine, theirs }: Versions<Product>,
  values: Versions<Trade | undefined>,
): boolean {
  if (base === UNKNOWN || isEqual(values.mine, values.theirs)) return false;
  return (['mine', 'theirs'] as const).some((side) => {
    const adjusted = values[side];
    if (adjusted?.kind !== 'adjust' || isEqual(adjusted, values.base)) return false;
    const { lotId, on } = adjusted;
    const other = side === 'mine' ? theirs : mine;
    const takenIn = ({ trades = [] }: Product) =>
      trades
        .filter((each) => each.lotId === lotId && each.from === SPLIT_ORIGIN && each.on <= on)
        .map(({ id }) => id)
        .sort();
    const startIn = ({ lots = [] }: Product) => lots.find(({ id }) => id === lotId)?.quantity;
    const splitIn = ({ lots = [] }: Product) =>
      lots.flatMap(({ id, split }) => (split ? [id] : [])).sort();
    return (
      !isEqual(takenIn(other), takenIn(base)) ||
      // 売買のない持ち分の分割は、始まりの本数を変える
      (startIn(other) !== startIn(base) && !isEqual(splitIn(other), splitIn(base)))
    );
  });
}

/**
 * 持ち分と売買を合わせる。片方が持ち分を消し、もう片方が直すか売買を足していたら、持ち分も売買も戻す
 * (docs/care.md の、やることと同じ)
 * @param isChosen 人が選んで決めた持ち分か
 */
function mergeLots(
  lots: readonly Lot[],
  trades: readonly Trade[],
  { base, mine, theirs }: ProductVersions,
  isChosen: (id: string) => boolean,
): { readonly lots: readonly Lot[]; readonly trades: readonly Trade[] } {
  const isGone = (id: string) => isChosen(id) && !lots.some((lot) => lot.id === id);
  const partsOf = ({ lots = [], trades = [] }: Product) => ({
    owners: lots.filter(({ id }) => !isGone(id)),
    parts: trades.filter(({ lotId }) => !isGone(lotId)),
  });
  const { owners, parts } = withRemoved(
    { owners: lots, parts: trades.filter(({ lotId }) => !isGone(lotId)) },
    { base: base && partsOf(base), mine: partsOf(mine), theirs: partsOf(theirs) },
    ({ lotId }) => lotId,
  );
  // 分割した分が残るなら、元の持ち分から出したことも残す。片方だけだと、金が増える
  const taken = owners.flatMap(({ id }) => {
    const source = [theirs, mine, base]
      .map((side) => side && splitSourceOf(side, id))
      .find(Boolean);
    const isLeft = source && owners.some((lot) => lot.id === source.lotId);
    return isLeft && !parts.some((trade) => trade.id === source.id) ? [source] : [];
  });
  // 2 台とも持ち分だけをなくした売買は、両方から戻ってきて、2 つになる
  return { lots: owners, trades: withUniqueIds([...parts, ...taken]) };
}

/**
 * もう合計に入っていて、並びからは外す売買の ID。元が分からず、片方が持ち分ごと消していれば、合計は残したほうの
 * ものだけを使うので、消したほうだけがまとめた売買は外さない。元があれば、`mergeLots` が戻す
 */
function countedTrades({ base, mine, theirs }: ProductVersions): ReadonlySet<string> {
  const folded = foldedByEither({ base, mine, theirs });
  if (base || folded.size === 0) return folded;
  const left = [
    [mine, theirs],
    [theirs, mine],
  ].flatMap(([side, other]) => {
    if (!side || !other) return [];
    const [own, lots] = [foldedTradeIds(side), new Set(other.lots?.map(({ id }) => id))];
    const kept = new Set(side.lots?.map(({ id }) => id));
    return (side.trades ?? []).flatMap(({ id, lotId }) =>
      kept.has(lotId) && !lots.has(lotId) && !own.has(id) ? [id] : [],
    );
  });
  return left.length > 0 ? new Set([...folded].filter((id) => !left.includes(id))) : folded;
}

/** 同じ ID のものは、はじめの 1 つだけにする。2 つあると、記録ごと読めなくなる */
function withUniqueIds<T extends { readonly id: string }>(items: readonly T[]): readonly T[] {
  const seen = new Set<string>();
  return items.filter(({ id }) => !seen.has(id) && seen.add(id));
}

/** 壊れた数を足して、JSON に書けない数にしない */
const writable = (value: number): number =>
  Number.isFinite(value) ? value : Number.MAX_SAFE_INTEGER;
/** 暗号資産の持ち方をそろえると、記録に置ける桁を超えることがある */
const writableWhole = (value: string): string => (isWhole(value) ? value : MAX_WHOLE);

/**
 * まとめた売買の合計を、必ず読める形にする。同じ ID の合計が 2 つの持ち分にあれば、数を落とさないように、
 * 片方の ID を替える。どの端末でも同じ ID になる。直すものがなければ、渡された記録をそのまま返す
 */
function withReadableSums(product: Product): Product {
  const { tradeSums, tradeFolded } = product;
  if (!tradeSums) return product;
  const ids = new Set(tradeSums.map(({ id }) => id));
  const isWritable = tradeSums.every(
    ({ count, unpriced = 0, unrated = 0, quantity, amount }) =>
      [count, unpriced, unrated].every(Number.isFinite) && isWhole(quantity) && isWhole(amount),
  );
  const entries = tradeFolded && withUniqueIds(tradeFolded);
  if (isWritable && ids.size === tradeSums.length && entries?.length === tradeFolded?.length) {
    return product;
  }
  const kept = new Map<string, string>();
  for (const { id, lotId } of tradeSums) {
    const found = kept.get(id);
    if (found === undefined || lotId < found) kept.set(id, lotId);
  }
  const seen = new Set<string>();
  const sums = tradeSums.map((sum): TradeSum => {
    let { id } = sum;
    if (seen.has(id) || kept.get(id) !== sum.lotId) {
      // 前の候補から作ると、細工した ID で同じ値を繰り返して止まらないので、回数を混ぜる
      for (let count = 0; ids.has(id); count += 1) {
        id = shortHash(`${sum.id} ${sum.lotId} ${String(count)}`);
      }
      ids.add(id);
    }
    seen.add(id);
    return {
      ...{ ...sum, id, count: writable(sum.count) },
      ...{ quantity: writableWhole(sum.quantity), amount: writableWhole(sum.amount) },
      ...(sum.unpriced !== undefined && { unpriced: writable(sum.unpriced) }),
      ...(sum.unrated !== undefined && { unrated: writable(sum.unrated) }),
    };
  });
  return { ...product, tradeSums: sums, ...(entries && { tradeFolded: entries }) };
}

/** 片方が銘柄の種類か通貨を替え、もう片方が、それとは数の意味が違う持ち分か値段か残高か配当か、当てはまらない優待を入れた */
function hasOtherUnit({ base, mine, theirs }: Versions<Product>): boolean {
  if (base === UNKNOWN) return false;
  const isMixed = (changed: Product, other: Product) =>
    changed.asset !== undefined &&
    (changed.asset.type !== base.asset?.type || changed.asset.currency !== base.asset.currency) &&
    (
      ['lots', 'trades', 'quotes', 'balances', 'dividends', 'dividendLog', 'benefits'] as const
    ).some((name) => !isEqual(other[name], base[name])) &&
    !(
      canChangeType(other, changed.asset.type) &&
      canChangeCurrency(other, currencyOf(changed.asset) ?? 'jpy')
    );
  return isMixed(mine, theirs) || isMixed(theirs, mine);
}

/** 両方が印を付けて消した書類は、日時を後のほうにそろえる。残りの違いを、消していない書類と同じに比べるため */
function alignDeletions(lists: Versions<readonly ProductDocument[]>) {
  const times = mapVersions(
    lists,
    (list) => new Map(list.map(({ id, deletedAt }) => [id, deletedAt])),
  );
  return mapVersions(lists, (list) =>
    list.map((document) => {
      const [mine, theirs] = [times.mine.get(document.id), times.theirs.get(document.id)];
      return mine === undefined || theirs === undefined
        ? document
        : { ...document, deletedAt: Math.max(mine, theirs) };
    }),
  );
}

/** 製品を消したかどうか。片方が新しく消し、もう片方が直していれば、deletedBy に消した側を入れる */
function mergeDeletion({ base, mine, theirs }: Versions<Product>): {
  readonly deletedAt?: number | undefined;
  readonly deletedBy?: Side;
} {
  if (mine.deletedAt !== undefined && theirs.deletedAt !== undefined) {
    return { deletedAt: Math.max(mine.deletedAt, theirs.deletedAt) };
  }
  const deletedBy: Side = mine.deletedAt === undefined ? 'theirs' : 'mine';
  const [deleted, other] = deletedBy === 'mine' ? [mine, theirs] : [theirs, mine];
  if (deleted.deletedAt === undefined) return {};
  if (base === UNKNOWN) return { deletedBy };
  // 前から消えていたものを、もう片方が戻した
  if (deleted.deletedAt === base.deletedAt) return {};
  // 「合っています」だけなら、中身は変わっていないので、聞かずに消す
  return sameContent(
    markChecked(withoutFetchedChange(base, base)),
    markChecked(withoutFetchedChange(other, base)),
  )
    ? { deletedAt: deleted.deletedAt }
    : { deletedBy };
}

/** 相手の並びに、自分にだけあるものを続ける */
function mergeItems<T extends { readonly id: string }>(
  lists: Versions<readonly T[]>,
  sideOf: (values: Versions<T | undefined>, id: string) => Side,
): T[] {
  const items = mapVersions(lists, (list) => new Map(list.map((item) => [item.id, item])));
  return [...new Set([...items.theirs.keys(), ...items.mine.keys()])]
    .map((id) => {
      const values = mapVersions(items, (map) => map.get(id));
      return values[sideOf(values, id)];
    })
    .filter((item) => item !== undefined);
}

/**
 * 値段は、日付ごとに 1 つ。両方が違うものを入れていれば、後で確かめたほうを取り、人に聞かない。片方が消し、
 * もう片方が入れ直していれば、入れ直したほうを残す。並びは日付の順。
 * 消した印 (`quotesGone`) より前に確かめた値段は、消したことを知らない側が写しただけなので、戻さない
 */
function mergeQuotes(versions: Versions<Product>): readonly Quote[] {
  const lists = mapVersions(
    versions,
    ({ quotes = [] }) => new Map(quotes.map((quote) => [quote.on, quote])),
  );
  return [...new Set([...lists.theirs.keys(), ...lists.mine.keys()])].sort().flatMap((on) => {
    const values = mapVersions(lists, (list) => list.get(on));
    const side = changedSide(values);
    const found = side ? values[side] : newerQuote(values.mine, values.theirs);
    return found && !isErased(versions, found) ? [found] : [];
  });
}

/**
 * 残高は、日付ごとに 1 つ。同じ日に両方が違うものを入れていれば、後で確かめたほうを取り、人に聞かない。確かめた
 * 時刻まで同じなら、どの端末でも同じになるように、多いほう。片方が消し、もう片方が入れ直していれば、入れ直したほうを残す
 */
function mergeBalances(versions: Versions<Product>): readonly Balance[] {
  const lists = mapVersions(
    versions,
    ({ balances = [] }) => new Map(balances.map((balance) => [balance.on, balance])),
  );
  return [...new Set([...lists.theirs.keys(), ...lists.mine.keys()])].sort().flatMap((on) => {
    const values = mapVersions(lists, (list) => list.get(on));
    const side = changedSide(values);
    if (side) return values[side] ?? [];
    const { mine, theirs } = values;
    if (!mine || !theirs) return mine ?? theirs ?? [];
    const later = mine.checkedAt - theirs.checkedAt || mine.amount - theirs.amount;
    return later > 0 ? mine : theirs;
  });
}

/** 値段を持つほうが知らない間に、もう片方が消していた */
function isErased({ mine, theirs }: Versions<Product>, { on, checkedAt }: Quote): boolean {
  const goneAt = (side: Product) => side.quotesGone?.find((gone) => gone.on === on)?.at ?? -1;
  return [
    [mine, theirs],
    [theirs, mine],
  ].every(([side, other]) => {
    if (!side || !other || !side.quotes?.some((quote) => quote.on === on)) return true;
    return goneAt(other) >= checkedAt && goneAt(other) > goneAt(side);
  });
}

/** 消した印は、どちらにあるものも残す */
function mergeGone(mine: Product, theirs: Product): Product['quotesGone'] {
  const all = goneWithin([...(theirs.quotesGone ?? []), ...(mine.quotesGone ?? [])]);
  return all.length > 0 ? all : undefined;
}

/** 同じ中身か。`editedAt` は必ず変わるので比べない */
export const sameContent = (a: Product, b: Product): boolean => isEqual(content(a), content(b));

function content(product: Product): Product {
  return { ...product, editedAt: 0 };
}

/** 種類は入れた後に変えないので、重ならない。片方にしかなければ、あるほうを残す */
function mergeKind(versions: Versions<Product>): string | undefined {
  const { mine, theirs } = versions;
  if (mine.kind === undefined || theirs.kind === undefined) return theirs.kind ?? mine.kind;
  return versions[changedSide(mapVersions(versions, ({ kind }) => kind)) ?? 'theirs'].kind;
}

/** 重なりの画面に、名前で出せない値か */
const UNSEEN_VALUES: Readonly<Record<string, (value: object) => object>> = {
  deadline: (value) => {
    const { action } = value as Deadline;
    return isKnownAction(action) ? {} : { action };
  },
  payment: (value) => {
    const { loan } = value as Payment;
    return loan ? unknownFields(loan, KNOWN_FIELDS.loan) : {};
  },
  disposal: (value) => {
    const { how } = value as Disposal;
    return how === undefined || isKnownHow(how) ? {} : { how };
  },
  care: (value) => {
    const { unit } = value as CareTask;
    return unit === undefined || isKnownCareUnit(unit) ? {} : { unit };
  },
  vehicle: (value) => {
    const { fuel } = value as Vehicle;
    return fuel === undefined || isKnownFuel(fuel) ? {} : { fuel };
  },
  asset: (value) => {
    const { type, profile, distribution, bond, paid } = value as Asset;
    return {
      ...(!isKnownAssetType(type) && { type }),
      ...unseenPart('distribution', distribution),
      ...unseenPart('bond', bond),
      ...unseenPart('paidForMmf', paid),
      ...unseenPart('profile', profile),
    };
  },
  lot: (value) => {
    const { wrapper, split, plans = [], reinvests = [] } = value as Lot;
    const terms = [
      ...plans.map((term) => unknownFields(term, KNOWN_FIELDS.plan)),
      ...reinvests.map((term) => unknownFields(term, KNOWN_FIELDS.term)),
    ].filter((unseen) => Object.keys(unseen).length > 0);
    return {
      ...(wrapper !== undefined && !isKnownWrapper(wrapper) && { wrapper }),
      ...unseenPart('split', split),
      ...(terms.length > 0 && { terms }),
    };
  },
  benefit: (value) => {
    const { kind, steps } = value as Benefit;
    const parts = steps
      .map((step) => unknownFields(step, KNOWN_FIELDS.benefitStep))
      .filter((unseen) => Object.keys(unseen).length > 0);
    return { ...(!isBenefitKind(kind) && { kind }), ...(parts.length > 0 && { steps: parts }) };
  },
  stockSplit: (value) => {
    const { lots = [], dividends = [] } = value as StockSplit;
    const parts = [
      ...lots.map((part) => unknownFields(part, KNOWN_FIELDS.splitLot)),
      ...dividends.map((part) => unknownFields(part, KNOWN_FIELDS.splitDividend)),
    ].filter((unseen) => Object.keys(unseen).length > 0);
    return parts.length > 0 ? { parts } : {};
  },
  trade: (value) => {
    const { kind } = value as Trade;
    return isTradeKind(kind) ? {} : { kind };
  },
  schedule: (value) => {
    const { repeat } = value as Schedule;
    return ['once', 'daily', 'weekly', 'monthly'].includes(repeat) ? {} : { repeat };
  },
};

/** 中に入った値の、知らない項目。なければ、その値がないときと同じにする */
function unseenPart(
  name: 'profile' | 'split' | 'distribution' | 'bond' | 'paidForMmf',
  value: object | undefined,
): object {
  const unseen = unknownFields(value ?? {}, KNOWN_FIELDS[name]);
  return Object.keys(unseen).length > 0 ? { [name]: unseen } : {};
}

/** 給油の合計に、知らない項目があって、両方が変えているか。合計は作り直すので、知らない項目は合わせられない */
function hasUnseenYears(versions: Versions<Product>): boolean {
  const years = mapVersions(versions, ({ fuelYears = [], fuelFolded = [] }) => ({
    folded: [fuelYears, fuelFolded],
    unseen: fuelYears.flatMap((each) => {
      const unseen = unknownFields(each, KNOWN_FIELDS.fuelYear);
      return Object.keys(unseen).length > 0 ? [{ year: each.year, unseen }] : [];
    }),
  }));
  return (
    !changedSide(mapVersions(years, ({ folded }) => folded)) &&
    !isEqual(years.mine.unseen, years.theirs.unseen)
  );
}

/** 売買の合計も、同じ */
function hasUnseenSums(versions: Versions<Product>): boolean {
  const sums = mapVersions(versions, ({ tradeSums = [] }) => ({
    sums: tradeSums,
    unseen: tradeSums.flatMap((each) => {
      const unseen = unknownFields(each, KNOWN_FIELDS.tradeSum);
      return Object.keys(unseen).length > 0 ? [{ id: each.id, unseen }] : [];
    }),
  }));
  return (
    !changedSide(mapVersions(sums, (each) => each.sums)) &&
    !isEqual(sums.mine.unseen, sums.theirs.unseen)
  );
}

/** 両方にあるものの、知らない項目か、知らない値が違うか */
function hasUnseenDifference(item: ListItem | SingleField, mine: unknown, theirs: unknown) {
  if (!(item in LISTS) && !(item in KNOWN_FIELDS)) return false;
  if (mine === undefined || theirs === undefined) return false;
  const known =
    KNOWN_FIELDS[item as ListItem | (Exclude<SingleField, 'name'> & keyof typeof KNOWN_FIELDS)];
  const unseen = (value: unknown) => ({
    ...unknownFields(value as object, known),
    ...UNSEEN_VALUES[item]?.(value as object),
  });
  return !isEqual(unseen(mine), unseen(theirs));
}

/**
 * 画面に出せない違いがあるか。知らない項目の違いは、選ぶ人に見えないまま片方が消えるので、選ばせない。
 * 片方にしかないファイルは、画面で分かる。
 */
function hasHiddenDifference(mine: ProductDocument, theirs: ProductDocument): boolean {
  const others = new Map(theirs.files.map((file) => [file.id, file]));
  return (
    !isEqual(
      unknownFields(mine, KNOWN_FIELDS.document),
      unknownFields(theirs, KNOWN_FIELDS.document),
    ) ||
    mine.files.some((file) => {
      const other = others.get(file.id);
      return (
        other !== undefined &&
        !isEqual(unknownFields(file, KNOWN_FIELDS.file), unknownFields(other, KNOWN_FIELDS.file))
      );
    })
  );
}

function unknownFields(value: object, known: readonly string[]): Fields {
  return Object.fromEntries(Object.entries(value).filter(([name]) => !known.includes(name)));
}

/** `constructor` のような名前でも、その値に自分で持っているものだけを読む */
function own(fields: Fields, name: string): unknown {
  return Object.hasOwn(fields, name) ? fields[name] : undefined;
}

function choiceOf(choices: Choices, key: string): Side | undefined {
  return Object.hasOwn(choices, key) ? choices[key] : undefined;
}

function mapVersions<T, U>({ base, mine, theirs }: Versions<T>, map: (value: T) => U): Versions<U> {
  return { base: base === UNKNOWN ? UNKNOWN : map(base), mine: map(mine), theirs: map(theirs) };
}
