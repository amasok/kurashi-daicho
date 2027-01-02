import {
  type AmountChange,
  amountChanges,
  type CalendarDate,
  careInterval,
  careNoticeDaysOf,
  type CareTask,
  deadlinesOf,
  deletedDocuments,
  fold,
  hasPrice,
  inYen,
  isInUsd,
  type Kind,
  kindOf,
  KINDS,
  matchesSearch,
  noticeDaysOf,
  type Paying,
  payingOf,
  type PayingSum,
  type Product,
  type ProductDocument,
  searchKeys,
  shownCare,
  shownDeadlines,
  sumOf,
  supplyOutlook,
  totalsOf,
  unknownPayments,
  withoutExpired,
} from '@torisetsu/domain/library';
import { isAsset } from './asset-input.ts';
import { hasCare } from './care-input.ts';
import { hasFuel } from './fuel-input.ts';
import { isDeleted, isDisposed, isInUse, type ProductEntry, type VaultChoice } from './state.ts';
import { isSupply } from './supply-input.ts';
import { liveTargets } from './target-names.ts';

/** 期限の画面に出す期限。自動で続くものは、次の日にしてある */
export type ShownDeadline = ReturnType<typeof shownDeadlines>[number];

/** 一覧の 1 行 */
export interface ListItem {
  readonly entry: ProductEntry;
  /** 期限の画面に出すもののうち、いちばん近いもの */
  readonly deadline: ShownDeadline | undefined;
}

/** 期限の画面の 1 行。1 つの記録に複数あれば、1 つずつ出す */
export interface DeadlineRow {
  readonly entry: ProductEntry;
  readonly deadline: ShownDeadline;
}

/** 期限の近い順、期限のないもの (新しい順)、終わったもの (最近のものから) */
export function listProducts(entries: readonly ProductEntry[], today: CalendarDate): ListItem[] {
  return entries
    .filter(isInUse)
    .map((entry) => {
      const [deadline] = shownDeadlines(entry.product, today);
      const endedOn = deadline ? undefined : lastEnd(entry.product);
      return { entry, deadline, endedOn, rank: deadline ? 0 : endedOn === undefined ? 1 : 2 };
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.deadline?.daysLeft ?? 0) - (b.deadline?.daysLeft ?? 0) ||
        compare(b.endedOn ?? '', a.endedOn ?? '') ||
        b.entry.product.editedAt - a.entry.product.editedAt,
    )
    .map(({ entry, deadline }) => ({ entry, deadline }));
}

/** 出すもののない記録の、最後に終わった日。続いているものがあれば undefined */
function lastEnd(product: ProductEntry['product']): CalendarDate | undefined {
  const deadlines = deadlinesOf(product);
  return deadlines.every(({ action }) => action === 'end')
    ? deadlines
        .map(({ dueOn }) => dueOn)
        .sort()
        .at(-1)
    : undefined;
}

/** 同じ年に買ったもの。購入日がなければ、year は null */
export interface PurchaseYear {
  readonly year: number | null;
  readonly items: readonly ListItem[];
}

/** 買った順。新しい年が上で、購入日のないものは最後 */
export function groupByPurchase(items: readonly ListItem[]): PurchaseYear[] {
  const date = ({ entry }: ListItem) => entry.product.purchasedOn ?? '';
  const years = new Map<number | null, ListItem[]>();
  const sorted = [...items].sort(
    (a, b) => compare(date(b), date(a)) || b.entry.product.editedAt - a.entry.product.editedAt,
  );
  for (const item of sorted) {
    // 時差で年がずれないように、文字列のまま読む
    const year = Number(date(item).slice(0, 4)) || null;
    const found = years.get(year);
    if (found) found.push(item);
    else years.set(year, [item]);
  }
  return [...years].map(([year, found]) => ({ year, items: found }));
}

/** 手放したものと、解約した契約。最近のものから。期限は出さない */
export function listDisposed(entries: readonly ProductEntry[]): ListItem[] {
  const date = ({ product }: ProductEntry) => product.disposedOn ?? '';
  return entries
    .filter(isDisposed)
    .sort((a, b) => compare(date(b), date(a)) || b.product.editedAt - a.product.editedAt)
    .map((entry) => ({ entry, deadline: undefined }));
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 最近消したものから */
export function listDeleted(entries: readonly ProductEntry[]): ProductEntry[] {
  const deletedAt = ({ deletedAt, product }: ProductEntry) => deletedAt ?? product.deletedAt ?? 0;
  return entries.filter(isDeleted).sort((a, b) => deletedAt(b) - deletedAt(a));
}

/** 製品は残したまま、消した書類 */
export interface DeletedDocument {
  readonly entry: ProductEntry;
  readonly document: ProductDocument;
}

/**
 * 最近消したものから。もう戻せないと分かっているものは出さない。
 * 端末の時計はずれていることがあるので、日付だけでは隠さない
 */
export const listDeletedDocuments = (entries: readonly ProductEntry[]): DeletedDocument[] =>
  entries
    .filter((entry) => !isDeleted(entry))
    .flatMap((entry) =>
      deletedDocuments(withoutExpired(entry.product as Product, entry.expired)).map((document) => ({
        entry,
        document,
      })),
    )
    .sort((a, b) => (b.document.deletedAt ?? 0) - (a.document.deletedAt ?? 0));

/** 手続きが要るものを、目立たせる日数 */
const URGENT_WITHIN_DAYS = 30;
const HALF_YEAR = 183;

export interface DeadlineList {
  /** 手続きが要り、過ぎたか 30 日以内のもののうち、いちばん先のもの。ほかの所には入れない */
  readonly urgent: DeadlineRow | undefined;
  /** 同じように手続きが要るものが、ほかにいくつあるか */
  readonly moreUrgent: number;
  readonly overdue: readonly DeadlineRow[];
  readonly within30Days: readonly DeadlineRow[];
  readonly withinHalfYear: readonly DeadlineRow[];
  readonly later: readonly DeadlineRow[];
}

/** すべての記録の期限を、近い順に分ける。同じ日なら名前の順 */
export function listDeadlines(entries: readonly ProductEntry[], today: CalendarDate): DeadlineList {
  const nameOf = ({ entry: { product } }: DeadlineRow) => product.nickname ?? product.name;
  // 1 つの記録の中では、もう並んでいる
  const rows = entries
    .flatMap((entry) =>
      shownDeadlines(entry.product, today).map((deadline) => ({ entry, deadline })),
    )
    .sort(
      (a, b) => a.deadline.daysLeft - b.deadline.daysLeft || JAPANESE.compare(nameOf(a), nameOf(b)),
    );
  const [urgent, ...others] = rows.filter(
    ({ deadline: { action, daysLeft } }) => action === 'renew' && daysLeft <= URGENT_WITHIN_DAYS,
  );
  const between = (from: number, to: number) =>
    rows.filter(
      (row) => row !== urgent && row.deadline.daysLeft >= from && row.deadline.daysLeft <= to,
    );
  return {
    urgent,
    moreUrgent: others.length,
    overdue: between(-Infinity, -1),
    within30Days: between(0, URGENT_WITHIN_DAYS),
    withinHalfYear: between(URGENT_WITHIN_DAYS + 1, HALF_YEAR),
    later: between(HALF_YEAR + 1, Infinity),
  };
}

const JAPANESE = new Intl.Collator('ja');

/** 「そろそろやること」の 1 行 */
export interface SoonRow {
  readonly entry: ProductEntry;
  /** メンテのやること。なければ、買うもの */
  readonly task?: CareTask;
  readonly dueOn: CalendarDate;
  /** 目安の日まで。過ぎていれば負の数 */
  readonly daysLeft: number;
}

/** 買う目安とメンテの目安が近いものと、過ぎたもの。混ぜて近い順にし、同じ日なら名前の順。買わなくなったらしいものは入れない */
export function listSoon(entries: readonly ProductEntry[], today: CalendarDate): SoonRow[] {
  const nameOf = ({ entry: { product }, task }: SoonRow) =>
    `${product.nickname ?? product.name} ${task?.name ?? ''}`;
  return entries
    .flatMap((entry): SoonRow[] => {
      if (hasCare(entry.product)) {
        return shownCare(entry.product, today).flatMap(({ task, outlook }) =>
          outlook.status === 'soon'
            ? [{ entry, task, dueOn: outlook.dueOn, daysLeft: outlook.daysLeft }]
            : [],
        );
      }
      const outlook = supplyOutlook(entry.product, today);
      if (outlook?.status !== 'soon') return [];
      return [{ entry, dueOn: outlook.dueOn, daysLeft: outlook.daysLeft }];
    })
    .sort((a, b) => a.daysLeft - b.daysLeft || JAPANESE.compare(nameOf(a), nameOf(b)));
}

/** お金の画面の、払っているものの 1 つ。1 つの記録の支払いをまとめる */
export interface PayingRow extends PayingSum {
  readonly entry: ProductEntry;
  /** いま払っている支払い。1 つ以上ある。月あたりの多い順。同じなら名前の順 */
  readonly payments: readonly Paying[];
  /** いちばん多いものを 1 としたときの、月あたりの割合。円にできなければ undefined */
  readonly share: number | undefined;
}

/** 金額が変わった記録の 1 行 */
export interface ChangeRow extends AmountChange {
  readonly entry: ProductEntry;
  readonly payment: Paying['payment'];
}

export interface MoneyList {
  /** 円。1 つでも円にできないドルがあれば undefined */
  readonly monthly: number | undefined;
  readonly yearly: number | undefined;
  /** 月あたりの多い順。同じなら名前の順 */
  readonly paying: readonly PayingRow[];
  /** いま払っているものの金額が変わった記録。新しい順。これから変わるものも入る */
  readonly changes: readonly ChangeRow[];
  /** 新しい版が書いたので額が分からず、どれにも入れていない支払いの数 */
  readonly unknown: number;
  /** ドルで払っている支払いの数 */
  readonly dollars: number;
}

/** ドルで払っている支払いの数。レートが要るかを、先に見るのにも使う */
export const dollarPayments = (items: readonly ListItem[], today: CalendarDate): number =>
  items
    .filter(({ entry }) => (entry.product.history ?? []).some(isInUsd))
    .flatMap(({ entry }) => payingOf(entry.product, today))
    .filter(isInUsd).length;

/** 多い順。円にできないものは最後 */
const byAmount = (a: number | undefined, b: number | undefined): number => (b ?? -1) - (a ?? -1);

/** 払っているものは、記録ごとに 1 つにまとめる。金額が変わった記録は、支払いごとに分けて出す */
export function listMoney(
  all: readonly ListItem[],
  today: CalendarDate,
  /** いまの、1 ドルの銭。読めていなければ渡さない */
  usdSen?: number,
): MoneyList {
  const items = all.filter(({ entry }) => !isTodo(entry));
  const nameOf = ({ product }: ProductEntry) => product.nickname ?? product.name;
  const each = items
    .flatMap(({ entry }) =>
      payingOf(entry.product, today).map((paying) => ({
        ...{ entry, paying, yen: inYen(paying.monthly, paying, usdSen) },
      })),
    )
    .sort(
      (a, b) =>
        byAmount(a.yen, b.yen) ||
        JAPANESE.compare(
          `${nameOf(a.entry)} ${a.paying.payment.name}`,
          `${nameOf(b.entry)} ${b.paying.payment.name}`,
        ),
    );
  const grouped = new Map<ProductEntry, Paying[]>();
  for (const { entry, paying } of each) {
    const found = grouped.get(entry);
    if (found) found.push(paying);
    else grouped.set(entry, [paying]);
  }
  const rows = [...grouped]
    .map(([entry, payments]) => ({ entry, payments, ...sumOf(payments, usdSen) }))
    .sort(
      (a, b) =>
        byAmount(a.monthly, b.monthly) || JAPANESE.compare(nameOf(a.entry), nameOf(b.entry)),
    );
  const most = rows[0]?.monthly ?? 0;
  const totals = totalsOf(
    items.map(({ entry }) => entry.product),
    today,
    usdSen,
  );
  return {
    monthly: totals?.monthly,
    yearly: totals?.yearly,
    paying: rows.map((row) => ({
      ...row,
      share: row.monthly === undefined ? undefined : most > 0 ? row.monthly / most : 0,
    })),
    changes: each
      .flatMap(({ entry, paying: { payment } }) =>
        amountChanges(entry.product, payment.id)
          .reverse()
          .map((change) => ({ entry, payment, ...change })),
      )
      .sort((a, b) => compare(b.on, a.on)),
    unknown: items.reduce((sum, { entry }) => sum + unknownPayments(entry.product, today), 0),
    dollars: each.filter(({ paying }) => isInUsd(paying)).length,
  };
}

/** メニューに「お金」を出すか。払ったものか、使っている資産があれば出す */
export const hasMoney = (entries: readonly ProductEntry[]): boolean =>
  hasPayments(entries) || hasAssets(entries);

/** 使っている資産が 1 つでもあるか。値段や持ち分が、まだなくても数える */
export const hasAssets = (entries: readonly ProductEntry[]): boolean =>
  entries.some((entry) => isInUse(entry) && isAsset(entry));

/**
 * 「お金」の「支払い」に出すものがあるか。使っているものに続く支払いの金額があるか、消耗品とメンテと給油に払った
 * 金額が 1 つでもあれば出す。払ったことは変わらないので、もう買わない消耗品と、手放したものも数える
 */
export const hasPayments = (entries: readonly ProductEntry[]): boolean =>
  entries.some(
    (entry) =>
      (isInUse(entry) && !isTodo(entry) && hasPrice(entry.product)) ||
      (!isDeleted(entry) && hasPaid(entry)),
  );

/** リマインダー */
export const isTodo = ({ product }: Pick<ProductEntry, 'product'>): boolean =>
  kindOf(product) === 'todo';

const hasPaid = ({ product }: ProductEntry): boolean =>
  (isSupply(product) && (product.purchases ?? []).some(({ price }) => price !== undefined)) ||
  (hasCare(product) && (product.careLog ?? []).some(({ price }) => price !== undefined)) ||
  (hasFuel(product) &&
    ((product.fuel ?? []).some(({ price }) => price !== undefined) ||
      (product.fuelYears ?? []).some(({ price }) => price > 0)));

/** 保管庫で使っている量 */
export interface VaultUsage {
  readonly products: number;
  /** 書類。消して 30 日たっていないものも入る */
  readonly files: number;
  readonly bytes: number;
}

/** この端末で開けた記録から数える。サーバーには聞かない */
export function usageOf(entries: readonly ProductEntry[]): VaultUsage {
  const files = entries.flatMap(({ product }) => product.documents.flatMap((each) => each.files));
  return {
    products: entries.length,
    files: files.length,
    bytes: files.reduce((total, { size }) => total + size, 0),
  };
}

/** 使っているものに、知らせる期限かメンテが 1 つでもあるか */
export const hasNotice = (entries: readonly ProductEntry[]): boolean =>
  entries.some(
    (entry) =>
      isInUse(entry) &&
      (deadlinesOf(entry.product).some(
        (deadline) => noticeDaysOf(entry.product, deadline).length > 0,
      ) ||
        (hasCare(entry.product) && (entry.product.care ?? []).some(isNotified))),
  );

/** 間隔のないものは、目安が出ないので知らせない */
function isNotified(task: CareTask): boolean {
  const { date, distance } = careInterval(task);
  return (date !== undefined || distance !== undefined) && careNoticeDaysOf(task).length > 0;
}

/** 使っている種類。決まった順に並べる */
export function usedKinds(items: readonly ListItem[]): Kind[] {
  const used = new Set(items.map(({ entry }) => kindOf(entry.product)));
  return (Object.keys(KINDS) as Kind[]).filter((kind) => used.has(kind));
}

/** 一覧で絞れる種類。使っている契約がなくても、解約した契約があれば「契約」を入れる */
export const filterKinds = (items: readonly ListItem[], disposed: readonly ListItem[]): Kind[] =>
  usedKinds([...items, ...disposed.filter(isContract)]);

export const isContract = ({ entry }: ListItem): boolean => kindOf(entry.product) === 'contract';

/** 使っているものが多い順。同じなら名前の順 */
export function sortVaults(
  vaults: readonly VaultChoice[],
  items: readonly ListItem[],
  nameOf: (vault: VaultChoice) => string,
): VaultChoice[] {
  const counts = new Map<string, number>();
  for (const { entry } of items) counts.set(entry.vaultId, (counts.get(entry.vaultId) ?? 0) + 1);
  const count = ({ id }: VaultChoice) => counts.get(id) ?? 0;
  return [...vaults].sort((a, b) => count(b) - count(a) || JAPANESE.compare(nameOf(a), nameOf(b)));
}

const keysOf = new WeakMap<Product | ProductEntry['product'], string[]>();

/**
 * 記録に入れた言葉の一部で探す (`searchKeys`)。索引は、メモリにだけ置く。契約と消耗品は、対象の名前と呼び名でも探す
 * @param items 消していない、すべての記録。対象も、この中から引く
 */
export function search(items: readonly ListItem[], query: string): ListItem[] {
  const entries = items.map(({ entry }) => entry);
  return items.filter(({ entry }) => {
    const { product } = entry;
    let keys = keysOf.get(product);
    if (!keys) {
      keys = searchKeys(product);
      keysOf.set(product, keys);
    }
    const linked = liveTargets(entry, entries).flatMap((target) => [
      fold(target.product.name),
      fold(target.product.nickname ?? ''),
    ]);
    return matchesSearch(linked.length > 0 ? [...keys, ...linked] : keys, query);
  });
}
