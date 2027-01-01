import {
  type Asset,
  type Assumed,
  type AssetTotal,
  type Balance,
  assetTotal,
  type CalendarDate,
  dollarAmountInYen,
  dollarTotal,
  type HeldLot,
  heldLots,
  holdersOf,
  isBarCount,
  isAtPar,
  isBarWeight,
  isBond,
  isCash,
  isCrypto,
  isDollar,
  isEmptied,
  isGold,
  isHolding,
  isMmf,
  isKnownWrapper,
  isSameHolder,
  isStaleQuote,
  latestBalance,
  keepsBalance,
  latestQuote,
  mmfCost,
  type Lot,
  type LotFigures,
  lotFigures,
  nameKey,
  needsBalance,
  needsQuotes,
  needsRate,
  oneLine,
  rateGaps,
  type Quote,
  totalWeight,
  withAssumedRates,
  assetPriceOf,
} from '@torisetsu/domain/library';
import { latestRate, rateOn, type UsdRate } from '@torisetsu/domain/rates';
import { gramsText, holdingText, isAsset, MISMATCHED, typeName } from './asset-input.ts';
import type { Holder } from './ports.ts';
import { rateGuide } from './rate-input.ts';
import { isInUse, type LibraryState, type ProductEntry, vaultOf } from './state.ts';

// 「お金」の資産のまとめ (docs/assets.md の A-2)。額の計算は domain の `lotFigures` と `assetTotal`

const JAPANESE = new Intl.Collator('ja');

type Held = Pick<
  ProductEntry['product'],
  'name' | 'nickname' | 'asset' | 'lots' | 'trades' | 'tradeSums'
>;
export type HeldAsset = Held & Pick<ProductEntry['product'], 'note'>;
/**
 * しぼった後に残すか。持ち分の単位で見る (`asset-filter.ts`)
 * @param lot 持ち分をまだ入れていないものは undefined
 */
export type AssetKeeper = (
  product: HeldAsset,
  lot: Pick<Lot, 'holder' | 'account' | 'wrapper'> | undefined,
) => boolean;
const keepsAll: AssetKeeper = () => true;

/**
 * 売り切ったものを除いた持ち分。数が合わないものは残し、評価額に入れていないことを伝える。
 * 残高で持つものは、口座 1 つを 1 つの持ち分とみなす。だれの分・口座・しぼり込みを、ほかの資産と同じ道に通すため
 */
export const lotsIn = (product: Held): readonly HeldLot[] =>
  keepsBalance(product.asset)
    ? [accountLot(product)]
    : heldLots(product).filter((lot) => !isEmptied(lot));

/** 数も買値もない持ち分。画面のまとめだけに使い、保存しない */
function accountLot({ name, nickname, asset }: Held): HeldLot {
  const lot = {
    id: 'account',
    ...(asset?.holder !== undefined && { holder: asset.holder }),
    account: nickname ?? name,
    quantity: 1,
  };
  return {
    ...lot,
    start: lot,
    ...{ average: undefined, unitCost: undefined, yenCost: undefined, isTraded: false },
  };
}

/** 空白だけの名前は、入れていないものとして扱う */
const holderOf = ({ holder }: Pick<Lot, 'holder'>): Holder => (holder?.trim() ? holder : null);
const isSame = (a: Holder, b: Holder): boolean => isSameHolder(a ?? undefined, b ?? undefined);

export const assetsIn = (entries: readonly ProductEntry[]): readonly ProductEntry[] =>
  entries.filter((entry) => isInUse(entry) && isAsset(entry) && showsMoney(entry));

/** 新しい版が書いた資産は、数の単位 (通貨など) が分からない。円とみなして足さない */
export const showsMoney = ({ locked }: Pick<ProductEntry, 'locked'>): boolean => locked !== 'newer';

export interface HolderChoice {
  /** 選べる人。名前の順で、持ち主なしは最後。選ぶ意味がなければ空 */
  readonly options: readonly Holder[];
  /** 選んでいる人。空なら「みんな」 */
  readonly chosen: readonly Holder[];
}

/**
 * 「だれの分」。どの保管庫に絞っていても、選べる人は変えない。
 * 覚えた人がもういなければ外し、1 人も残らなければ「みんな」になる
 */
export function holderChoice({
  entries,
  holders,
}: Pick<LibraryState, 'entries' | 'holders'>): HolderChoice {
  const lots = assetsIn(entries).flatMap(({ product }) => lotsIn(product));
  const names = holdersOf(lots).sort(JAPANESE.compare);
  const options = lots.some((lot) => holderOf(lot) === null) ? [...names, null] : names;
  if (options.length < 2) return { options: [], chosen: [] };
  return {
    options,
    chosen: options.filter((option) => holders.some((holder) => isSame(holder, option))),
  };
}

/** @param chosen 空なら、だれのものでもよい */
export const isOneOf = (chosen: readonly Holder[], lot: Pick<Lot, 'holder'>): boolean =>
  chosen.length === 0 || chosen.some((holder) => isSame(holder, holderOf(lot)));
const lotsOf = (product: Held, chosen: readonly Holder[]): readonly HeldLot[] =>
  lotsIn(product).filter((lot) => isOneOf(chosen, lot));

/** 選んだ人と条件に絞っても、一覧に出るか。持ち分をまだ入れていないものは「みんな」に出し、売り切ったものは出さない */
export const hasLotOf = (
  product: HeldAsset,
  chosen: readonly Holder[],
  keeps: AssetKeeper = keepsAll,
): boolean =>
  lotsOf(product, chosen).some((lot) => keeps(product, lot)) ||
  (chosen.length === 0 && (product.lots ?? []).length === 0 && keeps(product, undefined));

/** 条件に当てはまる持ち分があるか。売り切ったものと、持ち分をまだ入れていないものは、銘柄のことだけで決める */
export function isKept(product: HeldAsset, keeps: AssetKeeper): boolean {
  const lots = lotsIn(product);
  return lots.length > 0 ? lots.some((lot) => keeps(product, lot)) : keeps(product, undefined);
}

/** 1 つの銘柄の、1 つの持ち分 */
export interface LotOfAsset {
  readonly entry: ProductEntry;
  readonly lot: HeldLot;
}

export interface AssetRow {
  readonly entry: ProductEntry;
  /** 選んだ人の、条件に当てはまる持ち分。記録にないレートを補ってあるので、保存には使わない */
  readonly lots: readonly HeldLot[];
  /** 選んだ人の持ち分のうち、条件でしぼる前のもの。優待の段階は、口座をまたいだ株数で決まる */
  readonly unfiltered: readonly HeldLot[];
  /** `lots` と同じ並び */
  readonly figures: readonly LotFigures[];
  /** 円。ドル建ても、円にしてある */
  readonly total: AssetTotal;
  /** ドル建てだけ。ドルの合計 (セント) */
  readonly dollars: AssetTotal | undefined;
  /** 買った日のレートが分からず、取得額を、いまのレートで計算した持ち分。`estimatesIn` で数える */
  readonly estimated: readonly LotFigures[];
}

export interface AssetList {
  readonly rows: readonly AssetRow[];
  readonly total: AssetTotal;
  readonly today: CalendarDate;
  /** 評価額に使った値段のうち、いちばん古い日。個人向け国債は、額面のままなので入れない */
  readonly oldest: CalendarDate | undefined;
  /** 評価額に使った残高のうち、いちばん古い日 */
  readonly oldestBalance: CalendarDate | undefined;
  /** ドル建てのものがあれば、円にするのに使ったレート。読めなければ `rate` がない */
  readonly dollar: { readonly rate: UsdRate | undefined } | undefined;
}

export const isInDollars = ({ product }: Pick<ProductEntry, 'product'>): boolean =>
  isDollar(product.asset);

/**
 * 取得額を、いまのレートで計算した持ち分
 * @param figures `lots` と同じ並び
 */
export const estimatedIn = (
  counted: Assumed<Held>,
  lots: readonly HeldLot[],
  figures: readonly LotFigures[],
): readonly LotFigures[] =>
  counted.by.size === 0
    ? []
    : figures.filter(({ cost = 0 }, index) => {
        const start = lots[index]?.start;
        return cost > 0 && start && rateGaps(counted, start).some(({ by }) => by === 'now');
      });

/** `total` の差に入っている目安の数。差がなく、取得額を見せるときは、そこに入っている数 */
export const estimatesIn = (
  estimated: readonly LotFigures[],
  total: Pick<AssetTotal, 'value'>,
): number =>
  estimated.filter(({ value }) => total.value === undefined || value !== undefined).length;

/** 額の多い順。額のないものは最後で、同じなら名前の順。金額を隠している間は、名前だけで並べる */
const inOrder =
  <T>(isHidden: boolean, valueOf: (item: T) => number | undefined, nameOf: (item: T) => string) =>
  (a: T, b: T): number =>
    (isHidden ? 0 : (valueOf(b) ?? -1) - (valueOf(a) ?? -1)) ||
    JAPANESE.compare(nameOf(a), nameOf(b));

/**
 * @param entries 絞っている保管庫のもの
 * @param chosen `holderChoice` の `chosen`
 * @param isHidden 金額を隠している。並びからも、どれが多いかが分からないようにする
 * @param rates 端末にある、すべてのレート。ドル建てがなければ使わない
 * @param keeps しぼる条件。なければ、すべてを残す
 */
export function listAssets(
  entries: readonly ProductEntry[],
  chosen: readonly Holder[],
  today: CalendarDate,
  isHidden: boolean,
  rates: readonly UsdRate[],
  keeps: AssetKeeper = keepsAll,
): AssetList {
  const rate = latestRate(rates, today);
  const guide = rateGuide(rates, today);
  const found = assetsIn(entries)
    .filter(({ product }) => hasLotOf(product, chosen, keeps))
    .map((entry) => {
      const { product } = entry;
      const counted = withAssumedRates(product, guide);
      const unfiltered = lotsOf(counted.product, chosen);
      const lots = unfiltered.filter((lot) => keeps(product, lot));
      const quote = isAtPar(product.asset) ? undefined : latestQuote(product, today);
      const price = assetPriceOf(product, today);
      const balance = latestBalance(product, today);
      const figures = lots.map((lot) =>
        keepsBalance(product.asset)
          ? balanceFigures(product, today, rates, rate?.sen)
          : lotFigures(product, lot, price, rate?.sen),
      );
      const dollars = isInDollars(entry) ? dollarTotal(figures) : undefined;
      const estimated = estimatedIn(counted, lots, figures);
      const total = assetTotal(figures);
      return {
        row: { entry, lots, unfiltered, figures, total, dollars, estimated },
        ...{ quote, balance },
      };
    });
  const used = found.flatMap(({ row, quote }) =>
    quote && row.total.value !== undefined ? [quote.on] : [],
  );
  return {
    rows: found
      .map(({ row }) => row)
      .sort(
        inOrder(
          isHidden,
          ({ total }) => total.value,
          ({ entry: { product } }) => product.nickname ?? product.name,
        ),
      ),
    total: assetTotal(found.flatMap(({ row }) => row.figures)),
    today,
    oldest: used.sort().at(0),
    oldestBalance: found
      .flatMap(({ row, balance }) => (balance && row.total.value !== undefined ? [balance.on] : []))
      .sort()
      .at(0),
    dollar: found.some(({ row }) => row.dollars) ? { rate } : undefined,
  };
}

/**
 * 残高で持つものの額。ドルの口座は、いまのレートがなければ、円の額を出さない。取得額があるのは MMF だけ
 * @param sen 円にする 1 ドルの銭
 */
export function balanceFigures(
  product: ProductEntry['product'],
  today: CalendarDate,
  rates: readonly UsdRate[],
  sen: number | undefined,
): LotFigures {
  const amount = latestBalance(product, today)?.amount;
  const isUsd = isDollar(product.asset);
  const value = amount !== undefined && isUsd ? dollarAmountInYen(amount, sen) : amount;
  const cents = isUsd && amount !== undefined ? Math.round(amount * 100) : undefined;
  const paid = isMmf(product.asset)
    ? mmfCost(product, today, (on) => rateOn(rates, on)?.sen)
    : undefined;
  const cost = paid?.state === 'known' ? paid.yen : undefined;
  // 分配金の日のレートがないだけなら、「レートの分からない持ち分」に数える
  const isCosted = cost !== undefined || paid?.state === 'rate';
  return {
    ...{ value, cost },
    // 残高のないものに、取得額が足りないとは言わない
    ...((!paid || (!amount && !isCosted)) && { isCostless: true }),
    ...(isUsd && {
      dollars: isCosted
        ? { value: cents, cost: cents, costNow: value }
        : { value: cents, cost: undefined, costNow: undefined },
    }),
  };
}

/** ドルの額は分かるのに、レートがなくて、円の額に入れていない銘柄と口座の数 */
export const countWithoutYen = (
  rows: readonly { readonly figures: readonly LotFigures[] }[],
): number =>
  rows.filter(({ figures }) =>
    figures.some(({ value, dollars }) => value === undefined && dollars?.value !== undefined),
  ).length;

/** 現金・預金を除いた一覧。割合の元も、除いた分だけにする */
export function withoutCash(list: AssetList): AssetList {
  const rows = list.rows.filter(({ entry }) => !isCash(entry.product.asset));
  return { ...list, rows, total: assetTotal(rows.flatMap(({ figures }) => figures)) };
}

export const ASSET_WAYS = {
  type: '種類',
  holder: '人',
  account: '口座',
  nisa: 'NISA',
  region: '地域',
  sector: 'セクター',
} as const;
export type AssetWay = keyof typeof ASSET_WAYS;

/** 1 つのまとまりに入る、1 つの銘柄の持ち分。人や口座で分けると、同じ銘柄が何度も出る */
export interface AssetHolding {
  /** まとまりの名前 */
  readonly group: string;
  readonly entry: ProductEntry;
  readonly figures: readonly LotFigures[];
  /** 円。`figures` だけの合計 */
  readonly total: AssetTotal;
}

export interface AssetGroup {
  readonly name: string;
  /** 1 つも求められなければ undefined */
  readonly value: number | undefined;
  /** 評価額の合計に占める割合 */
  readonly share: number;
  /** 評価額に入っていない持ち分の数 */
  readonly unvalued: number;
  /** 銘柄ごとの持ち分。並びは、まとまりと同じ決まり */
  readonly holdings: readonly AssetHolding[];
}

/**
 * 内訳。どの分け方でも、足すと合計になる
 * @param options `holderChoice` の `options`。人の名前の書き方を、「だれの分」とそろえる
 */
export function groupAssets(
  { rows, total }: AssetList,
  way: AssetWay,
  options: readonly Holder[],
  isHidden: boolean,
): AssetGroup[] {
  const groups = new Map<string, { name: string; held: Map<ProductEntry, LotFigures[]> }>();
  for (const { entry, lots, figures } of rows) {
    lots.forEach((lot, index) => {
      const name = groupName(way, entry.product.asset, lot, options);
      const group = groups.get(nameKey(name)) ?? {
        name,
        held: new Map<ProductEntry, LotFigures[]>(),
      };
      group.held.set(entry, [...(group.held.get(entry) ?? []), ...figures.slice(index, index + 1)]);
      groups.set(nameKey(name), group);
    });
  }
  return [...groups.values()]
    .map(({ name, held }) => {
      const { value, unvalued } = assetTotal([...held.values()].flat());
      const share = total.value ? (value ?? 0) / total.value : 0;
      const holdings = [...held]
        .map(([entry, figures]) => ({ group: name, entry, figures, total: assetTotal(figures) }))
        .sort(
          inOrder(
            isHidden,
            ({ total: { value } }) => value,
            ({ entry: { product } }) => product.nickname ?? product.name,
          ),
        );
      return { name, value, unvalued, share, holdings };
    })
    .sort(
      inOrder(
        isHidden,
        ({ value }) => value,
        ({ name }) => name,
      ),
    );
}

const PHYSICAL_GOLD = '金（現物）';
export const NISA = 'NISA';
const NOT_NISA = 'NISA でない口座';

/** 内訳の、まとまりの名前。しぼる条件の名前にも使う */
export function groupName(
  way: AssetWay,
  asset: Asset | undefined,
  lot: Pick<Lot, 'holder' | 'account' | 'wrapper'>,
  options: readonly Holder[] = [],
): string {
  const written = (text: string | undefined, none: string) => (text?.trim() ? oneLine(text) : none);
  // 区分も地域もセクターもないので、1 つのまとまりにする
  if (keepsBalance(asset) && (way === 'nisa' || way === 'region' || way === 'sector')) {
    return typeName(asset);
  }
  switch (way) {
    case 'type':
      return typeName(asset);
    case 'holder': {
      const same = options.find((option) => isSame(option, holderOf(lot)));
      return written(same ?? lot.holder, '持ち主なし');
    }
    case 'account':
      return written(
        lot.account,
        isGold(asset) ? '保管場所なし' : isCrypto(asset) ? '取引所・ウォレットなし' : '口座なし',
      );
    case 'nisa':
      return isGold(asset)
        ? PHYSICAL_GOLD
        : // 債券と暗号資産は、NISA では買えない
          isCrypto(asset) || (isBond(asset) && lot.wrapper === undefined)
          ? NOT_NISA
          : nisaName(lot.wrapper);
    case 'region':
      return written(
        asset?.region,
        // 個人向け国債には、地域を聞かない
        isGold(asset)
          ? PHYSICAL_GOLD
          : isAtPar(asset)
            ? '日本'
            : isCrypto(asset)
              ? typeName(asset)
              : '地域なし',
      );
    case 'sector':
      return written(
        asset?.sector,
        isGold(asset)
          ? PHYSICAL_GOLD
          : isBond(asset) || isCrypto(asset)
            ? typeName(asset)
            : 'セクターなし',
      );
  }
}

function nisaName(wrapper: string | undefined): string {
  if (wrapper === undefined) return '区分なし';
  if (!isKnownWrapper(wrapper)) return oneLine(wrapper);
  return wrapper.startsWith('nisa') ? NISA : NOT_NISA;
}

/** 持ち分を合わせた数。「1,500 株」。金は「1,000 g」。範囲を外れた数は、評価額と同じく入れない */
export function heldText(
  asset: Asset | undefined,
  lots: readonly Pick<HeldLot, 'quantity' | 'weight'>[],
): string {
  // 足したときの、小数の誤差を落とす
  const sum = (values: readonly number[]) =>
    Number(values.reduce((all, each) => all + each, 0).toFixed(4));
  const weights = lots.flatMap(({ weight, quantity }) =>
    isBarWeight(weight) && isBarCount(quantity) ? [totalWeight(weight, quantity)] : [],
  );
  if (lots.length > 0 && lots.every(({ quantity }) => quantity === undefined)) return MISMATCHED;
  return isGold(asset) && weights.length === lots.length
    ? gramsText(sum(weights))
    : holdingText(asset, { quantity: sum(lots.map(({ quantity }) => quantity).filter(isHolding)) });
}

/** 債券の額面の合計。債券でないか、数の分かる持ち分がなければ undefined */
export function faceOf(product: Held): number | undefined {
  const known = lotsIn(product).flatMap(({ quantity }) => (isHolding(quantity) ? [quantity] : []));
  return isBond(product.asset) && known.length > 0
    ? Number(known.reduce((all, each) => all + each, 0).toFixed(4))
    : undefined;
}

export interface StaleAsset {
  readonly entry: ProductEntry;
  /** 前の値段と、確かめてからの日数。まだ値段がなければ undefined */
  readonly last: { readonly quote: Quote; readonly days: number } | undefined;
}

const DAY = 24 * 60 * 60 * 1000;
const daysSince = (checkedAt: number, now: number): number =>
  Math.max(0, Math.floor((now - checkedAt) / DAY));

const changeable = (state: Pick<LibraryState, 'entries' | 'vaults'>): ProductEntry[] =>
  assetsIn(state.entries).filter(
    (entry) => entry.locked === null && vaultOf(state, entry)?.canChange !== false,
  );

/** 変動金利の利率を、確かめ直すもの。名前の順 */
export const staleRates = (
  state: Pick<LibraryState, 'entries' | 'vaults'>,
  today: CalendarDate,
  now: number,
): ProductEntry[] =>
  changeable(state)
    .filter(({ product }) => needsRate(product, now, today))
    .sort((a, b) => JAPANESE.compare(a.product.name, b.product.name));

/**
 * 値段の更新が要るもの。値段がまだないもの、確かめてから長くたったものの順。
 * 絞り込みは効かせない。「見るだけ」のものと直せないものは、更新できないので入れない
 */
export const staleAssets = (
  state: Pick<LibraryState, 'entries' | 'vaults'>,
  today: CalendarDate,
  now: number,
): StaleAsset[] =>
  changeable(state)
    // 数の分かる持ち分がなければ、値段を入れても評価額は出ない。エージェントの一覧とそろえる
    .filter(({ product }) => needsQuotes(product, today))
    .flatMap((entry): StaleAsset[] => {
      const quote = latestQuote(entry.product, today);
      if (!quote) return [{ entry, last: undefined }];
      if (!isStaleQuote(quote, now, entry.product.asset)) return [];
      return [{ entry, last: { quote, days: daysSince(quote.checkedAt, now) } }];
    })
    .sort(
      (a, b) =>
        (a.last?.quote.checkedAt ?? 0) - (b.last?.quote.checkedAt ?? 0) ||
        JAPANESE.compare(a.entry.product.name, b.entry.product.name),
    );

export interface StaleBalance {
  readonly entry: ProductEntry;
  /** 前の残高と、確かめてからの日数。まだ残高がなければ undefined */
  readonly last: { readonly balance: Balance; readonly days: number } | undefined;
}

/** 残高を確かめ直すもの。まだ残高がないもの、確かめてから長くたったものの順 */
export const staleBalances = (
  state: Pick<LibraryState, 'entries' | 'vaults'>,
  today: CalendarDate,
  now: number,
): StaleBalance[] =>
  changeable(state)
    .filter(({ product }) => needsBalance(product, now, today))
    .map((entry): StaleBalance => {
      const balance = latestBalance(entry.product, today);
      return {
        entry,
        last: balance && { balance, days: daysSince(balance.checkedAt, now) },
      };
    })
    .sort(
      (a, b) =>
        (a.last?.balance.checkedAt ?? 0) - (b.last?.balance.checkedAt ?? 0) ||
        JAPANESE.compare(a.entry.product.name, b.entry.product.name),
    );
