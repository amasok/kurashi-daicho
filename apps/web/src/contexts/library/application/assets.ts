import {
  type Asset,
  type AssetTotal,
  assetTotal,
  type CalendarDate,
  type HeldLot,
  heldLots,
  holdersOf,
  isBarCount,
  isBarWeight,
  isEmptied,
  isGold,
  isHolding,
  isKnownWrapper,
  isSameHolder,
  isStaleQuote,
  latestQuote,
  type Lot,
  type LotFigures,
  lotFigures,
  nameKey,
  needsQuotes,
  oneLine,
  type Quote,
  totalWeight,
} from '@torisetsu/domain/library';
import { gramsText, holdingText, isAsset, MISMATCHED, typeName } from './asset-input.ts';
import type { Holder } from './ports.ts';
import { isInUse, type LibraryState, type ProductEntry, vaultOf } from './state.ts';

// 「お金」の資産のまとめ (docs/assets.md の A-2)。額の計算は domain の `lotFigures` と `assetTotal`

const JAPANESE = new Intl.Collator('ja');

type Held = Pick<ProductEntry['product'], 'asset' | 'lots' | 'trades' | 'tradeSums'>;

/** 売り切ったものを除いた持ち分。数が合わないものは残し、評価額に入れていないことを伝える */
const lotsIn = (product: Held): readonly HeldLot[] =>
  heldLots(product).filter((lot) => !isEmptied(lot));

/** 空白だけの名前は、入れていないものとして扱う */
const holderOf = ({ holder }: Pick<Lot, 'holder'>): Holder => (holder?.trim() ? holder : null);
const isSame = (a: Holder, b: Holder): boolean => isSameHolder(a ?? undefined, b ?? undefined);

export const assetsIn = (entries: readonly ProductEntry[]): readonly ProductEntry[] =>
  entries.filter((entry) => isInUse(entry) && isAsset(entry));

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
const lotsOf = (product: Held, chosen: readonly Holder[]): readonly HeldLot[] => {
  const lots = lotsIn(product);
  return chosen.length === 0
    ? lots
    : lots.filter((lot) => chosen.some((holder) => isSame(holder, holderOf(lot))));
};

/** 選んだ人に絞っても、一覧に出るか。持ち分をまだ入れていないものは「みんな」に出し、売り切ったものは出さない */
export const hasLotOf = (product: Held, chosen: readonly Holder[]): boolean =>
  lotsOf(product, chosen).length > 0 || (chosen.length === 0 && (product.lots ?? []).length === 0);

export interface AssetRow {
  readonly entry: ProductEntry;
  /** 選んだ人の持ち分 */
  readonly lots: readonly HeldLot[];
  /** `lots` と同じ並び */
  readonly figures: readonly LotFigures[];
  readonly total: AssetTotal;
}

export interface AssetList {
  readonly rows: readonly AssetRow[];
  readonly total: AssetTotal;
  /** 評価額に使った値段のうち、いちばん古い日 */
  readonly oldest: CalendarDate | undefined;
}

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
 */
export function listAssets(
  entries: readonly ProductEntry[],
  chosen: readonly Holder[],
  today: CalendarDate,
  isHidden: boolean,
): AssetList {
  const found = assetsIn(entries)
    .filter(({ product }) => hasLotOf(product, chosen))
    .map((entry) => {
      const { product } = entry;
      const lots = lotsOf(product, chosen);
      const quote = latestQuote(product, today);
      const figures = lots.map((lot) => lotFigures(product, lot, quote?.price));
      return { row: { entry, lots, figures, total: assetTotal(figures) }, quote };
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
    oldest: used.sort().at(0),
  };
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

export interface AssetGroup {
  readonly name: string;
  /** 1 つも求められなければ undefined */
  readonly value: number | undefined;
  /** 評価額の合計に占める割合 */
  readonly share: number;
  /** 評価額に入っていない持ち分の数 */
  readonly unvalued: number;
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
  const groups = new Map<string, { name: string; figures: LotFigures[] }>();
  for (const { entry, lots, figures } of rows) {
    lots.forEach((lot, index) => {
      const name = groupName(way, entry.product.asset, lot, options);
      const group = groups.get(nameKey(name)) ?? { name, figures: [] };
      group.figures.push(...figures.slice(index, index + 1));
      groups.set(nameKey(name), group);
    });
  }
  return [...groups.values()]
    .map(({ name, figures }) => {
      const { value, unvalued } = assetTotal(figures);
      return { name, value, unvalued, share: total.value ? (value ?? 0) / total.value : 0 };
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

function groupName(
  way: AssetWay,
  asset: Asset | undefined,
  lot: Pick<Lot, 'holder' | 'account' | 'wrapper'>,
  options: readonly Holder[],
): string {
  const written = (text: string | undefined, none: string) => (text?.trim() ? oneLine(text) : none);
  switch (way) {
    case 'type':
      return typeName(asset);
    case 'holder': {
      const same = options.find((option) => isSame(option, holderOf(lot)));
      return written(same ?? lot.holder, '持ち主なし');
    }
    case 'account':
      return written(lot.account, isGold(asset) ? '保管場所なし' : '口座なし');
    case 'nisa':
      return isGold(asset) ? PHYSICAL_GOLD : nisaName(lot.wrapper);
    case 'region':
    case 'sector':
      return written(
        asset?.[way],
        isGold(asset) ? PHYSICAL_GOLD : way === 'region' ? '地域なし' : 'セクターなし',
      );
  }
}

function nisaName(wrapper: string | undefined): string {
  if (wrapper === undefined) return '区分なし';
  if (!isKnownWrapper(wrapper)) return oneLine(wrapper);
  return wrapper.startsWith('nisa') ? 'NISA' : 'NISA でない口座';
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

export interface StaleAsset {
  readonly entry: ProductEntry;
  /** 前の値段と、確かめてからの日数。まだ値段がなければ undefined */
  readonly last: { readonly quote: Quote; readonly days: number } | undefined;
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * 値段の更新が要るもの。値段がまだないもの、確かめてから長くたったものの順。
 * 絞り込みは効かせない。「見るだけ」のものと直せないものは、更新できないので入れない
 */
export const staleAssets = (
  state: Pick<LibraryState, 'entries' | 'vaults'>,
  today: CalendarDate,
  now: number,
): StaleAsset[] =>
  assetsIn(state.entries)
    .filter((entry) => entry.locked === null && vaultOf(state, entry)?.canChange !== false)
    // 数の分かる持ち分がなければ、値段を入れても評価額は出ない。エージェントの一覧とそろえる
    .filter(({ product }) => needsQuotes(product))
    .flatMap((entry): StaleAsset[] => {
      const quote = latestQuote(entry.product, today);
      if (!quote) return [{ entry, last: undefined }];
      if (!isStaleQuote(quote, now)) return [];
      const days = Math.max(0, Math.floor((now - quote.checkedAt) / DAY));
      return [{ entry, last: { quote, days } }];
    })
    .sort(
      (a, b) =>
        (a.last?.quote.checkedAt ?? 0) - (b.last?.quote.checkedAt ?? 0) ||
        JAPANESE.compare(a.entry.product.name, b.entry.product.name),
    );
