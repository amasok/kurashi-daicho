import { parseCalendarDate } from './calendar-date.ts';
import { isKnownFormat } from './currency.ts';
import { isEqual } from './equal.ts';
import {
  askedKeyOf,
  factsOf,
  isRoutineKey,
  itemKey,
  itemValue,
  type ListItem,
  LISTS,
  listOfKey,
  lotOfPlanKey,
  MANUAL_ITEM,
  quoteKey,
  balanceKey,
  SINGLE_FIELDS,
} from './items.ts';
import { type Confirmed, createBasis } from './holding-basis.ts';
import { jsonBytes } from './json-bytes.ts';

import { isLinkUrl } from './link-url.ts';
import {
  type AgentMark,
  type Asset,
  type Balance,
  isFieldValue,
  isWithin,
  type NewerProduct,
  type Product,
  type Quote,
} from './product.ts';

// エージェントが書き換えて、まだ人が確かめていない項目の、前の内容 (docs/assets.md の「前の内容」)。
// 前の版の画面と Worker は、中身を知らずに残す。読むときに、いまの印のものかを必ず確かめる

type AnyProduct = Product | NewerProduct;
type Marked = Pick<AnyProduct, 'agent'>;

/**
 * 前の内容を、合わせてこの大きさまで残す (JSON のバイト数)。いちばん長いメモ (2,000 字) は入らないが、
 * 3 つ 4 つの項目の書き換えは 1 KiB に収まる。記録の上限 (31 KiB) の 8 分の 1 にして、本体の邪魔をしない
 */
export const MAX_BEFORE_BYTES = 4 * 1024;
/** 知らない項目が深く入れ子になった値は残さない。印の中に入れると、記録が読めない深さになるため */
const MAX_VALUE_DEPTH = 16;

/** `value` も `lost` もなければ、前はなかった */
interface BeforeItem {
  readonly key: string;
  readonly value?: unknown;
  /** 額と数の単位。いまの銘柄と違えば、いまの単位では読まない */
  readonly unit?: string;
  /**
   * 持ち分・売買・分割・配当の予定だけ。人が最後に確かめた持ち分と売買の印 (`holding-basis.ts`)。戻すときに違えば、
   * その後に人が直しているので、機械的には戻さない
   */
  readonly basis?: string;
  /** 大きいので残せなかった */
  readonly lost?: true;
}
interface AgentBefore {
  /** `AgentMark` の `at` と同じ。違えば、前の版が書いた印なので、使わない */
  readonly at: number;
  /** 足されてから、まだ人が確かめていない記録。ここに並ばない項目は、前はなかった */
  readonly added?: true;
  /** 項目の名前だけで大きすぎて、すべて捨てた。ここに並ばない項目は、残せなかった */
  readonly lost?: true;
  readonly items: readonly BeforeItem[];
}

type Fields = Readonly<Record<string, unknown>>;
const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * 人に確かめてもらう項目の名前。値段と残高は、確かめてもらう印 (`askKey`) が一緒にあるときだけ。
 * 前の版が付けた印にも効くように、記録を書くときではなく、見せるときに決める
 */
export const itemsToCheck = ({ agent }: Marked): readonly string[] => {
  const all = agent?.unchecked ?? [];
  return all.filter((key) => {
    const asked = askedKeyOf(key);
    // 前の版の画面で人が直すと、いつもの印だけが外れる
    return asked === undefined ? !isRoutineKey(key) : all.includes(asked);
  });
};

/** `itemsToCheck` の名前を、値の名前 (`quote:日付` など) にしたもの */
export const keysToCheck = (marked: Marked): readonly string[] => [
  ...new Set(itemsToCheck(marked).map((key) => askedKeyOf(key) ?? key)),
];

/** 値を確かめる前の形。いまの印と一緒に書いたものでなければ undefined */
function rawBefore(agent: AgentMark | undefined): AgentBefore | undefined {
  const before = agent?.before;
  if (!agent || !isFields(before) || before.at !== agent.at) return undefined;
  if (!Array.isArray(before.items)) return undefined;
  const keys = keysToCheck({ agent });
  const items = (before.items as readonly unknown[]).filter(
    (item): item is Fields & BeforeItem =>
      isFields(item) && typeof item.key === 'string' && keys.includes(item.key),
  );
  return { at: agent.at, ...flagsOf(before.added === true, before.lost === true), items };
}

const flagsOf = (isAdded: boolean, isLost: boolean) => ({
  ...(isAdded && { added: true as const }),
  ...(isLost && { lost: true as const }),
});

/** 額か数の意味が、銘柄の通貨と種類で変わる項目 */
const IN_UNITS: readonly (ListItem | undefined)[] = [
  ...(['lot', 'trade', 'stockSplit'] as const),
  ...(['dividend', 'dividendLog', 'benefit'] as const),
];
export const hasUnit = (key: string): boolean =>
  isRoutineKey(key) || IN_UNITS.includes(listOfKey(key));
export const unitOf = (asset: Asset | undefined): string | undefined =>
  asset && [asset.type, asset.currency ?? '', String(asset.per ?? '')].join(' ').trimEnd();

/** その項目の値として読めるか。ほかの人が細工した記録を、そのまま画面に出さないため */
function isItemValue(key: string, value: unknown): boolean {
  const field = SINGLE_FIELDS.find((name) => name === key);
  if (field) return value !== undefined && isFieldValue(field, value);
  if (key === MANUAL_ITEM) return typeof value === 'string' && isLinkUrl(value);
  if (!isFields(value)) return false;
  if (lotOfPlanKey(key) !== undefined) {
    const { plans, reinvests, settlesNextDay, distribution } = value;
    const lot = { id: '000000000000', quantity: 1, plans, reinvests };
    return (
      isFieldValue('lots', [lot]) &&
      isFieldValue('asset', { type: 'fund', settlesNextDay, distribution })
    );
  }
  if (isRoutineKey(key)) {
    return (
      (isFieldValue('quotes', [value]) && quoteKey(value as unknown as Quote) === key) ||
      (isFieldValue('balances', [value]) && balanceKey(value as unknown as Balance) === key)
    );
  }
  const item = listOfKey(key);
  return (
    item !== undefined &&
    isFieldValue(LISTS[item], [value]) &&
    itemKey(item, String(value.id)) === key
  );
}

/** 人が最後に確かめた中身。まだ確かめていない項目は、前の内容を返す */
const confirmedOf = (product: Pick<Product, 'agent'>): Confirmed => {
  const found = rawBefore(product.agent);
  const waiting = new Set(keysToCheck(product));
  const items = new Map(found?.items.map((item) => [item.key, item]));
  return {
    keys: [...waiting],
    isWaiting: (key) => waiting.has(key),
    before: (key) => {
      const item = items.get(key);
      const isKnown =
        item && !item.lost && (item.value === undefined || isItemValue(key, item.value));
      return isKnown ? { known: true, value: item.value } : { known: false };
    },
  };
};

/** 前の内容を残した後に、人が持ち分・売買・分割を直していないか。印のない前の版の内容は、分からないので違うとみなす */
export function keepsBasis(product: Product): (key: string) => boolean {
  const items = new Map(rawBefore(product.agent)?.items.map((item) => [item.key, item]));
  const basisOf = createBasis(product, confirmedOf(product));
  return (key) => {
    const item = items.get(key);
    const basis = basisOf(key, item?.value ?? itemValue(product, key).value);
    return basis === undefined || basis === item?.basis;
  };
}

type BasisOf = ReturnType<typeof createBasis>;
const basisIn = (product: Product): BasisOf => createBasis(product, confirmedOf(product));

/**
 * 書き換える前の値。この版が知らない項目なら undefined
 * @param after 書いた後の記録。足した売買が、どの持ち分のものかを見る
 */
function itemBefore(
  product: Product,
  key: string,
  basisOf: BasisOf,
  after: Pick<Product, 'trades'> = {},
): BeforeItem | undefined {
  const { known, value } = itemValue(product, key);
  if (!known) return undefined;
  const basis = basisOf(key, value ?? after.trades?.find(({ id }) => itemKey('trade', id) === key));
  const withBasis = basis === undefined ? {} : { basis };
  if (value === undefined) return { key, ...withBasis };
  // 番号はどこにも写さない。写真の絵は、これだけで上限を超える
  if (key === 'vehicleNumbers' || key === 'picture') return { key, lost: true };
  if (!isWithin(value, MAX_VALUE_DEPTH) || !isItemValue(key, value)) return { key, lost: true };
  const unit = hasUnit(key) ? unitOf(product.asset) : undefined;
  return { key, value, ...(unit !== undefined && { unit }), ...withBasis };
}

/**
 * エージェントが書いた後の印に、前の内容を付ける。前から確かめていない項目は、人が最後に確かめた内容のまま。
 * 間の値は残さない
 * @param before 書く前の記録
 * @param mark 書いた後の印
 * @param after 書いた後の記録
 * @param written 「資産の更新」で書いた後の銘柄のこと。会社のことと配当性向は確かめてもらわないので、変わったことにしない
 */
export function withBefore(
  before: Product,
  mark: AgentMark,
  after: Pick<Product, 'trades'> = before,
  written?: Asset,
): AgentMark {
  const found = rawBefore(before.agent);
  const waiting = keysToCheck(before);
  const isAdded = found?.added || (before.agent?.action === 'added' && waiting.length > 0);
  const basisOf = basisIn(before);
  const items = keysToCheck({ agent: mark }).flatMap((key) => {
    const item = waiting.includes(key)
      ? found?.items.find((each) => each.key === key)
      : itemBefore(before, key, basisOf, after);
    if (!item) return [];
    return [key === 'asset' && written && item.value ? withRoutineOf(item, written) : item];
  });
  return withItems(mark, items, isAdded, found?.lost === true);
}

function withRoutineOf(item: BeforeItem, { profile, payoutRatio }: Asset): BeforeItem {
  const value = { ...(item.value as { -readonly [Name in keyof Asset]: Asset[Name] }) };
  delete value.profile;
  delete value.payoutRatio;
  if (profile) value.profile = profile;
  if (payoutRatio !== undefined) value.payoutRatio = payoutRatio;
  return { ...item, value };
}

const withItems = (
  mark: AgentMark,
  items: readonly BeforeItem[],
  isAdded: boolean,
  isLost: boolean,
): AgentMark =>
  replaced(
    mark,
    fitted(
      // 「登録」の印のままなら、書かなくても分かる
      { at: mark.at, ...flagsOf(isAdded && mark.action !== 'added', isLost), items },
      MAX_BEFORE_BYTES,
    ),
  );

const replaced = (mark: AgentMark, before: AgentBefore | undefined): AgentMark => ({
  ...withoutBefore(mark),
  ...(before && (before.added || before.lost || before.items.length > 0) && { before }),
});

/** 前の内容を外した印 */
export function withoutBefore(mark: AgentMark): Omit<AgentMark, 'before'> {
  const { ...rest }: { -readonly [Name in keyof AgentMark]: AgentMark[Name] } = mark;
  delete rest.before;
  return rest;
}

/**
 * 大きさに収める。大きい値から捨てて、残せなかったことだけを書く。それでも超えるなら、すべて捨てて、
 * 捨てたことだけを書く。それも入らなければ undefined
 */
function fitted(before: AgentBefore, limit: number): AgentBefore | undefined {
  const dropped = new Map<BeforeItem, BeforeItem>();
  let bytes = jsonBytes(before);
  const largest = before.items
    .filter(({ value }) => value !== undefined)
    .map((item) => ({ item, bytes: jsonBytes(item) }))
    .sort((a, b) => b.bytes - a.bytes);
  for (const { item, bytes: size } of largest) {
    if (bytes <= limit) break;
    const lost: BeforeItem = { key: item.key, lost: true };
    // 小さい値は、残せなかったと書くほうが大きい
    if (jsonBytes(lost) >= size) continue;
    dropped.set(item, lost);
    bytes -= size - jsonBytes(lost);
  }
  if (bytes <= limit) {
    return { ...before, items: before.items.map((each) => dropped.get(each) ?? each) };
  }
  const none: AgentBefore = { ...before, lost: true, items: [] };
  return jsonBytes(none) <= limit ? none : undefined;
}

/** 記録が大きすぎるときに、前の内容を `excess` バイトより多く減らす。減らせるものがなければ、そのまま返す */
export function withLessBefore<T extends AnyProduct>(product: T, excess: number): T {
  const { agent } = product;
  if (agent?.before === undefined || excess <= 0) return product;
  const before = rawBefore(agent);
  const limit = jsonBytes(agent.before) - excess;
  return { ...product, agent: replaced(agent, before && fitted(before, limit)) };
}

/** 印を外した項目の、前の内容も捨てる */
export function withoutStaleBefore(mark: AgentMark): AgentMark {
  if (mark.before === undefined) return mark;
  const before = rawBefore(mark);
  return replaced(mark, keysToCheck({ agent: mark }).length > 0 ? before : undefined);
}

/** 並びの項目の ID を替える。印は、もう替えてある */
export function withBeforeId(mark: AgentMark, item: ListItem, from: string, to: string) {
  const { before } = mark;
  if (!isFields(before) || !Array.isArray(before.items)) return mark;
  const items = (before.items as readonly unknown[]).map((each) => {
    if (!isFields(each) || each.key !== itemKey(item, from)) return each;
    const { value } = each;
    return {
      ...each,
      key: itemKey(item, to),
      ...(isFields(value) && { value: { ...value, id: to } }),
    };
  });
  return { ...mark, before: { ...before, items } };
}

/**
 * 2 つの記録をまとめた後の印に、前の内容を付ける。片方で人が確かめた後に、もう片方でエージェントが書き換えて
 * いたら、人が確かめた内容を前とする
 * @param base 元が分からなければ undefined
 * @param mark まとめた後の印
 */
export function withMergedBefore(
  base: Product | undefined,
  mine: Product,
  theirs: Product,
  mark: AgentMark,
): AgentMark {
  const sides = [theirs, mine].map((product) => ({
    ...{ product, keys: keysToCheck(product), before: rawBefore(product.agent) },
    at: product.agent?.at ?? -1,
    basisOf: () => basisIn(product),
  }));
  const old = base && {
    ...{ keys: keysToCheck(base), before: rawBefore(base.agent) },
    at: base.agent?.at ?? -1,
  };
  // 同じ印でも、大きさのために片方だけが捨てていることがある。残っているほうを使う
  const find = (from: (typeof sides)[number] | typeof old, key: string) => {
    const [own, ...others] = [from, old, ...sides]
      .filter((each) => each !== undefined && each.at === from?.at)
      .map((each) => each?.before?.items.find((item) => item.key === key));
    return [own, ...others].find((item) => item?.value !== undefined) ?? own;
  };
  const items = keysToCheck({ agent: mark }).flatMap((key) => {
    const marked = sides.filter(({ keys }) => keys.includes(key));
    const other = sides.find(({ keys }) => !keys.includes(key));
    if (other && marked.length > 0 && old?.keys.includes(key)) {
      const from = marked[0]?.product;
      return itemBefore(other.product, key, other.basisOf(), from) ?? [];
    }
    // 両方に印があれば、元から変えた側。両方が変えていれば、後で書いたほう
    const changed = marked.filter((side) => !isEqual(find(side, key), find(old, key)));
    const from = changed.length > 0 ? changed : marked;
    const [latest] = from.toSorted((a, b) => b.at - a.at);
    return find(latest, key) ?? [];
  });
  const waiting = sides.filter(({ keys }) => keys.length > 0);
  const isAdded =
    waiting.some(({ before }) => before?.added) &&
    waiting.every(({ before, product }) => before?.added || product.agent?.action === 'added');
  const isLost = waiting.some(({ before }) => before?.lost);
  return withItems(mark, items, isAdded, isLost);
}

/**
 * 人が銘柄の一部だけを決めた。銘柄のほかの項目は見ていないので、印は残し、前の内容のほうにも同じことをする。
 * しないと、前の内容に戻したときに、人が決めたことまで消える
 * @param change 人が決めたこと。前の銘柄に当てはまらなければ、そのまま返す
 */
export function withAssetConfirmed(product: Product, change: (asset: Asset) => Asset): Product {
  const { agent, asset } = product;
  const found = rawBefore(agent);
  if (!agent || !found) return product;
  const old = found.items.find(({ key }) => key === 'asset');
  const before =
    old?.value !== undefined && isItemValue('asset', old.value) ? (old.value as Asset) : undefined;
  const written = old ? before : asset;
  const [from, to] = [unitOf(written), unitOf(written && change(written))];
  const items = found.items.map((item) => ({
    ...item,
    ...(item === old && before && { value: change(before) }),
    ...(item.unit !== undefined && item.unit === from && to !== undefined && { unit: to }),
  }));
  return { ...product, agent: { ...agent, before: { ...(agent.before as Fields), items } } };
}

/** 前の内容の大きさ。エージェントが書いたものは、合わせて `MAX_BEFORE_BYTES` までに収まっている */
export const isSmallBefore = (value: unknown): boolean =>
  isWithin(value, MAX_VALUE_DEPTH) && jsonBytes(value) <= MAX_BEFORE_BYTES;

/** この版が読める項目か。知らない名前を、消したものや、題のないものとして見せないため */
const isReadableKey = (product: AnyProduct, key: string): boolean =>
  itemValue(product, key).known &&
  (!isRoutineKey(key) || parseCalendarDate(key.slice(key.indexOf(':') + 1)) !== undefined);

/** 確かめてもらう項目の、前といま */
export interface ItemChange {
  readonly key: string;
  /** `unknown` は、前の内容が残っていない。`lost` は、大きくて残せなかった。`same` は、変えた後に元へ戻った */
  readonly status: 'added' | 'changed' | 'removed' | 'same' | 'lost' | 'unknown' | 'unreadable';
  readonly before?: unknown;
  readonly now?: unknown;
  /** 前の額と数を読むのに使う銘柄のこと */
  readonly asset?: Asset | undefined;
}

/**
 * この版で読めない形式の記録では、項目の名前だけを返す (`unreadable`)。通貨や値の形が違うかもしれないため
 * @returns `isNew` は、足されてから、まだ人が確かめていない記録。`unknown` の項目は、前はなかった
 */
export function changesToCheck(product: AnyProduct): {
  readonly changes: readonly ItemChange[];
  readonly isNew: boolean;
} {
  const isNew = rawBefore(product.agent)?.added ?? product.agent?.action === 'added';
  if (!isKnownFormat(product)) {
    const changes = keysToCheck(product).map((key) => ({ key, status: 'unreadable' as const }));
    return { changes, isNew };
  }
  const found = rawBefore(product.agent);
  const assets = [found?.items.find(({ key }) => key === 'asset')?.value, product.asset].filter(
    (asset): asset is Asset => isItemValue('asset', asset),
  );
  const changes = keysToCheck(product).map((key): ItemChange => {
    const now = itemValue(product, key).value;
    const item = found?.items.find((each) => each.key === key);
    const isReadableName = isReadableKey(product, key);
    if (item && !isReadableName) return { key, status: 'unreadable' };
    if (!item) return { key, status: found?.lost && isReadableName ? 'lost' : 'unknown', now };
    const { value, unit } = item;
    if (value === undefined && !item.lost) {
      return { key, status: now === undefined ? 'same' : 'added', now };
    }
    const asset = hasUnit(key) ? assets.find((each) => unitOf(each) === unit) : product.asset;
    const isReadable = isItemValue(key, value) && (asset !== undefined || unit === undefined);
    if (item.lost || !isReadable) return { key, status: 'lost', now };
    const isSame = isEqual(factsOf(value), factsOf(now));
    const status = isSame ? 'same' : now === undefined ? 'removed' : 'changed';
    return { key, status, before: value, now, asset };
  });
  return { changes, isNew };
}
