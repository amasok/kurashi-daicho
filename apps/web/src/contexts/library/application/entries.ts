import {
  dollarProblem,
  accepts,
  addBenefit,
  addCareRecord,
  addCareTask,
  addDividendRecord,
  addEntry,
  addFill,
  addLot,
  addPurchase,
  addStock,
  addStockSplit,
  dateInJapan,
  markSplitBenefits,
  needsBenefitCheck,
  removeStockSplit,
  replaceStockSplit,
  type StockSplitInput,
  type StockSplitProblem,
  writtenDueSplits,
  addTrade,
  changeTargets,
  isLinkedTo,
  type AssetProblem,
  type AssetProfile,
  type Benefit,
  type BenefitInput,
  type BenefitProblem,
  type CalendarDate,
  type CareProblem,
  type CareRecord,
  currencyOf,
  type CareRecordInput,
  type CareTaskInput,
  type DatedPrice,
  type Deadline,
  type DividendPlan,
  type DividendProblem,
  type DividendRecord,
  type DividendRecordInput,
  type Fill,
  type FillInput,
  fillRounds,
  type HistoryEntry,
  isEqual,
  isUnsorted,
  itemKey,
  itemValue,
  keepStockGap,
  kindOf,
  type Lot,
  type LotInput,
  moveRounds,
  type PlanInput,
  type Round,
  type RoundProblem,
  setPlan,
  skipRound,
  parseProduct,
  type Payment,
  type Product,
  type Purchase,
  type PurchaseInput,
  type Balance,
  balanceKey,
  type BalanceProblem,
  removeBalance,
  setBalance,
  type Quote,
  quoteKey,
  removeBenefit,
  removeCareRecord,
  removeCareTask,
  removeDeadline,
  removeDividendRecord,
  removeFill,
  removeHistory,
  removeLot,
  removeNote,
  removePayment,
  removePurchase,
  removeShownQuote,
  removeStock,
  removeTrade,
  reopenRound,
  type EmptyRound,
  type Renewal,
  renewDeadline,
  replaceBenefit,
  replaceCareRecord,
  replaceCareTask,
  replaceDividendRecord,
  replaceEntry,
  replaceHistory,
  replaceFill,
  replaceLot,
  replacePurchase,
  replaceStock,
  replaceTrade,
  setDividends,
  setShownQuote,
  sameContent,
  type NewerProduct,
  type UndoProblem,
  sortForeign,
  type ForeignType,
  splitLot,
  type SplitPlan,
  type Stock,
  type StockGap,
  type StockInput,
  type StockProblem,
  type Trade,
  type TradeInput,
  type TradeProblem,
  undoSplit,
  unitKey,
  withHighDividend,
  nameWarranty,
  warrantyOf,
  type WarrantyNames,
  type WarrantyTerms,
  withNotice,
  withWarrantyIds,
  withProfile,
  withRate,
  withVehicle,
  withVehicleNumbers,
  documentsInUse,
  linksOf,
} from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
import { type SeenCare, seenCare } from './care-input.ts';
import { type SeenDividends, seenDividends } from './dividend-input.ts';
import { type AskedDate, askedDates, type SeenPlan, seenPlan } from './plan-input.ts';
import { type SeenStockSplits, seenStockSplits } from './stock-split-input.ts';
import { type SeenTrades, seenTrades } from './trade-input.ts';
import { type LinkedPayment, renewalPayment } from './entry-input.ts';
import { type SeenFuel, seenFuel } from './fuel-input.ts';
import type { WriteProblem } from './state.ts';
import {
  type SeenPurchases,
  seenPurchases,
  type SeenStocks,
  seenStocks,
  stockOn,
} from './supply-input.ts';
import { type SeenVehicle, seenVehicle, type VehicleInputs } from './vehicle-input.ts';

type Item =
  | 'deadline'
  | 'payment'
  | 'history'
  | 'warranty'
  | 'purchase'
  | 'stock'
  | 'careLog'
  | 'fuel'
  | 'lot'
  | 'trade'
  | 'dividendLog'
  | 'benefit';
type Result = Promise<WriteProblem | null>;

/** 見せていたものが、そのまま残っているか。ほかで変わっていたら、上書きしない */
const isSeen = (product: Product, item: Item, seen: { readonly id: string }): boolean =>
  isEqual(itemValue(product, itemKey(item, seen.id)).value, seen);

const isTaken = (product: Product, item: Item, id: string): boolean =>
  itemValue(product, itemKey(item, id)).value !== undefined;

/** メンテの断り方を、画面の文に合わせる */
const careResult = (changed: Product | CareProblem): Product | WriteProblem =>
  changed === 'too-many' ? 'too-many-care' : changed === 'too-old' ? 'too-old-care' : changed;

/** 家にある量の断り方を、画面の文に合わせる */
const stockResult = (changed: Product | StockProblem): Product | WriteProblem =>
  changed === 'too-old' ? 'too-old-stock' : changed;

/** 資産の断り方を、画面の文に合わせる */
const assetResult = (
  changed: Product | AssetProblem | TradeProblem | RoundProblem,
): Product | WriteProblem =>
  changed === 'too-many' ? 'too-many-lots' : changed === 'too-old' ? 'too-old-quote' : changed;

const balanceResult = (changed: Product | BalanceProblem): Product | WriteProblem =>
  changed === 'too-old' ? 'too-old-balance' : changed;

const SPLIT_PROBLEMS = {
  exists: 'split-exists',
  'too-close': 'split-close',
  'too-many': 'too-many-splits',
  'not-enough': 'split-not-enough',
  'in-folded': 'split-in-folded',
} as const satisfies Partial<Record<StockSplitProblem, WriteProblem>>;
/** 株式分割の断り方を、画面の文に合わせる */
export const stockSplitProblem = (problem: StockSplitProblem): WriteProblem =>
  problem in SPLIT_PROBLEMS
    ? SPLIT_PROBLEMS[problem as keyof typeof SPLIT_PROBLEMS]
    : (problem as Exclude<StockSplitProblem, keyof typeof SPLIT_PROBLEMS>);

/** 配当の断り方を、画面の文に合わせる */
const dividendResult = (changed: Product | DividendProblem): Product | WriteProblem =>
  changed === 'too-many'
    ? 'too-many-dividends'
    : changed === 'too-old'
      ? 'too-old-dividend'
      : changed;

/** 優待の断り方を、画面の文に合わせる */
const benefitResult = (changed: Product | BenefitProblem): Product | WriteProblem =>
  changed === 'too-many' ? 'too-many-benefits' : changed;

/** 期限・支払い・更新と金額の記録・買った記録・家にある量・メンテ・給油・車両情報・資産の持ち分と売買と値段と配当と株主優待を、1 つずつ変える。種類に合わないものは、画面が渡しても断る */
export function createEntries({
  amend: put,
  now,
  shown: shownOf = (_id, product) => product,
}: {
  /** いま端末にある記録を変えて、送信待ちに置く */
  readonly amend: (
    productId: string,
    decide: (product: Product) => Product | WriteProblem,
  ) => Result;
  readonly now: () => number;
  /** 値段の記録を合わせた、画面に見せている形。渡さなければ、記録のまま */
  readonly shown?: (productId: string, product: Product) => Product;
}) {
  /** 読めない形になるものは、送る前に断る。送ると、どの端末でも記録ごと開けなくなる */
  const amended = (
    productId: string,
    product: Product,
    decide: (product: Product) => Product | WriteProblem,
  ): Product | WriteProblem => {
    // 効力が出る日が来た株式分割は、見せているものと同じに、先に当てる
    const due = writtenDueSplits(product, shownOf(productId, product), dateInJapan(now()));
    const decided = decide(due);
    if (typeof decided === 'string') return decided;
    const problem = dollarProblem(decided, product);
    if (problem) return problem === 'dollar-kind' ? 'invalid' : problem;
    return parseProduct(JSON.stringify(decided)).status === 'editable' ? decided : 'invalid';
  };
  const amend: typeof put = (productId, decide) =>
    put(productId, (product) => amended(productId, product, decide));

  /** 見せていたものから変わっていなければ変える */
  const change = (
    productId: string,
    item: Item,
    seen: { readonly id: string },
    decide: (product: Product) => Product | WriteProblem,
  ): Result =>
    amend(productId, (product) => (isSeen(product, item, seen) ? decide(product) : 'changed'));

  /** 見せていた、やることとその記録から変わっていなければ変える */
  const changeCare = (
    productId: string,
    seen: SeenCare,
    decide: (product: Product) => Product | CareProblem,
  ): Result =>
    amend(productId, (product) =>
      isEqual(seenCare(product, seen.task.id), seen) ? careResult(decide(product)) : 'changed',
    );

  const changeQuote = (
    productId: string,
    seen: Quote,
    decide: (product: Product, shown: Product) => Product | WriteProblem,
  ): Result =>
    amend(productId, (product) => {
      const shown = shownOf(productId, product);
      return isEqual(itemValue(shown, quoteKey(seen)).value, seen)
        ? decide(product, shown)
        : 'changed';
    });

  /** 見せていた残高から変わっていなければ変える */
  const changeBalance = (
    productId: string,
    seen: Balance,
    decide: (product: Product) => Product | WriteProblem,
  ): Result =>
    amend(productId, (product) =>
      isEqual(itemValue(product, balanceKey(seen)).value, seen) ? decide(product) : 'changed',
    );

  /** 打っている間に、ほかの端末で口座の通貨が替わっていれば、円の数をドルとして入れない */
  const enterBalance = (
    product: Product,
    balance: Pick<Balance, 'on' | 'amount'>,
    currency: Currency,
    before?: CalendarDate,
  ): Product | WriteProblem =>
    currencyOf(product.asset) === currency
      ? balanceResult(setBalance(product, balance, now(), before))
      : 'changed';

  /** 見せていた、値段を待っている日から変わっていなければ変える */
  const changeAsked = (
    productId: string,
    seen: AskedDate,
    today: CalendarDate,
    decide: (product: Product) => Product | WriteProblem,
  ): Result =>
    amend(productId, (product) =>
      isEqual(
        askedDates(product, today).find(({ on }) => on === seen.on),
        seen,
      )
        ? decide(product)
        : 'changed',
    );

  /** 見せていた、分割・持ち分・売買から変わっていなければ変える */
  const changeSplits = (
    productId: string,
    seen: SeenStockSplits,
    decide: (
      product: Product,
      written: Parameters<typeof addStockSplit>[2],
    ) => Product | StockSplitProblem,
  ): Result =>
    amend(productId, (product) => {
      if (!isEqual(seenStockSplits(product), seen)) return 'changed';
      const shown = shownOf(productId, product);
      const changed = decide(product, { today: dateInJapan(now()), now: now(), shown });
      return typeof changed === 'string' ? stockSplitProblem(changed) : changed;
    });

  return {
    /**
     * エージェントが変えたものを、前の内容に戻す。戻した後の内容を見せてから変わっていれば、見直してもらう
     * @param seen 見せていた記録
     * @param decide 戻した記録を作る。開いた画面だけが使うので、渡してもらう
     */
    undo: (
      productId: string,
      seen: Product | NewerProduct,
      decide: (product: Product, shown: Product, now: number) => Product | UndoProblem,
    ): Result =>
      put(productId, (product) => {
        if (!sameContent(shownOf(productId, product), seen as Product)) return 'changed';
        return amended(productId, product, (due) => {
          const found = decide(due, shownOf(productId, due), now());
          if (typeof found !== 'string') return found;
          return found === 'too-large' ? found : 'not-undone';
        });
      }),

    addDeadline: (productId: string, deadline: Deadline): Result =>
      amend(productId, (product) =>
        isTaken(product, 'deadline', deadline.id)
          ? 'changed'
          : addEntry(product, 'deadline', deadline, now()),
      ),

    editDeadline: (productId: string, seen: Deadline, deadline: Deadline): Result =>
      change(productId, 'deadline', seen, (product) =>
        replaceEntry(product, 'deadline', deadline, now()),
      ),

    removeDeadline: (productId: string, seen: Deadline): Result =>
      change(productId, 'deadline', seen, (product) => removeDeadline(product, seen.id, now())),

    /** @param notice undefined なら、初めの値に戻す */
    setNotice: (
      productId: string,
      item: 'deadline' | 'warranty',
      seen: { readonly id: string },
      notice: readonly number[] | undefined,
    ): Result =>
      change(productId, item, seen, (product) =>
        withNotice(product, { item, id: seen.id }, notice, now()),
      ),

    /**
     * 保証の、名前・メーカー・型番と、対象になるもの・連絡先だけを変える。期限は変えない。
     * 対象になるものと連絡先は、渡さなければ変えず、undefined を渡すとなくす
     */
    nameWarranties: (
      productId: string,
      named: readonly {
        readonly seen: { readonly id: string };
        readonly names: WarrantyNames & WarrantyTerms;
      }[],
    ): Result =>
      amend(productId, (product) =>
        named.every(({ seen }) => isSeen(product, 'warranty', seen))
          ? named.reduce(
              (before, { seen, names }) => nameWarranty(before, seen.id, names, now()),
              product,
            )
          : 'changed',
      ),

    /**
     * 書類とリンクを、保証に結び付けるか、外す
     * @param moves 変えるものだけ。`from` は、見せていた保証。ほかで変わっていたら断る
     */
    linkWarranties: (
      productId: string,
      moves: readonly {
        readonly id: string;
        readonly from: string | undefined;
        readonly to: string | undefined;
      }[],
    ): Result =>
      amend(productId, (product) => {
        const items = [...documentsInUse(product), ...linksOf(product)];
        const isSame = moves.every(({ id, from, to }) => {
          const item = items.find((each) => each.id === id);
          return (
            item !== undefined &&
            warrantyOf(product, item)?.id === from &&
            warrantyOf(product, { warrantyId: to })?.id === to
          );
        });
        if (!isSame) return 'changed';
        return withWarrantyIds(product, new Map(moves.map(({ id, to }) => [id, to])), now());
      }),

    /**
     * 「更新した」。次の日付に替えて、記録を 1 つ足す
     * @param shown 見せていた、一緒に払う支払い。変わっていたら断る。前の金額で、値上げを打ち消すため
     */
    renew: (
      productId: string,
      seen: Deadline,
      renewal: Renewal,
      {
        linked,
        today,
      }: { readonly linked: LinkedPayment | undefined; readonly today: CalendarDate },
    ): Result =>
      change(productId, 'deadline', seen, (product) => {
        if (!isEqual(renewalPayment(product, seen.id, today), linked)) return 'changed';
        if (isTaken(product, 'history', renewal.id)) return 'changed';
        const renewed = renewDeadline(product, withinKind(product, renewal), now());
        return renewed === 'not-renewable' ? 'changed' : renewed;
      }),

    /** @param price はじめの金額 */
    addPayment: (productId: string, payment: Payment, price: HistoryEntry): Result =>
      amend(productId, (product) => {
        if (!accepts(kindOf(product), 'payments')) return 'invalid';
        if (isTaken(product, 'payment', payment.id)) return 'changed';
        const added = addEntry(product, 'payment', payment, now());
        return typeof added === 'string' ? added : addEntry(added, 'history', price, now());
      }),

    editPayment: (productId: string, seen: Payment, payment: Payment): Result =>
      change(productId, 'payment', seen, (product) =>
        accepts(kindOf(product), 'payments')
          ? replaceEntry(product, 'payment', payment, now())
          : 'invalid',
      ),

    removePayment: (productId: string, seen: Payment): Result =>
      change(productId, 'payment', seen, (product) => removePayment(product, seen.id, now())),

    /** 金額が変わった。前の金額は消さない */
    addPrice: (productId: string, seen: Payment, price: HistoryEntry): Result =>
      change(productId, 'payment', seen, (product) => {
        if (!accepts(kindOf(product), 'payments')) return 'invalid';
        return isTaken(product, 'history', price.id)
          ? 'changed'
          : addEntry(product, 'history', price, now());
      }),

    editHistory: (productId: string, seen: HistoryEntry, entry: HistoryEntry): Result =>
      change(productId, 'history', seen, (product) =>
        replaceHistory(product, withinKind(product, entry, seen), now()),
      ),

    /** なくなった対象を外す。付いている対象を選び直すのは、編集の画面で行う */
    removeTarget: (productId: string, targetId: string): Result =>
      amend(productId, (product) => {
        if (!isLinkedTo(product, targetId)) return 'changed';
        const changed = changeTargets(product, { remove: [targetId] }, now());
        return typeof changed === 'string' ? 'invalid' : changed;
      }),

    /** 「人」に、前の画面で入れたメモを消す */
    removeNote: (productId: string, seen: string): Result =>
      amend(productId, (product) =>
        product.note === seen ? removeNote(product, now()) : 'changed',
      ),

    removeHistory: (productId: string, seen: HistoryEntry): Result =>
      change(productId, 'history', seen, (product) => removeHistory(product, seen.id, now())),

    /**
     * 「買った」。記録を 1 つ足す
     * @param seen 見せていた、買った記録・標準の量・家にある量。変わっていたら断る。2 つのタブで
     * 押しても、1 回分にするため
     * @param after 同じ日に数えた量に、この分が入っていなければ、足した後の量。1 回で保存する
     */
    addPurchase: (
      productId: string,
      seen: SeenPurchases,
      purchase: PurchaseInput,
      after?: StockInput,
    ): Result =>
      amend(productId, (product) => {
        if (!isEqual(seenPurchases(product), seen)) return 'changed';
        const added = addPurchase(product, purchase, now());
        return typeof added === 'string' || !after
          ? added
          : stockResult(replaceStock(added, after, now()));
      }),

    editPurchase: (productId: string, seen: Purchase, purchase: PurchaseInput): Result =>
      change(productId, 'purchase', seen, (product) => replacePurchase(product, purchase, now())),

    removePurchase: (productId: string, seen: Purchase): Result =>
      change(productId, 'purchase', seen, (product) => removePurchase(product, seen.id, now())),

    /**
     * 家にある量を数えた。その日に使う記録が、もう同じ量と単位なら、書かない。足すと、「このままにする」を
     * 選んだ抜けを、また聞くことになるため
     */
    addStock: (productId: string, seen: SeenStocks, stock: StockInput): Result =>
      amend(productId, (product) => {
        if (!isEqual(seenStocks(product), seen)) return 'changed';
        const { unit = product.standard?.unit } = stock;
        const counted = stockOn(product, stock.on);
        return counted?.quantity === stock.quantity && unitKey(counted) === unitKey({ unit })
          ? product
          : stockResult(addStock(product, stock, now()));
      }),

    editStock: (productId: string, seen: Stock, stock: StockInput): Result =>
      change(productId, 'stock', seen, (product) =>
        stockResult(replaceStock(product, stock, now())),
      ),

    removeStock: (productId: string, seen: Stock): Result =>
      change(productId, 'stock', seen, (product) => removeStock(product, seen.id, now())),

    /** 買った記録が抜けているかもしれないのを、このままにする */
    keepStockGap: (productId: string, seen: StockGap, today: CalendarDate): Result =>
      amend(productId, (product) => stockResult(keepStockGap(product, seen, today, now()))),

    /** @param last 前にやった日。分からなければ渡さない */
    addCareTask: (productId: string, task: CareTaskInput, last?: CareRecordInput): Result =>
      amend(productId, (product) => {
        const added = addCareTask(product, task, now());
        return careResult(
          typeof added === 'string' || !last ? added : addCareRecord(added, last, now()),
        );
      }),

    editCareTask: (productId: string, seen: SeenCare, task: CareTaskInput): Result =>
      changeCare(productId, seen, (product) => replaceCareTask(product, task, now())),

    /** やった記録も一緒に消える */
    removeCareTask: (productId: string, seen: SeenCare): Result =>
      changeCare(productId, seen, (product) => removeCareTask(product, seen.task.id, now())),

    /** 「やった」。見せていた記録から変わっていたら断る。2 つのタブで押しても、1 回分にするため */
    addCareRecord: (productId: string, seen: SeenCare, record: CareRecordInput): Result =>
      changeCare(productId, seen, (product) => addCareRecord(product, record, now())),

    editCareRecord: (productId: string, seen: CareRecord, record: CareRecordInput): Result =>
      change(productId, 'careLog', seen, (product) =>
        careResult(replaceCareRecord(product, record, now())),
      ),

    removeCareRecord: (productId: string, seen: CareRecord): Result =>
      change(productId, 'careLog', seen, (product) => removeCareRecord(product, seen.id, now())),

    /**
     * 「給油した」。見せていた給油から変わっていたら断る。2 つのタブで押しても、1 回分にするため
     * @returns 記録できたら、並びに入ったか (`listed`)、古いので、すぐ年ごとの合計に入ったか (`folded`)
     */
    addFill: async (
      productId: string,
      seen: SeenFuel,
      fill: FillInput,
    ): Promise<WriteProblem | 'listed' | 'folded'> => {
      const added = { isListed: true };
      const problem = await amend(productId, (product) => {
        if (!isEqual(seenFuel(product), seen)) return 'changed';
        const changed = addFill(product, fill, now());
        if (typeof changed !== 'string') {
          added.isListed = (changed.fuel ?? []).some(({ id }) => id === fill.id);
        }
        return changed;
      });
      return problem ?? (added.isListed ? 'listed' : 'folded');
    },

    editFill: (productId: string, seen: Fill, fill: FillInput): Result =>
      change(productId, 'fuel', seen, (product) => replaceFill(product, fill, now())),

    removeFill: (productId: string, seen: Fill): Result =>
      change(productId, 'fuel', seen, (product) => removeFill(product, seen.id, now())),

    addLot: (productId: string, lot: LotInput): Result =>
      amend(productId, (product) => assetResult(addLot(product, lot, now()))),

    editLot: (productId: string, seen: Lot, lot: LotInput): Result =>
      change(productId, 'lot', seen, (product) => assetResult(replaceLot(product, lot, now()))),

    removeLot: (productId: string, seen: Lot): Result =>
      change(productId, 'lot', seen, (product) => removeLot(product, seen.id, now())),

    /** 精錬分割。元の本数を減らすことと、分割した分を足すことを、1 回で保存する */
    splitLot: (productId: string, seen: Lot, plan: SplitPlan): Result =>
      change(productId, 'lot', seen, (product) => assetResult(splitLot(product, plan, now()))),

    undoSplit: (productId: string, seen: Lot): Result =>
      change(productId, 'lot', seen, (product) => assetResult(undoSplit(product, seen.id, now()))),

    /** 売買を足す。見せていた持ち分と売買から変わっていたら断る。2 つのタブで押しても、1 回分にするため */
    addTrade: (productId: string, seen: SeenTrades, trade: TradeInput): Result =>
      amend(productId, (product) =>
        isEqual(seenTrades(product, seen.lot.id), seen)
          ? assetResult(addTrade(product, trade, now()))
          : 'changed',
      ),

    editTrade: (productId: string, seen: Trade, trade: TradeInput): Result =>
      change(productId, 'trade', seen, (product) =>
        assetResult(replaceTrade(product, trade, now())),
      ),

    removeTrade: (productId: string, seen: Trade): Result =>
      change(productId, 'trade', seen, (product) =>
        assetResult(removeTrade(product, seen.id, now())),
      ),

    /** 株式分割か併合を入れる。見せていた数から変わっていたら断る */
    addStockSplit: (productId: string, seen: SeenStockSplits, split: StockSplitInput): Result =>
      changeSplits(productId, seen, (product, written) => addStockSplit(product, split, written)),

    editStockSplit: (
      productId: string,
      seen: SeenStockSplits,
      splitId: string,
      split: StockSplitInput,
    ): Result =>
      changeSplits(productId, seen, (product, written) =>
        replaceStockSplit(product, splitId, split, written),
      ),

    removeStockSplit: (productId: string, seen: SeenStockSplits, splitId: string): Result =>
      changeSplits(productId, seen, (product, written) =>
        removeStockSplit(product, splitId, written),
      ),

    /** 分割の後の、株主優待の条件を確かめた */
    markSplitBenefits: (productId: string): Result =>
      amend(productId, (product) =>
        needsBenefitCheck(product) ? markSplitBenefits(product, now()) : 'changed',
      ),

    /** 積立と再投資を決める。値段を待っている間に変わっていたら断る */
    setPlan: (productId: string, seen: SeenPlan, plan: PlanInput): Result =>
      amend(productId, (product) =>
        isEqual(seenPlan(product, seen.lot.id), seen)
          ? setPlan(product, seen.lot.id, plan, now())
          : 'changed',
      ),

    /** 積立と再投資の、1 日分の値段。待っている全員の分を、買い増しとして記録する */
    fillRounds: (
      productId: string,
      seen: AskedDate,
      answer: DatedPrice,
      today: CalendarDate,
    ): Result =>
      changeAsked(productId, seen, today, (product) => {
        const filled = fillRounds(product, [answer], today, now());
        if ('problem' in filled) return assetResult(filled.problem);
        // 計算できない分だけなら、何も変わらない
        return filled.product === product ? 'invalid' : filled.product;
      }),

    /** 約定の日を、人が決める */
    moveRounds: (
      productId: string,
      seen: AskedDate,
      on: CalendarDate,
      today: CalendarDate,
    ): Result =>
      changeAsked(productId, seen, today, (product) => moveRounds(product, seen.rounds, on, now())),

    /** 買われなかった 1 か月分を、飛ばす */
    skipRound: (productId: string, seen: AskedDate, round: Round, today: CalendarDate): Result =>
      changeAsked(productId, seen, today, (product) => skipRound(product, round, now())),

    /** エージェントが買い増しを足さずに済ませた再投資を、もう一度頼む */
    reopenRound: (productId: string, round: Pick<EmptyRound, 'lotId' | 'month'>): Result =>
      amend(productId, (product) => reopenRound(product, round, now())),

    /** 値段を入れる。同じ日のものがあれば、置き換える */
    addQuote: (productId: string, quote: Pick<Quote, 'on' | 'price'>): Result =>
      amend(productId, (product) => {
        const shown = shownOf(productId, product);
        return assetResult(setShownQuote(product, shown, { ...quote, checkedAt: now() }, now()));
      }),

    editQuote: (productId: string, seen: Quote, quote: Pick<Quote, 'on' | 'price'>): Result =>
      changeQuote(productId, seen, (product, shown) =>
        assetResult(setShownQuote(product, shown, { ...quote, checkedAt: now() }, now(), seen.on)),
      ),

    removeQuote: (productId: string, seen: Quote): Result =>
      changeQuote(productId, seen, (product, shown) =>
        removeShownQuote(product, shown, seen.on, now()),
      ),

    /** 現金・預金の残高を入れる。同じ日のものがあれば、置き換える */
    addBalance: (
      productId: string,
      balance: Pick<Balance, 'on' | 'amount'>,
      currency: Currency,
    ): Result => amend(productId, (product) => enterBalance(product, balance, currency)),

    editBalance: (
      productId: string,
      seen: Balance,
      balance: Pick<Balance, 'on' | 'amount'>,
      currency: Currency,
    ): Result =>
      changeBalance(productId, seen, (product) =>
        enterBalance(product, balance, currency, seen.on),
      ),

    removeBalance: (productId: string, seen: Balance): Result =>
      changeBalance(productId, seen, (product) => removeBalance(product, seen.on, now())),

    /** 変動金利の債券の、新しい利率。同じ利率でも、確かめたことになる */
    setBondRate: (productId: string, seen: number, rate: number): Result =>
      amend(productId, (product) =>
        product.asset?.bond?.rate === seen
          ? assetResult(withRate(product, rate, now()))
          : 'changed',
      ),

    /** 前からの「海外株・ETF」を、どちらかにする。もう選んであれば断る */
    sortForeign: (productId: string, type: ForeignType): Result =>
      amend(productId, (product) =>
        isUnsorted(product.asset) ? assetResult(sortForeign(product, type, now())) : 'changed',
      ),

    /** @param profile 空の文なら、なくす */
    editProfile: (
      productId: string,
      seen: AssetProfile | undefined,
      profile: AssetProfile,
    ): Result =>
      amend(productId, (product) =>
        isEqual(product.asset?.profile, seen) ? withProfile(product, profile, now()) : 'changed',
      ),

    /** 1 年分の配当の予定と、配当性向を、まとめて入れ替える */
    setDividends: (productId: string, seen: SeenDividends, plan: DividendPlan): Result =>
      amend(productId, (product) =>
        isEqual(seenDividends(product), seen)
          ? dividendResult(setDividends(product, plan, now()))
          : 'changed',
      ),

    addDividendRecord: (productId: string, record: DividendRecordInput): Result =>
      amend(productId, (product) => dividendResult(addDividendRecord(product, record, now()))),

    editDividendRecord: (
      productId: string,
      seen: DividendRecord,
      record: DividendRecordInput,
    ): Result =>
      change(productId, 'dividendLog', seen, (product) =>
        dividendResult(replaceDividendRecord(product, record, now())),
      ),

    removeDividendRecord: (productId: string, seen: DividendRecord): Result =>
      change(productId, 'dividendLog', seen, (product) =>
        removeDividendRecord(product, seen.id, now()),
      ),

    /** 高配当の印。もうそうなっていれば、書かない */
    setHighDividend: (productId: string, isHigh: boolean): Result =>
      amend(productId, (product) => withHighDividend(product, isHigh, now())),

    addBenefit: (productId: string, benefit: BenefitInput): Result =>
      amend(productId, (product) => benefitResult(addBenefit(product, benefit, now()))),

    editBenefit: (productId: string, seen: Benefit, benefit: BenefitInput): Result =>
      change(productId, 'benefit', seen, (product) =>
        benefitResult(replaceBenefit(product, benefit, now())),
      ),

    removeBenefit: (productId: string, seen: Benefit): Result =>
      change(productId, 'benefit', seen, (product) => removeBenefit(product, seen.id, now())),

    editVehicle: (productId: string, seen: SeenVehicle, input: VehicleInputs): Result =>
      amend(productId, (product) => {
        if (!isEqual(seenVehicle(product), seen)) return 'changed';
        const changed = withVehicle(product, input.vehicle, now());
        return typeof changed === 'string'
          ? changed
          : withVehicleNumbers(changed, input.numbers, now());
      }),
  };
}

/** 「人」には、更新のメモも金額も入れない。前の画面で入ったものは、直しても残す */
function withinKind<T extends Partial<HistoryEntry>>(
  product: Product,
  entry: T,
  seen: Partial<HistoryEntry> = {},
): T {
  const kind = kindOf(product);
  const refused = [
    ...(accepts(kind, 'note') ? [] : ['note']),
    ...(accepts(kind, 'payments') ? [] : ['amount', 'currency', 'paymentId', 'every']),
  ];
  return Object.fromEntries([
    ...Object.entries(entry).filter(([name]) => !refused.includes(name)),
    ...Object.entries(seen).filter(([name]) => refused.includes(name)),
  ]) as unknown as T;
}
