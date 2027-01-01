import { isGold, isMmf } from './asset.ts';
import { balanceKey, itemKey, listOfKey, type ListItem, LISTS, lotOfPlanKey } from './items.ts';
import type { Asset, Balance, Lot, Product, StockSplit, Trade } from './product.ts';
import { shortHash } from './short-hash.ts';
import { isSplitCopy } from './stock-split.ts';

// 持ち分・売買・分割は、合わせて 1 つの数になる。エージェントが書いた後に人が片方を直していたら、もう片方だけを
// 前に戻すと数が合わなくなる。それを見つけるために、人が最後に確かめた中身の印を、前の内容と一緒に残す
// (docs/assets.md の「前の内容に戻す」)

/** 前の内容が残っていない項目の代わり */
interface Lost {
  readonly lost?: string;
}

/** 人が最後に確かめた中身 */
export interface Confirmed {
  /** エージェントが変えて、まだ人が確かめていない項目 */
  readonly keys: readonly string[];
  readonly isWaiting: (key: string) => boolean;
  /** `keys` の項目の、前の値。残っていなければ `known` が false */
  readonly before: (key: string) => { readonly known: boolean; readonly value?: unknown };
}

/** 項目の順番が違っても同じ文にする。2 台のまとめで、順番が変わることがあるため */
function canonical(value: unknown): string {
  if (typeof value !== 'object' || value === null) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join()}]`;
  const fields = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${fields.map(([name, each]) => `${name}:${canonical(each)}`).join()}}`;
}
const sorted = (values: readonly unknown[]): string => values.map(canonical).sort().join();

/**
 * 比べるもの。当て終わったかと、比率で決まる数は、その日が来ると端末が書くので入れない。持ち分がないか外れている間に
 * 当て終わっていれば、戻しても分割が当たらず、前の数にならないので、違うものにする
 * @param lotIds 戻した後に、分割が当たっているはずの持ち分
 */
const splitFacts = (
  { id, on, from, to, done, lots = [] }: StockSplit,
  lotIds: readonly string[] = [],
) => ({
  ...{ id, on, from, to },
  lots: lots.filter(({ quantity }) => quantity !== undefined),
  missed: done ? lotIds.filter((lotId) => lots.every((lot) => lot.id !== lotId)).sort() : [],
});

const balanceFacts = ({ on, amount }: Balance) => ({ on, amount });

/**
 * 項目の、印を作る関数を返す。エージェントが何を書いても、前に戻しても変わらず、人が直すと変わる
 * @returns 組で見なくてよい項目には undefined
 */
export function createBasis(
  product: Product,
  confirmed: Confirmed,
): (key: string, value: unknown) => string | undefined {
  /** 残っていない前の値は、比べられないことが分かるように、名前だけを入れる */
  const confirmedList = (item: ListItem): readonly unknown[] => {
    const own: readonly { readonly id: string }[] = product[LISTS[item]] ?? [];
    const waiting = confirmed.keys.filter((key) => listOfKey(key) === item);
    return [
      ...own.filter(({ id }) => !confirmed.isWaiting(itemKey(item, id))),
      ...waiting.flatMap((key) => {
        const { known, value } = confirmed.before(key);
        return !known ? [{ lost: key }] : value === undefined ? [] : [value];
      }),
    ];
  };
  const listed = new Map<ListItem, readonly unknown[]>();
  const listOf = (item: ListItem): readonly unknown[] => {
    const known = listed.get(item) ?? confirmedList(item);
    listed.set(item, known);
    return known;
  };
  /** 持ち分ごとに売買が多いと重いので、1 度だけ作る */
  const made = new Map<string, string>();
  const once = (name: string, make: () => string): string => {
    const known = made.get(name) ?? shortHash(make());
    made.set(name, known);
    return known;
  };

  const splits = () => listOf('stockSplit') as readonly (StockSplit & Lost)[];

  const ofHoldings = (lotId: string | undefined): string => {
    const isOwn = (id: string) => lotId === undefined || id === lotId;
    const lots = listOf('lot') as readonly (Partial<Lot> & Lost)[];
    const trades = listOf('trade') as readonly (Trade & Lost)[];
    const { tradeSums = [], rounds = [] } = product;
    const lotIds = lotId === undefined ? lots.flatMap(({ id }) => id ?? []) : [lotId];
    return [
      lots.filter(({ id, lost }) => lost !== undefined || isOwn(id ?? '')),
      trades.filter((each) => each.lost !== undefined || (isOwn(each.lotId) && !isSplitCopy(each))),
      tradeSums.filter((sum) => isOwn(sum.lotId)),
      // 済んだ月だけ。持ち分と一緒に消えたものは戻せず、戻すと、済んだ積立をもう 1 度頼んでしまう
      rounds
        .filter(({ id }) => isOwn(id))
        .map(({ id, plan, reinvest }) => ({
          id,
          done: [plan, reinvest].map((track) => [track?.until ?? '', ...(track?.done ?? [])]),
        })),
      splits().map((split) => (split.lost === undefined ? splitFacts(split, lotIds) : split)),
    ]
      .map(sorted)
      .join('|');
  };
  // 精錬分割は、1 つの持ち分の本数を、2 つに分けて持つ。どの持ち分と分けたかは残らないので、金はまとめて見る
  const assetOf = (): Asset | undefined =>
    confirmed.isWaiting('asset')
      ? (confirmed.before('asset').value as Asset | undefined)
      : product.asset;
  const ofHolding = (lotId: string): string =>
    isGold(assetOf())
      ? once('*', () => ofHoldings(undefined))
      : once(lotId, () => ofHoldings(lotId));
  const ofDoneSplits = (): string =>
    sorted(splits().flatMap((split) => (split.done ? [splitFacts(split)] : [])));

  /** 払った額は、そのときの残高のもの。残高が違えば、合わなくなる */
  const ofBalances = (): string => {
    const waiting = confirmed.keys.filter((key) => key.startsWith('balance:'));
    const own = (product.balances ?? []).filter((each) => !waiting.includes(balanceKey(each)));
    const before = waiting.flatMap((key): readonly object[] => {
      const { known, value } = confirmed.before(key);
      return !known ? [{ lost: key }] : value === undefined ? [] : [balanceFacts(value as Balance)];
    });
    return sorted([...own.map(balanceFacts), ...before]);
  };

  return (key, value) => {
    if (key === 'asset') return isMmf(assetOf()) ? once(key, ofBalances) : undefined;
    const planned = lotOfPlanKey(key);
    if (planned !== undefined) return ofHolding(planned);
    const item = listOfKey(key);
    switch (item) {
      case 'lot':
        return ofHolding(key.slice(itemKey('lot', '').length));
      case 'trade':
        return ofHolding(((value ?? {}) as Partial<Trade>).lotId ?? '?');
      case 'stockSplit':
        return once('*', () => ofHoldings(undefined));
      case 'dividend':
        return once('dividend', ofDoneSplits);
      default:
        return undefined;
    }
  };
}
