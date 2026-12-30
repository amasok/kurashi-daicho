import {
  type Asset,
  ASSET_TYPES,
  currencyOf,
  isAtPar,
  isCrypto,
  isKnownWrapper,
  type Lot,
  matchesSearch,
  nameKey,
  WRAPPER_NAMES,
  WRAPPERS,
} from '@torisetsu/domain/library';
import { typeName } from './asset-input.ts';
import {
  type AssetKeeper,
  assetsIn,
  groupName,
  hasLotOf,
  type HeldAsset,
  lotsIn,
  NISA,
} from './assets.ts';
import type { AssetFilter, AssetFilterField, Holder } from './ports.ts';
import type { LibraryState } from './state.ts';

// 「お金」の資産を、条件とキーワードでしぼる (docs/assets.md の「しぼり込みとキーワード」)。どれも持ち分の単位で見る

/** しぼれる欄。この順に並べる */
export const FILTER_FIELDS: Readonly<Record<AssetFilterField, string>> = {
  wrapper: '口座の区分',
  currency: '通貨',
  type: '種類',
  account: '口座',
  region: '地域',
  sector: 'セクター',
};
const FIELDS = Object.keys(FILTER_FIELDS) as AssetFilterField[];

/** いまの条件。欄の中は「どれか」、欄どうしとキーワードは「すべて」に当てはまるもの */
export interface Narrowing {
  readonly filter: AssetFilter;
  readonly query: string;
}

type LotPlace = Pick<Lot, 'account' | 'wrapper'>;

/**
 * 1 つの欄で、持ち分に当てはまる名前。内訳と同じ名前を使う。最後のものが、いちばん細かい分け方
 * @param lot 持ち分がまだなければ undefined。口座のことは、どれにも当てはまらない
 */
function namesIn(
  field: AssetFilterField,
  asset: Asset | undefined,
  lot: LotPlace | undefined,
): readonly string[] {
  switch (field) {
    case 'wrapper': {
      if (!lot) return [];
      const group = groupName('nisa', asset, lot);
      const { wrapper } = lot;
      return group === NISA && wrapper !== undefined && isKnownWrapper(wrapper)
        ? [group, WRAPPER_NAMES[wrapper]]
        : [group];
    }
    case 'currency':
      return [CURRENCY_NAMES[currencyOf(asset) ?? 'unknown']];
    case 'account':
      return lot ? [groupName('account', asset, lot)] : [];
    case 'type':
    case 'region':
    case 'sector':
      return [groupName(field, asset, lot ?? {})];
  }
}
const CURRENCY_NAMES = { jpy: '円建て', usd: 'ドル建て', unknown: '通貨が不明' } as const;

export interface FilterOption {
  /** 条件として覚える名前 */
  readonly value: string;
  /** 選ぶ所に出す文 */
  readonly text: string;
}
export interface FilterFieldChoice {
  readonly field: AssetFilterField;
  readonly options: readonly FilterOption[];
}
export interface FilterChoice {
  /** 選ぶ意味のある欄だけ */
  readonly fields: readonly FilterFieldChoice[];
  /** 覚えた条件のうち、いまも選べるもの */
  readonly chosen: AssetFilter;
}

const JAPANESE = new Intl.Collator('ja');
const NONE_NAMES = [
  ...['区分なし', '口座なし', '保管場所なし', '取引所・ウォレットなし'],
  ...['地域なし', 'セクターなし'],
];
const TYPE_ORDER = ASSET_TYPES.map((type) => typeName({ type, typeChosen: true }));
const WRAPPER_ORDER = [NISA, ...WRAPPERS.map((wrapper) => WRAPPER_NAMES[wrapper])];

/** 種類と区分は、登録の画面と同じ順。ほかは名前の順で、入れていないものは最後 */
function inOrder(names: readonly string[], field: AssetFilterField): string[] {
  const known = field === 'type' ? TYPE_ORDER : field === 'wrapper' ? WRAPPER_ORDER : [];
  const rank = (name: string) =>
    NONE_NAMES.includes(name)
      ? Infinity
      : known.includes(name)
        ? known.indexOf(name)
        : known.length;
  const compare = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);
  return [...names].sort((a, b) => compare(rank(a), rank(b)) || JAPANESE.compare(a, b));
}

/**
 * 選べる条件。持っているものにあるものだけを出し、1 つにしか分かれない欄は出さない。保管庫と「だれの分」を
 * 替えても、選べるものは変えない。覚えた条件が、もうどれにも当てはまらなければ外す
 */
export function filterChoice({
  entries,
  assetFilter,
}: Pick<LibraryState, 'entries' | 'assetFilter'>): FilterChoice {
  const held = assetsIn(entries).flatMap(({ product }) => {
    const lots = lotsIn(product);
    // 売り切ったものは、一覧にも出ない
    if (lots.length === 0 && (product.lots ?? []).length > 0) return [];
    return (lots.length > 0 ? lots : [undefined]).map((lot) => ({ asset: product.asset, lot }));
  });
  const fields = FIELDS.flatMap((field): FilterFieldChoice[] => {
    const names = new Map<string, string>();
    const finest = new Set<string>();
    for (const { asset, lot } of held) {
      const found = namesIn(field, asset, lot);
      for (const name of found) {
        if (!names.has(nameKey(name))) names.set(nameKey(name), name);
      }
      const last = found.at(-1);
      if (last !== undefined) finest.add(nameKey(last));
    }
    if (finest.size < 2) return [];
    const options = inOrder([...names.values()], field).map((value) => ({
      value,
      text: field === 'wrapper' && value === NISA ? 'NISA 全部' : value,
    }));
    return [{ field, options }];
  });
  const chosen = Object.fromEntries(
    fields.flatMap(({ field, options }) => {
      const kept = new Set((assetFilter[field] ?? []).map(nameKey));
      const values = options.flatMap(({ value }) => (kept.has(nameKey(value)) ? [value] : []));
      return values.length > 0 ? [[field, values]] : [];
    }),
  ) as AssetFilter;
  return { fields, chosen };
}

/** 1 つの条件を、付けるか外す */
export function toggled(
  filter: AssetFilter,
  field: AssetFilterField,
  value: string,
  isOn: boolean,
): AssetFilter {
  const others = (filter[field] ?? []).filter((each) => each !== value);
  return withField(filter, field, isOn ? [...others, value] : others);
}

const withField = (
  filter: AssetFilter,
  field: AssetFilterField,
  values: readonly string[],
): AssetFilter =>
  Object.fromEntries(
    FIELDS.flatMap((each) => {
      const kept = each === field ? values : (filter[each] ?? []);
      return kept.length > 0 ? [[each, kept]] : [];
    }),
  );

export interface FilterCondition {
  readonly field: AssetFilterField;
  readonly value: string;
}
/** 付いている条件を、欄の順に */
export const conditionsOf = (filter: AssetFilter): readonly FilterCondition[] =>
  FIELDS.flatMap((field) => (filter[field] ?? []).map((value) => ({ field, value })));

export const isNarrowed = ({ filter, query }: Narrowing): boolean =>
  query.trim() !== '' || conditionsOf(filter).length > 0;

/** 帯の題が長くなりすぎないようにする、字数の境 */
const LONGEST_TITLE = 20;

/** 帯の題に入れる条件。「NISA・ドル建て」。キーワードがあるか、長ければ undefined */
export function narrowedTitle(
  { filter, query }: Narrowing,
  holders: string | undefined,
): string | undefined {
  const parts = FIELDS.flatMap((field) => {
    const values = filter[field] ?? [];
    return values.length > 0 ? [values.join('か')] : [];
  });
  const text = [...(holders === undefined ? [] : [holders]), ...parts].join('・');
  return query.trim() !== '' || text.length > LONGEST_TITLE ? undefined : text;
}

/** 銘柄の言葉は、1 度だけ作る。メモリにだけ置く */
const productKeys = new WeakMap<HeldAsset, readonly string[]>();
const keysOf = (texts: readonly (string | undefined)[]): string[] =>
  texts.flatMap((text) => (text?.trim() ? [nameKey(text)] : []));

function keysOfProduct(product: HeldAsset): readonly string[] {
  const found = productKeys.get(product);
  if (found) return found;
  const { name, nickname, note, asset } = product;
  const keys = keysOf([
    ...[name, nickname, note, asset?.code, asset?.sector, asset?.region, asset?.profile?.text],
    typeName(asset),
    isAtPar(asset) ? '個人向け国債' : undefined,
  ]);
  productKeys.set(product, keys);
  return keys;
}

/** 条件とキーワードに当てはまる持ち分だけを残す */
export function keeperOf({ filter, query }: Narrowing): AssetKeeper {
  const wanted = FIELDS.flatMap((field) => {
    const values = filter[field] ?? [];
    return values.length > 0 ? [{ field, keys: new Set(values.map(nameKey)) }] : [];
  });
  const hasQuery = query.trim() !== '';
  return (product, lot) =>
    wanted.every(({ field, keys }) =>
      namesIn(field, product.asset, lot).some((name) => keys.has(nameKey(name))),
    ) &&
    (!hasQuery ||
      matchesSearch(
        [
          ...keysOfProduct(product),
          ...keysOf([
            ...[lot?.holder, lot?.account],
            // 「NISA」や「特定口座」でも探せるようにする
            ...(lot?.wrapper === undefined || isCrypto(product.asset)
              ? []
              : isKnownWrapper(lot.wrapper)
                ? [WRAPPER_NAMES[lot.wrapper]]
                : [lot.wrapper]),
          ]),
        ],
        query.trim(),
      ));
}

/**
 * いま登録した資産が見えるように、隠している条件だけを外す
 * @returns 外すものがなければ、渡したものをそのまま返す
 */
export function showing(
  product: HeldAsset,
  holders: readonly Holder[],
  filter: AssetFilter,
): { readonly holders: readonly Holder[]; readonly filter: AssetFilter } {
  const shows = (people: readonly Holder[], conditions: AssetFilter) =>
    hasLotOf(product, people, keeperOf({ filter: conditions, query: '' }));
  if (shows(holders, filter)) return { holders, filter };
  const people = shows(holders, {}) ? holders : [];
  const kept = FIELDS.reduce(
    (all, field) => (shows([], { [field]: filter[field] ?? [] }) ? all : withField(all, field, [])),
    filter,
  );
  // 1 つずつなら当てはまっても、違う持ち分のことがある
  return shows(people, kept) ? { holders: people, filter: kept } : { holders: [], filter: {} };
}
