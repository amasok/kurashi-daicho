import {
  type Asset,
  askedKeyOf,
  type Balance,
  changesToCheck,
  type Conflict,
  isDollar,
  type ItemChange,
  kindOf,
  listOfKey,
  LISTS,
  type Lot,
  lotOfPlanKey,
  MANUAL_ITEM,
  type NewerProduct,
  oneLine,
  type Product,
  type Quote,
  type Side,
} from '@torisetsu/domain/library';
import { planTexts, settlementTexts } from '../application/plan-input.ts';
import {
  CONFLICT_NAMES,
  dateText,
  DOCUMENT_NAMES,
  HIDDEN_AMOUNT,
  HIDDEN_COUNT,
  HIDDEN_DOLLARS,
  dollarText,
  itemName,
  priceText,
  sideText,
  unitPriceText,
} from './messages.ts';

// エージェントが変えた項目の、前といまの文 (docs/assets.md の「前の内容」)。項目の値の文は、変更の重なりと同じ `sideText`

/** 1 つの項目の、変わった所 */
export interface ChangedRow {
  readonly key: string;
  readonly title: string;
  readonly tag?: '追加' | '削除';
  readonly before?: string;
  readonly now?: string;
  readonly notes: readonly string[];
}

export interface ChangedRows {
  readonly rows: readonly ChangedRow[];
  /** 前の内容が残っていない項目の名前 */
  readonly unknown: readonly string[];
  /** 新しい版の形で、前もいまも読めない項目の名前 */
  readonly unreadable: readonly string[];
  /** 足されてから、まだ人が確かめていない記録 */
  readonly isNew: boolean;
}

const NOTES = {
  same: '前と同じ内容に戻っています。',
  lost: '前の内容は残せませんでした。',
  hidden: '隠している金額か数が変わっています。',
  unseen: '細かい設定が変わっています。',
} as const;

type AnyProduct = Product | NewerProduct;

/** @param targetName 対象の名前。分からなければ undefined */
export function changedRows(
  product: AnyProduct,
  hidesAmounts: boolean,
  targetName?: (id: string) => string | undefined,
): ChangedRows {
  const { changes, isNew } = changesToCheck(product);
  const past = pastOf(product, changes);
  const known = changes.filter(({ status }) => status !== 'unknown' && status !== 'unreadable');
  const keysOf = (status: ItemChange['status']) =>
    changes.flatMap((change) => (change.status === status ? [change.key] : []));
  const isTold = (key: string) => {
    // 積立の設定は、持ち分の変わった所にも出る
    const lotId = lotOfPlanKey(key);
    return (
      lotId !== undefined &&
      known.some(({ key: name, status }) => name === `lot:${lotId}` && status !== 'lost')
    );
  };
  return {
    rows: known
      .filter(({ key }) => !isTold(key))
      .map((change) => rowOf(product, past, change, hidesAmounts, targetName)),
    unknown: keysOf('unknown'),
    unreadable: keysOf('unreadable'),
    isNew,
  };
}

/** 前の内容に戻した記録。消した期限や支払いの名前を引くのに使う */
function pastOf(product: AnyProduct, changes: readonly ItemChange[]): AnyProduct {
  const lists: Record<string, { readonly id: string }[]> = {};
  for (const { key, status, before } of changes) {
    const item = listOfKey(key);
    if (item === undefined || (status !== 'changed' && status !== 'removed')) continue;
    const old = before as { readonly id: string };
    const list = lists[LISTS[item]] ?? [...(product[LISTS[item]] ?? [])];
    lists[LISTS[item]] = [...list.filter(({ id }) => id !== old.id), old];
  }
  return { ...product, ...lists };
}

function rowOf(
  product: AnyProduct,
  past: AnyProduct,
  change: ItemChange,
  hidesAmounts: boolean,
  targetName: ((id: string) => string | undefined) | undefined,
): ChangedRow {
  const { key, status } = change;
  const isGone = change.now === undefined;
  const linesIn = (side: Side, hides: boolean): string[] => {
    if (side === 'mine' ? change.before === undefined : isGone) return [];
    const [own, other] =
      side === 'mine' ? [withAsset(past, change.asset), product] : [product, past];
    const text = textOf(change, side, own, other, hides, targetName);
    return (hides ? masked(key, text) : text).split('\n').map(toLine).filter(Boolean);
  };
  const [before, now] = [linesIn('mine', hidesAmounts), linesIn('theirs', hidesAmounts)];
  const name = titleOf(product, key);
  const row = { key, title: name, notes: [] };
  const [first] = now;
  switch (status) {
    case 'added':
      return { ...row, tag: '追加', now: now.join('\n') };
    case 'removed':
      return { ...row, tag: '削除', before: before.join('\n') };
    case 'same':
      return { ...row, title: withFirst(name, key, first), notes: [NOTES.same] };
    case 'lost':
      return {
        ...{ ...row, notes: [NOTES.lost] },
        ...(isGone ? { tag: '削除' as const } : { now: now.join('\n') }),
      };
    default: {
      const differences = differenceOf(before, now);
      const all = differenceOf(linesIn('mine', false), linesIn('theirs', false));
      const isHidden = hidesAmounts && countOf(all) > countOf(differences);
      const isUnseen = !isHidden && countOf(differences) === 0;
      return {
        ...row,
        title: before[0] === first ? withFirst(name, key, first) : name,
        ...(countOf(differences) > 0 && {
          before: differences.before.join('\n') || '（なし）',
          now: differences.now.join('\n') || '（なし）',
        }),
        notes: [...(isHidden ? [NOTES.hidden] : []), ...(isUnseen ? [NOTES.unseen] : [])],
      };
    }
  }
}

const withAsset = (product: AnyProduct, asset: Asset | undefined): AnyProduct =>
  asset ? { ...product, asset } : product;

/** 改行のほかの、向きを変える文字などで、「いま」の内容を「前」に見せかけられないようにする */
const toLine = (line: string): string => oneLine(line).trim();

interface Difference {
  readonly before: readonly string[];
  readonly now: readonly string[];
}
const countOf = ({ before, now }: Difference): number => before.length + now.length;

/** 片方にしかない行。行の順番だけが違うなら、全部 */
function differenceOf(before: readonly string[], now: readonly string[]): Difference {
  const left = before.filter((line) => !now.includes(line));
  const right = now.filter((line) => !before.includes(line));
  const isReordered = left.length + right.length === 0 && before.join('\n') !== now.join('\n');
  return isReordered ? { before, now } : { before: left, now: right };
}

/** 並びの項目は、変わっていないはじめの行 (名前か日付) で、どれのことかを書く */
const withFirst = (name: string, key: string, first: string | undefined): string =>
  first !== undefined && listOfKey(key) !== undefined ? `${name}：${first}` : name;

function titleOf(product: AnyProduct, key: string): string {
  if (key === MANUAL_ITEM) return DOCUMENT_NAMES.manual;
  if (lotOfPlanKey(key) !== undefined) return '積立・再投資の設定';
  if (isDated(key)) {
    const [item, on] = key.split(':') as ['quote' | 'balance', Quote['on']];
    return `${dateText(on)}の${CONFLICT_NAMES[item]}`;
  }
  return itemName((listOfKey(key) ?? key) as keyof typeof CONFLICT_NAMES, kindOf(product));
}

const isDated = (key: string): boolean => askedKeyOf(`ask:${key}`) !== undefined;

function textOf(
  { key, before, now }: ItemChange,
  side: Side,
  own: AnyProduct,
  other: AnyProduct,
  hides: boolean,
  targetName: ((id: string) => string | undefined) | undefined,
): string {
  const value = side === 'mine' ? before : now;
  const isUsd = isDollar(own.asset);
  const amountText = hides
    ? () => (isUsd ? HIDDEN_DOLLARS : HIDDEN_AMOUNT)
    : isUsd
      ? dollarText
      : priceText;
  if (key === MANUAL_ITEM) return value as string;
  if (lotOfPlanKey(key) !== undefined) {
    const { plans, reinvests, settlesNextDay, distribution } = value as Lot & Asset;
    const lot = { ...(plans && { plans }), ...(reinvests && { reinvests }) };
    const asset = {
      ...{ type: 'fund', ...(settlesNextDay && { settlesNextDay }) },
      ...(distribution && { distribution }),
    };
    return [...planTexts(lot, amountText), ...settlementTexts(asset)].join('\n');
  }
  if (isDated(key)) {
    return key.startsWith('quote:')
      ? unitPriceText(own.asset, (value as Quote).price, amountText)
      : amountText((value as Balance).amount);
  }
  // 名前と値の型は、`changesToCheck` が確かめてある
  const conflict = { key, item: listOfKey(key) ?? key, mine: before, theirs: now } as Conflict;
  return sideText(conflict, side, own, other, hides, targetName);
}

/** 額のほかに、金額を隠すときに出さない割合と比率。人が書いた文だけの項目は変えない */
function masked(key: string, text: string): string {
  const item = listOfKey(key);
  if (item === 'stockSplit') {
    return text.replace(/\d[\d,.]*(?![\d,.]|\s*[年月日])/g, HIDDEN_COUNT);
  }
  const hasRate =
    key === 'asset' || ['lot', 'trade', 'dividend', 'benefit', 'payment'].includes(item ?? '');
  return hasRate ? text.replace(/[\d,.]+(?=\s*%)/g, HIDDEN_COUNT) : text;
}
