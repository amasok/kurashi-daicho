import {
  changesToCheck,
  hasUnit,
  isSmallBefore,
  type ItemChange,
  keepsBasis,
  unitOf,
} from './agent-before.ts';
import { goneRounds, markItemChecked } from './agent-mark.ts';
import { perOf } from './asset.ts';
import { addLot, canChangeCurrency, canChangeType, withAsset } from './asset-record.ts';
import { setBalance } from './balance.ts';
import { addBenefit } from './benefit-record.ts';
import { addCareRecord, addCareTask } from './care.ts';
import { hasUnits, isCheapCoin } from './coin.ts';
import { currencyOf, dollarProblem, isKnownFormat, withFormat } from './currency.ts';
import { addDividendRecord, isPayoutRatio, setDividends } from './dividend-record.ts';
import { settled } from './documents.ts';
import { isPersonTarget } from './contract-target.ts';
import { addEntry, without } from './entries.ts';
import { isEqual } from './equal.ts';
import { addFill } from './fuel.ts';
import { hidesShown } from './history.ts';
import {
  changedItems,
  factsOf,
  isRoutineKey,
  itemKey,
  itemValue,
  type ListItem,
  listOfKey,
  LISTS,
  lotOfPlanKey,
  MANUAL_ITEM,
  SINGLE_FIELDS,
  type SingleField,
} from './items.ts';
import { accepts, kindOf } from './kinds.ts';
import { checkLink } from './links.ts';
import { isYieldRate } from './mmf.ts';
import { isPaidYen } from './mmf-record.ts';
import { removeShownQuote, setShownQuote } from './price-sheet.ts';
import {
  type ContractTarget,
  type Asset,
  type Balance,
  type Deadline,
  type Dividend,
  type HistoryEntry,
  type Lot,
  MAX_LINKS,
  MAX_TARGETS,
  MAX_PROFILE_LENGTH,
  MAX_TERMS,
  MAX_WARRANTIES,
  type NewerProduct,
  parseProduct,
  type Payment,
  type Product,
  type Quote,
  type Schedule,
  type StockSplit,
  type Trade,
} from './product.ts';
import { addPurchase, withStandard } from './purchases.ts';
import { sized } from './record-input.ts';
import { distributionOf, isMonthDay, isPlanAmount } from './round.ts';
import { withFittedAgain } from './round-record.ts';
import { isSplitCopy } from './stock-split.ts';
import { addStockSplit, withDividendsBack, withShownPrice } from './stock-split-record.ts';
import { addStock } from './stocks.ts';
import { addTrade, tradeLimitOf } from './trade-record.ts';
import { withVehicle } from './vehicle.ts';

// エージェントが変えた項目を、前の内容に戻す (docs/assets.md の「前の内容に戻す」)。前の内容は、共有の保管庫のほかの
// 人が細工できるので、`changesToCheck` が読めたものだけを使い、人が入れたときと同じ確かめを通す

/** 戻せないわけ */
export type UndoProblem =
  /** 前の内容が、大きくて残せなかった */
  | 'lost'
  /** 前の版が書いたので、前の内容が残っていない */
  | 'unknown'
  /** この版で読めない項目 */
  | 'unreadable'
  /** 説明書。もう書類になっているので、書類の側で直す */
  | 'manual'
  /** エージェントが書く前と、持ち分・売買・分割・残高が変わっている */
  | 'moved'
  /** いまの種類か通貨で入れた、数や値段がある */
  | 'unit'
  /** ほかの項目が、戻す項目につながっている */
  | 'linked'
  /** 持っている数より多く売ったことになる */
  | 'short'
  /** 入力の決まりに合わない */
  | 'invalid'
  | 'too-large'
  /** 1 回だけのリマインダーの、過ぎた日時 */
  | 'past'
  /** 1 度に戻す数を超えた */
  | 'rest';

/** 一緒に戻す組。片方だけを戻すと、意味が変わるもの */
export interface UndoGroup {
  readonly changes: readonly ItemChange[];
  /** 中身を見るだけで分かる、戻せないわけ。なければ、`undone` で確かめる */
  readonly problem?: UndoProblem;
}

type AnyProduct = Product | NewerProduct;
type Fields = Readonly<Record<string, unknown>>;
const fieldsOf = (value: unknown): Fields => (value ?? {}) as Fields;

/** リマインダーの予定を戻す。回の計算は `reminder` にあるので、`restoredSchedule` を渡してもらう */
export type RestoreSchedule = (before: Schedule, now: number) => Schedule | 'invalid' | 'past';
const NO_SCHEDULE: RestoreSchedule = () => 'invalid';

/** 戻すことを出してよい記録か。足されたばかりなら、記録ごと消せばよい */
const isUndoable = (product: AnyProduct): product is Product =>
  isKnownFormat(product) && product.disposedOn === undefined && product.deletedAt === undefined;

/** 確かめてもらう項目を、一緒に戻す組に分ける。戻すことを出さない記録なら空 */
export function undoGroups(product: AnyProduct): readonly UndoGroup[] {
  if (!isUndoable(product)) return [];
  const { changes, isNew } = changesToCheck(product);
  if (isNew) return [];
  const isKept = keepsBasis(product);
  return grouped(changes).map((group) => {
    const problem = group.map((change) => staticProblem(change, isKept)).find(Boolean);
    return { changes: group, ...(problem && { problem }) };
  });
}

function staticProblem(
  { key, status, before, now }: ItemChange,
  isKept: (key: string) => boolean,
): UndoProblem | undefined {
  if (status === 'lost' || status === 'unknown' || status === 'unreadable') return status;
  if (status === 'same') return undefined;
  if (key === MANUAL_ITEM) return 'manual';
  // エージェントが書いたものなら、いつも収まっている
  if (before !== undefined && !isSmallBefore(before)) return 'lost';
  // 銘柄のことで、残高と合わせて見るのは、MMF に払った額だけ
  const isApart = key === 'asset' && isEqual(fieldsOf(before)['paid'], fieldsOf(now)['paid']);
  return isApart || isKept(key) ? undefined : 'moved';
}

function grouped(changes: readonly ItemChange[]): ItemChange[][] {
  const tags = tagger(changes);
  const groupOf = new Map<string, ItemChange[]>();
  let groups: ItemChange[][] = [];
  for (const change of changes) {
    const own = [change.key, ...tags(change)];
    const joined = [...new Set(own.flatMap((tag) => groupOf.get(tag) ?? []))];
    const old = new Set(own.map((tag) => groupOf.get(tag)).filter((each) => each !== undefined));
    const group = [...joined, change];
    for (const [tag, each] of groupOf) if (old.has(each)) groupOf.set(tag, group);
    for (const tag of own) groupOf.set(tag, group);
    groups = [...groups.filter((each) => !old.has(each)), group];
  }
  return groups;
}

/** 同じ印の付いた項目を、一緒に戻す */
function tagger(changes: readonly ItemChange[]): (change: ItemChange) => readonly string[] {
  const byKey = new Map(changes.map((change) => [change.key, change]));
  const has = (key: string) => byKey.has(key);
  const isAddedOrGone = (key: string) => {
    const status = byKey.get(key)?.status;
    return status === 'added' || status === 'removed';
  };
  const asset = byKey.get('asset');
  const [from, to] = [asset?.before, asset?.now] as [Asset | undefined, Asset | undefined];
  const isUnitChanged = asset !== undefined && unitOf(from) !== unitOf(to);
  const isPaidChanged = asset !== undefined && !isEqual(from?.paid, to?.paid);
  const splits = changes.filter(({ key }) => listOfKey(key) === 'stockSplit');
  // 精錬分割は、分けた残りと、分けたバーの両方の本数を変える
  const isBarSplit = changes.some(
    ({ key, before, now }) =>
      listOfKey(key) === 'lot' && !isEqual(fieldsOf(before)['split'], fieldsOf(now)['split']),
  );
  const splitDividends = new Set(
    splits.flatMap(({ before, now }) =>
      [before, now].flatMap((split) =>
        ((split as StockSplit | undefined)?.dividends ?? []).map(({ id }) => id),
      ),
    ),
  );
  const refs = ({ before, now }: ItemChange, name: string): string[] =>
    [before, now].flatMap((value) => {
      const id = fieldsOf(value)[name];
      return typeof id === 'string' ? [id] : [];
    });

  return (change) => {
    const { key, before, now } = change;
    const item = listOfKey(key);
    const id = item ? key.slice(itemKey(item, '').length) : '';
    const tags: string[] = [];
    if (isUnitChanged && (key === 'asset' || hasUnit(key))) tags.push('unit');
    if (isPaidChanged && (key === 'asset' || key.startsWith('balance:'))) tags.push('paid');
    if (key === 'disposedOn' || key === 'disposal') tags.push('disposal');
    const lotIds = item === 'lot' ? [id] : item === 'trade' ? refs(change, 'lotId') : [];
    const planned = lotOfPlanKey(key);
    if (planned !== undefined) {
      tags.push(`holding:${planned}`);
      const [old, next] = [fieldsOf(before), fieldsOf(now)];
      const isShared = (['settlesNextDay', 'distribution'] as const).some(
        (name) => !isEqual(old[name], next[name]),
      );
      if (isShared && has('asset')) tags.push('asset');
    }
    // 売買だけなら、1 つずつ戻せる。持ち分も変わっていれば、始まりの数と一緒に戻す
    for (const lotId of lotIds) {
      if (has(itemKey('lot', lotId)) || has(`plan:${lotId}`)) tags.push(`holding:${lotId}`);
    }
    if (isBarSplit && (item === 'lot' || item === 'trade')) tags.push('bars');
    if (splits.length > 0) {
      const isHolding = ['lot', 'trade', 'stockSplit'].includes(item ?? '');
      if (isHolding || (item === 'dividend' && splitDividends.has(id))) tags.push('splits');
    }
    if (item === 'careLog') {
      tags.push(
        ...refs(change, 'taskId')
          .map((taskId) => itemKey('care', taskId))
          .filter(isAddedOrGone),
      );
    }
    if (item === 'history') {
      const [deadlines, payments] = [refs(change, 'deadlineId'), refs(change, 'paymentId')];
      // 「更新した」は、次の期限と記録を 1 度に書く
      tags.push(...deadlines.map((each) => itemKey('deadline', each)).filter(has));
      tags.push(...payments.map((each) => itemKey('payment', each)).filter(isAddedOrGone));
    }
    if (item === 'payment') {
      tags.push(
        ...refs(change, 'deadlineId')
          .map((each) => itemKey('deadline', each))
          .filter(isAddedOrGone),
      );
    }
    return tags;
  };
}

/** 種類によっては入れられない項目の、`KINDS` の名前 */
const ACCEPTED_AS: Partial<Record<SingleField, Parameters<typeof accepts>[1]>> = {
  ...{ nickname: 'nickname', maker: 'maker', model: 'model', place: 'place', note: 'note' },
  ...{ purchasedOn: 'purchasedOn', price: 'price', siteUrl: 'siteUrl', asset: 'asset' },
  ...{ shop: 'shop', orderNumber: 'orderNumber' },
  ...{ cancellation: 'cancellation', disposedOn: 'disposal', disposal: 'disposal' },
  ...{ standard: 'purchases', vehicle: 'vehicle', schedule: 'schedule' },
};
/** ほかの並びは、足す関数が種類も見る */
const LIST_ACCEPTED_AS: Partial<Record<ListItem, Parameters<typeof accepts>[1]>> = {
  ...{ warranty: 'warranties', link: 'links', payment: 'payments', target: 'targets' },
};

const isField = (key: string): key is SingleField => SINGLE_FIELDS.some((name) => name === key);

interface Target extends ItemChange {
  readonly item: ListItem | undefined;
  readonly id: string;
}

/**
 * 組を、まるごと前の内容に戻した記録を作る。人の保存として書く。ほかの項目は変えず、変わるなら戻さない
 * @param product 書き換える記録
 * @param shown 画面に見せている形 (`withSheets` が返したもの)
 * @param keys 戻す組の、すべての項目。組の一部だけは断る
 * @param restore 渡さなければ、リマインダーの予定は戻さない
 */
export function undone(
  product: Product,
  shown: Product,
  keys: readonly string[],
  now: number,
  restore = NO_SCHEDULE,
): Product | UndoProblem {
  const groups = undoGroups(shown).filter(({ changes }) =>
    changes.some(({ key }) => keys.includes(key)),
  );
  const changes = groups.flatMap((group) => group.changes);
  if (changes.length === 0 || changes.length !== new Set(keys).size) return 'linked';
  const found = groups.find(({ problem }) => problem)?.problem;
  if (found) return found;
  const targets = changes
    // まとめて入れた値段は、印が値段の記録にあるので、同じ値でも書き直して、確かめたことにする
    .filter(({ key, status }) => status !== 'same' || isRoutineKey(key))
    .map((change): Target => {
      const item = listOfKey(change.key);
      return { ...change, item, id: item ? change.key.slice(itemKey(item, '').length) : '' };
    });
  const at = shown.agent?.at ?? now;
  const back = withTargets(product, shown, targets, at, now, restore);
  if (typeof back === 'string') return back;
  const checked = [...keys, ...goneRounds(back, back)].reduce(markItemChecked, back);
  const fitted = sized(product, settled({ ...withFormat(checked), editedAt: now }));
  if (fitted === 'too-large') return fitted;
  return problemAfter(product, fitted, targets) ?? fitted;
}

function withTargets(
  product: Product,
  shown: Product,
  targets: readonly Target[],
  at: number,
  now: number,
  restore: RestoreSchedule,
): Product | UndoProblem {
  if (targets.some((target) => isSplitMoved(product, targets, target))) return 'moved';
  const raw = targets.filter(({ key }) => !isRoutineKey(key) && lotOfPlanKey(key) === undefined);
  const cleared = raw.reduce<Product>(
    (each, { key }) => {
      // 銘柄のことは、通貨と種類を見比べてから替える
      return key === 'asset' ? each : withoutItem(each, key);
    },
    splitsBack(product, targets),
  );
  const asset = targets.find(({ key }) => key === 'asset');
  const assetBack = asset && assetOf(cleared, shown, asset);
  if (typeof assetBack === 'string') return assetBack;
  const typed = asset
    ? { ...without(cleared, ['asset']), ...(assetBack && { asset: assetBack }) }
    : cleared;

  const schedule = targets.find(({ key }) => key === 'schedule');
  const scheduled = schedule && scheduleOf(schedule, now, restore);
  if (typeof scheduled === 'string') return scheduled;

  let back = raw
    .filter(({ key, before }) => key !== 'asset' && before !== undefined)
    .reduce<Product>((each, target) => withItem(each, product, target, at), typed);
  for (const target of raw) {
    const problem = target.key !== 'asset' && inputProblem(back, shown, target, now);
    if (problem) return problem;
  }
  if (scheduled) back = { ...back, schedule: scheduled };
  back = withPlans(back, targets, asset !== undefined);
  const problem = plansProblem(back, targets);
  if (problem) return problem;
  if (targets.some(({ key }) => lotOfPlanKey(key) !== undefined)) {
    back = withFittedAgain(back);
  }
  const removed = new Set(targets.flatMap(({ item, id, before }) => lotIn(item, id, before)));
  const rounds = (back.rounds ?? []).filter(({ id }) => !removed.has(id));
  if (rounds.length < (back.rounds ?? []).length) {
    back = { ...without(back, ['rounds']), ...(rounds.length > 0 && { rounds }) };
  }
  if (targets.some(({ item }) => item === 'stockSplit')) back = withShownPrice(back, shown);
  for (const target of targets.filter(({ key }) => isRoutineKey(key))) {
    const next = withRoutine(back, shown, target, at, now);
    if (typeof next === 'string') return next;
    back = next;
  }
  return back;
}

/** 戻すと消える持ち分 */
const lotIn = (item: ListItem | undefined, id: string, before: unknown): string[] =>
  item === 'lot' && before === undefined ? [id] : [];

/** 足された分割をなくすと、当てたときに直した配当の予定も、当てる前の額になる */
const splitsBack = (product: Product, targets: readonly Target[]): Product =>
  targets.reduce<Product>(
    (each, { item, status, now }) =>
      item === 'stockSplit' && status === 'added'
        ? withDividendsBack(each, now as StockSplit)
        : each,
    product,
  );

/**
 * 分割を足し直すか直すと、いまの配当の予定と合わなくなるか。その後に当てたか、人が予定の額を直していると、額が分割の
 * 前と後のどちらのものか分からない
 */
function isSplitMoved(
  { dividends = [] }: Product,
  targets: readonly Target[],
  { item, before, now }: Target,
): boolean {
  if (item !== 'stockSplit' || before === undefined) return false;
  const [old, current] = [before as StockSplit, now as StockSplit | undefined];
  if (current && (current.done ?? false) !== (old.done ?? false)) return true;
  const isTarget = (id: string) => targets.some(({ key }) => key === itemKey('dividend', id));
  return (old.dividends ?? []).some(({ id, after }) => {
    const dividend = dividends.find((each) => each.id === id);
    return dividend !== undefined && !isTarget(id) && dividend.amount !== after;
  });
}

/** 1 つもなくなったら、並びごと外す。保証だけは、いつも要る */
function withList(product: Product, item: ListItem, list: readonly object[]): Product {
  const name = LISTS[item];
  const isKept = list.length > 0 || item === 'warranty';
  return { ...without(product, [name]), ...(isKept && { [name]: list }) } as Product;
}

function withoutItem(product: Product, key: string): Product {
  if (isField(key)) return without(product, [key]) as Product;
  const item = listOfKey(key);
  if (item === undefined) return product;
  const list: readonly { readonly id: string }[] = product[LISTS[item]] ?? [];
  return withList(
    product,
    item,
    list.filter(({ id }) => itemKey(item, id) !== key),
  );
}

/** 前の値を入れる。並びの中では、元の所に置く */
function withItem(
  product: Product,
  original: Product,
  { key, item, id, before }: Target,
  at: number,
): Product {
  if (item === undefined) return { ...product, [key]: before };
  // 前の値が正しいと、いま人が確かめた。2 台が別々に戻しても重ならないように、時刻はエージェントが書いたときにそろえる
  const { checkedAt } = fieldsOf(before);
  const value = {
    ...(before as { readonly id: string }),
    ...(typeof checkedAt === 'number' && { checkedAt: Math.max(checkedAt, at) }),
  };
  const list: readonly { readonly id: string }[] = product[LISTS[item]] ?? [];
  const order: readonly { readonly id: string }[] = original[LISTS[item]] ?? [];
  const place = order.findIndex((each) => each.id === id);
  const later = new Set(place < 0 ? [] : order.slice(place + 1).map((each) => each.id));
  const next = list.findIndex((each) => later.has(each.id));
  return withList(product, item, next < 0 ? [...list, value] : list.toSpliced(next, 0, value));
}

/** 時刻か繰り返しが変わるなら、過ぎた回を知らせない形にする。だれに・何回だけなら、回は変わらない */
function scheduleOf(
  { before, now: current }: Target,
  now: number,
  restore: RestoreSchedule,
): Schedule | UndoProblem | undefined {
  if (before === undefined) return undefined;
  const schedule = before as Schedule;
  const timingOf = (each: object) =>
    without(each as Schedule, ['from', 'again', 'to', 'hidesText']);
  const isSame = current && isEqual(timingOf(schedule), timingOf(current));
  const back = restore(schedule, now);
  // 時刻が同じでも、知らせ直す回数などが読める値かは確かめる
  return isSame && back !== 'invalid' ? { ...schedule, from: (current as Schedule).from } : back;
}

/** 確かめた時刻と、次の決算発表日。画面に「変わった」と出さないので、同じ種類なら、いまのものを残す */
const QUIET = [
  'dividendsCheckedAt',
  'benefitsCheckedAt',
  'earningsOn',
  'earningsCheckedAt',
] as const;

/** @param cleared 戻す項目を、どれも外した記録 */
function assetOf(
  cleared: Product,
  shown: Product,
  { before }: Target,
): Asset | UndoProblem | undefined {
  const { asset: current } = cleared;
  // 値段の記録の値段も、いまの単位で入っている
  const left = { ...cleared, ...(shown.quotes && { quotes: quotesLeft(cleared, shown) }) };
  if (before === undefined) return hasUnits(left) ? 'unit' : undefined;
  const asset = before as Asset;
  if (unitOf(asset) !== unitOf(current)) {
    const currency = currencyOf(asset);
    const isFree =
      currency !== undefined &&
      canChangeType(left, asset.type) &&
      canChangeCurrency(left, currency) &&
      (perOf(asset) === perOf(current) || !hasUnits(left));
    if (!isFree) return 'unit';
  }
  if (!isUsableAsset(cleared, asset)) return 'invalid';
  if (asset.type !== current?.type) return asset;
  const kept = Object.fromEntries(
    QUIET.flatMap((name) => (current[name] === undefined ? [] : [[name, current[name]]])),
  );
  return { ...without(asset, QUIET), ...kept };
}

/** 戻す値段のほかの、見えている値段 */
const quotesLeft = (cleared: Product, { quotes = [], agent }: Product): readonly Quote[] => {
  const marked = new Set(agent?.unchecked);
  const own = new Set(cleared.quotes?.map(({ on }) => on));
  return quotes.filter(({ on }) => own.has(on) || !marked.has(`ask:quote:${on}`));
};

/** 人が入れたときと同じ確かめ。何も入っていない記録に入れてみる */
function isUsableAsset(product: Product, asset: Asset): boolean {
  const { profile, payoutRatio, distribution, yieldRate, paid } = asset;
  const blank: Product = {
    ...without(product, ['asset', 'agent', 'balances', ...ASSET_LISTS]),
    ...{ format: 1, warranties: [], documents: [], editedAt: 0 },
  };
  const currency = currencyOf(asset);
  if (currency === undefined) return false;
  const input = {
    ...without(asset, ['currency', 'bond']),
    ...{ currency, cheapCoin: asset.type === 'crypto' && isCheapCoin(asset) },
    ...(asset.bond && { bond: asset.bond }),
  };
  return (
    typeof withAsset(blank, input, 0) !== 'string' &&
    (profile === undefined || profile.text.length <= MAX_PROFILE_LENGTH) &&
    (payoutRatio === undefined || isPayoutRatio(payoutRatio)) &&
    (distribution === undefined || distributionOf(asset) !== undefined) &&
    (yieldRate === undefined || isYieldRate(yieldRate)) &&
    (paid === undefined || isPaidYen(paid.yen))
  );
}
const ASSET_LISTS = [
  ...(['lots', 'quotes', 'quotesGone', 'dividends', 'dividendLog', 'benefits', 'rounds'] as const),
  ...(['trades', 'tradeSums', 'tradeFolded', 'tradeFoldedIds', 'stockSplits'] as const),
];

/** 戻した値を、人が入れたとしたら断るか。その項目だけを外した記録に、足してみる */
function inputProblem(
  back: Product,
  shown: Product,
  { key, item, id, before }: Target,
  now: number,
): UndoProblem | undefined {
  if (before === undefined) return undefined;
  const kind = kindOf(back);
  if (item === undefined) {
    const name = ACCEPTED_AS[key as SingleField];
    return name && !accepts(kind, name) ? 'invalid' : fieldProblem(back, key, before, now);
  }
  const place = LIST_ACCEPTED_AS[item];
  if (place && !accepts(kind, place)) return 'invalid';
  const bare = withoutItem(back, key);
  const added = withAdded(bare, shown, item, id, before, now);
  if (typeof added === 'object')
    return dropsOthers(bare, added as Product, item) ? 'too-large' : undefined;
  if (typeof added !== 'string') return undefined;
  return added === 'too-large' ? added : added === 'not-enough' ? 'short' : 'invalid';
}

/** 数の上限で、ほかのものが外れるか */
function dropsOthers(before: Product, after: Product, item: ListItem): boolean {
  const idsOf = (each: Product): readonly string[] =>
    (each[LISTS[item]] ?? [])
      .filter((one) => item !== 'trade' || !isSplitCopy(one as Trade))
      .map(({ id }) => id);
  const kept = new Set(idsOf(after));
  return idsOf(before).some((id) => !kept.has(id));
}

function fieldProblem(
  back: Product,
  key: string,
  before: unknown,
  now: number,
): UndoProblem | undefined {
  const bare = withoutItem(back, key);
  const added =
    key === 'vehicle'
      ? withVehicle(bare, before as NonNullable<Product['vehicle']>, now)
      : key === 'standard'
        ? withStandard(bare, before as NonNullable<Product['standard']>, now)
        : back;
  return typeof added === 'string' ? 'invalid' : undefined;
}

/**
 * 対象を戻せる数か。人とほかを分けて数える。人を見せていないエージェントは、見えている分だけで上限まで付けられるので、
 * 合わせて数えると、外されたものを戻せなくなる (docs/contract-targets.md)
 */
const hasRoomFor = ({ targets = [] }: Product, target: ContractTarget): boolean =>
  targets.filter((each) => isPersonTarget(each) === isPersonTarget(target)).length < MAX_TARGETS;

/** @returns 足せなければ、その理由 */
function withAdded(
  product: Product,
  shown: Product,
  item: ListItem,
  id: string,
  before: unknown,
  now: number,
): unknown {
  // 型は、`changesToCheck` が確かめてある
  const value = before as never;
  switch (item) {
    case 'warranty':
      return product.warranties.length < MAX_WARRANTIES || 'too-many';
    case 'link':
      if ((product.links ?? []).length >= MAX_LINKS) return 'too-many';
      return checkLink(value) ? true : 'invalid';
    case 'target':
      return hasRoomFor(product, value) || 'too-many';
    case 'deadline':
      return kindOf(product) === 'todo'
        ? 'invalid'
        : addEntry(product, 'deadline', value as Deadline, now);
    case 'payment':
      return addEntry(product, 'payment', value as Payment, now);
    case 'history': {
      const added = addEntry(product, 'history', value as HistoryEntry, now);
      return typeof added !== 'string' && hidesShown(product, added) ? 'same-history' : added;
    }
    case 'purchase':
      return addPurchase(product, value, now);
    case 'stock':
      return addStock(product, value, now);
    case 'care':
      return addCareTask(product, value, now);
    case 'careLog':
      return addCareRecord(product, value, now);
    case 'fuel':
      return addFill(product, value, now);
    case 'lot':
      return addLot(product, without(value as Lot, ['split', 'plans', 'reinvests']), now);
    case 'dividend': {
      const { amount, month, holdUntil, notice } = before as Dividend;
      const plan = [...(product.dividends ?? []), { amount, month, holdUntil, notice }];
      const { payoutRatio } = product.asset ?? {};
      return setDividends(product, { dividends: plan, payoutRatio }, now);
    }
    case 'dividendLog':
      return addDividendRecord(product, value, now);
    case 'benefit':
      return addBenefit(product, value, now);
    case 'trade':
      return addTrade(product, value, now);
    case 'stockSplit': {
      const { on, from, to, keepsDividends, done } = before as StockSplit;
      const today = done ? on : product.stockSplits?.find((each) => each.id === id)?.on;
      const input = { on, from, to, keepsDividends };
      return addStockSplit(product, input, { today: today ?? FIRST_DAY, now, shown });
    }
  }
}
/** まだ当てていない分割は、予定として足してみる */
const FIRST_DAY = '1900-01-01' as StockSplit['on'];

type PlanFacts = Pick<Lot, 'plans' | 'reinvests'> & Pick<Asset, 'settlesNextDay' | 'distribution'>;

/** @param isAssetBack 銘柄のことも戻すなら、決算日と約定の日は、そちらに入っている */
function withPlans(product: Product, targets: readonly Target[], isAssetBack: boolean): Product {
  return targets.reduce<Product>((each, { key, before }) => {
    const lotId = lotOfPlanKey(key);
    if (lotId === undefined || before === undefined) return each;
    const { plans, reinvests, settlesNextDay, distribution } = before as PlanFacts;
    const { asset, lots = [] } = each;
    return {
      ...each,
      lots: lots.map((lot) =>
        lot.id === lotId
          ? {
              ...without(lot, ['plans', 'reinvests']),
              ...(plans && { plans }),
              ...(reinvests && { reinvests }),
            }
          : lot,
      ),
      ...(asset &&
        !isAssetBack && {
          asset: {
            ...without(asset, ['settlesNextDay', 'distribution']),
            ...(settlesNextDay !== undefined && { settlesNextDay }),
            ...(distribution && { distribution }),
          },
        }),
    };
  }, product);
}

function plansProblem({ lots = [] }: Product, targets: readonly Target[]): UndoProblem | undefined {
  const ids = new Set(
    targets.map(({ key, item, id }) => (item === 'lot' ? id : lotOfPlanKey(key))),
  );
  const isUsable = ({ plans = [], reinvests = [] }: Lot) =>
    Math.max(plans.length, reinvests.length) <= MAX_TERMS &&
    plans.every(({ amount, day }) => isPlanAmount(amount) && isMonthDay(day));
  return lots.every((lot) => !ids.has(lot.id) || isUsable(lot)) ? undefined : 'invalid';
}

/** 値段と残高は、まとめて入れた値段より後に確かめたことにしないと、画面に出ない */
function withRoutine(
  product: Product,
  shown: Product,
  { key, before, now: current }: Target,
  at: number,
  now: number,
): Product | UndoProblem {
  const found = (before ?? current) as (Quote & Balance) | undefined;
  // 前もいまも値がなければ、印だけを外す
  if (!found) return product;
  const { on } = found;
  let after: Product | string;
  if (key.startsWith('quote:')) {
    after =
      before === undefined
        ? removeShownQuote(product, shown, on, now)
        : setShownQuote(product, shown, { on, price: found.price, checkedAt: at }, now);
  } else if (before === undefined) {
    const balances = (product.balances ?? []).filter((each) => each.on !== on);
    after = { ...without(product, ['balances']), ...(balances.length > 0 && { balances }) };
  } else {
    after = setBalance(product, { on, amount: found.amount }, at);
  }
  if (typeof after !== 'string') return after;
  return after === 'too-large' ? after : 'invalid';
}

/** 戻した後の記録が、読み直せて、ほかの項目を変えていないか */
function problemAfter(
  before: Product,
  after: Product,
  targets: readonly Target[],
): UndoProblem | undefined {
  const keys = new Set(targets.map(({ key }) => key));
  for (const { id } of after.lots ?? []) {
    const limit = tradeLimitOf(before, after, id);
    if (limit) return limit === 'not-enough' ? 'short' : 'linked';
  }
  if (orphans(after).some((each) => !orphans(before).includes(each))) return 'linked';
  const splitDividends = targets.flatMap(({ item, status, now }) =>
    item === 'stockSplit' && status === 'added' ? ((now as StockSplit).dividends ?? []) : [],
  );
  const allowed = new Set([...keys, ...splitDividends.map(({ id }) => itemKey('dividend', id))]);
  if (changedItems(before, after).some((key) => !allowed.has(key))) return 'linked';
  const isBack = targets.every(
    ({ key, item, before: old }) =>
      item === undefined || isEqual(factsOf(itemValue(after, key).value), factsOf(old)),
  );
  // 大きさのためにまとめたものは、戻したことにならない
  if (!isBack) return 'too-large';
  const isReadable = parseProduct(JSON.stringify(after)).status === 'editable';
  return isReadable && dollarProblem(after, before) === undefined ? undefined : 'invalid';
}

/** 指している先のない項目 */
function orphans(product: Product): string[] {
  const { lots, care, payments, deadlines } = product;
  const check = <T extends object>(
    name: string,
    list: readonly T[] | undefined,
    owners: readonly { readonly id: string }[] | undefined,
    ownerOf: (each: T) => string | undefined,
  ): string[] => {
    const ids = new Set(owners?.map(({ id }) => id));
    return (list ?? []).flatMap((each) => {
      const owner = ownerOf(each);
      return owner === undefined || ids.has(owner) ? [] : [`${name} ${owner}`];
    });
  };
  const trades: readonly Trade[] = (product.trades ?? []).filter((each) => !isSplitCopy(each));
  return [
    ...check('trade', trades, lots, ({ lotId }) => lotId),
    ...check('sum', product.tradeSums, lots, ({ lotId }) => lotId),
    ...check('care', product.careLog, care, ({ taskId }) => taskId),
    // 更新の記録は、期限や支払いを消しても残る
    ...check('price', product.history, payments, ({ paymentId, deadlineId }) =>
      deadlineId === undefined ? paymentId : undefined,
    ),
    ...check('payment', payments, deadlines, ({ deadlineId }) => deadlineId),
  ];
}

/** 1 度に戻す組の数。共有の相手が、確かめていない項目を多く書いても、確かめるのに時間をかけすぎない */
export const MAX_UNDONE_AT_ONCE = 60;

export interface UndoPlan {
  /** 戻せる組 */
  readonly groups: readonly UndoGroup[];
  /** 戻せない組と、わけ */
  readonly left: readonly {
    readonly changes: readonly ItemChange[];
    readonly problem: UndoProblem;
  }[];
}

export const keysOfGroups = (groups: readonly Pick<UndoGroup, 'changes'>[]): string[] =>
  groups.flatMap(({ changes }) => changes.map(({ key }) => key));

/** まとめて戻すと、どれが戻り、どれが戻せないか。1 つだけでは戻せなくても、一緒なら戻せるものがある */
export function undoPlan(
  product: Product,
  asked: readonly UndoGroup[],
  now: number,
  restore = NO_SCHEDULE,
): UndoPlan {
  const possible = asked.filter(({ problem }) => problem === undefined);
  const tried = possible.slice(0, MAX_UNDONE_AT_ONCE);
  const problems = new Map<UndoGroup, UndoProblem>(
    possible.slice(MAX_UNDONE_AT_ONCE).map((group) => [group, 'rest']),
  );
  let kept: readonly UndoGroup[] = [];
  const attempt = (groups: readonly UndoGroup[]): UndoProblem | undefined => {
    const result = undone(product, product, keysOfGroups([...kept, ...groups]), now, restore);
    return typeof result === 'string' ? result : undefined;
  };
  /** 戻せないものが少なければ、少ない回数で見つかるように、半分ずつに分ける */
  const fit = (groups: readonly UndoGroup[]): void => {
    if (groups.length === 0) return;
    const problem = attempt(groups);
    if (!problem) {
      kept = [...kept, ...groups];
    } else if (groups.length === 1 && groups[0]) {
      problems.set(groups[0], problem);
    } else {
      const middle = Math.ceil(groups.length / 2);
      fit(groups.slice(0, middle));
      fit(groups.slice(middle));
    }
  };
  fit(tried);
  // 先に断ったものも、後のものが戻れば、戻せることがある
  const again = tried.filter((group) => problems.has(group));
  if (kept.length > 0 && again.length > 0) {
    for (const group of again) {
      if (attempt([group])) continue;
      kept = [...kept, group];
      problems.delete(group);
    }
  }
  const isKept = new Set(kept);
  return {
    groups: asked.filter((group) => isKept.has(group)),
    left: asked.flatMap((group) => {
      const problem = group.problem ?? problems.get(group);
      return problem ? [{ changes: group.changes, problem }] : [];
    }),
  };
}
