import { heldLot, isSameHolder, type Lot, type Product } from '@torisetsu/domain/library';
import { shownLot } from './assets.ts';

// 持ち分を 1 つに決める所。売買を足す道具と、積立を決める道具で同じ (docs/assets.md の「売買の記録」)

/** 渡されなかったものは、比べない。`lotId` があれば、それだけで選ぶ */
interface LotToChoose {
  readonly lotId?: string | undefined;
  readonly holder?: string | undefined;
  readonly account?: string | undefined;
  readonly wrapper?: string | undefined;
  readonly weight?: number | undefined;
}

/** 1 度に返す持ち分の数 */
const SHOWN_LOTS = 40;

/** 決まらなければ、書かずに候補を返す */
export function chooseLot(product: Product, input: LotToChoose) {
  const showLots = (lots: readonly Lot[]) =>
    lots.slice(0, SHOWN_LOTS).map((each) => shownLot(product, heldLot(product, each)));
  const lots = (product.lots ?? []).filter(isChosenBy(input));
  const [lot] = lots;
  if (!lot) return { status: 'missing-lot', lots: showLots(product.lots ?? []) } as const;
  if (lots.length > 1) return { status: 'ambiguous-lot', lots: showLots(lots) } as const;
  return { lot };
}

/** 渡された持ち主・口座・区分・重さの、どれにも合う持ち分 */
const isChosenBy =
  ({ lotId, holder, account, wrapper, weight }: LotToChoose) =>
  (lot: Lot): boolean =>
    lotId === undefined
      ? isSamePlace(holder, lot.holder) &&
        isSamePlace(account, lot.account) &&
        (wrapper === undefined || wrapper === lot.wrapper) &&
        (weight === undefined || weight === lot.weight)
      : lot.id === lotId;
const isSamePlace = (given: string | undefined, own: string | undefined): boolean =>
  given === undefined || (own !== undefined && isSameHolder(given, own));
