import {
  accepts,
  actionOf,
  agentText,
  type CalendarDate,
  type Cancellation,
  currentPrice,
  currentPriceEntry,
  type Deadline,
  type DeadlineAction,
  disposalOf,
  dollarProblem,
  type DollarProblem,
  type HistoryEntry,
  hidesShown,
  historyOf,
  initialMonths,
  isEqual,
  isInUsd,
  isKnownFormat,
  isPeriod,
  isSameName,
  type Kind,
  kindOf,
  type Loan,
  loanEstimate,
  MAX_DEADLINES,
  MAX_HISTORY,
  MAX_PAYMENTS,
  nextDueOn,
  noticeDaysOf,
  type Payment,
  payingOf,
  percentOfRate,
  type Product,
  rateOfPercent,
  renewDeadline,
  sameToAgent,
  twinsOf,
  unknownPayments,
  usableNotice,
  type Warranty,
  withFormat,
} from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
import { allRead } from './all-read.ts';
import { changeItems, compact, listOrNone } from './change-items.ts';
import type { AnyProduct } from './records.ts';

// 期限・支払い・記録・解約のしかた (docs/stage-6.md の「エージェントの道具」)。
// 返す項目は 1 つずつ選ぶ。形と長さは、もう確かめてある

/** 1 度に返す記録の数 */
const SHOWN_HISTORY = 20;

/** 製品なら返さない。種類のなかったころの記録と、同じ形にするため */
export function shownKind(product: AnyProduct): Kind | undefined {
  const kind = kindOf(product);
  return kind === 'product' ? undefined : kind;
}

/**
 * その支払いの記録だけにする。金額を求めるたびに、記録の全部を比べて並べ直すので、
 * 支払いと記録の多いものを 1 回の数だけ読むと、CPU の枠を超えてしまう
 */
const withHistoryOf = (product: AnyProduct, paymentId: string): AnyProduct => ({
  ...product,
  history: (product.history ?? []).filter((entry) => entry.paymentId === paymentId),
});
/** その日の金額の記録 */
function priceEntryOf(product: AnyProduct, paymentId: string, on: CalendarDate) {
  const entry = currentPriceEntry(withHistoryOf(product, paymentId), paymentId, on);
  return entry && entry.on <= on ? entry : undefined;
}
/** その日より後の、はじめの金額の記録 */
function nextPriceEntryOf(product: AnyProduct, paymentId: string, on: CalendarDate) {
  const own = withHistoryOf(product, paymentId);
  const later = own.history?.filter((entry) => entry.on > on) ?? [];
  return currentPriceEntry({ ...own, history: later }, paymentId, on);
}

/** 額には、必ず通貨を付けて返す。ドルを、円として読ませない */
const shownPrice = ({ amount, currency = 'jpy', every }: Partial<HistoryEntry> = {}) => ({
  ...(amount !== undefined && { amount, currency }),
  every,
});

/** いま払っているもの。1 つもなければ undefined */
export function payingNow(product: AnyProduct, today: CalendarDate) {
  const paying = (product.payments ?? []).flatMap((payment) =>
    payingOf({ ...withHistoryOf(product, payment.id), payments: [payment] }, today).map(
      (price) => ({ name: payment.name, ...shownPrice(price) }),
    ),
  );
  return paying.length > 0 ? paying : undefined;
}

/** 新しい版が書いた支払いは、額の単位 (通貨など) が分からない。円とみなして渡さず、払っていないとも思わせない */
const UNKNOWN_AMOUNTS = { amountsUnknown: true } as const;
/** 一覧に付ける印。いま払っているものだけを返すので、止めたものと手放したものには付けない */
export const unknownNow = (product: AnyProduct, today: CalendarDate) =>
  unknownPayments(product, today) > 0 ? UNKNOWN_AMOUNTS : {};

export function entriesOf(product: AnyProduct, today: CalendarDate) {
  const { cancellation, history } = product;
  const showsNotes = accepts(kindOf(product), 'note');
  const disposal = disposalOf(product);
  /** 額を円として渡してよいか。支払いの `amount` は、`currentPrice` が同じ決まりで外す */
  const isKnown = isKnownFormat(product);
  const isLeftOut =
    !isKnown &&
    ((product.payments ?? []).length > 0 ||
      (history ?? []).some(({ amount }) => amount !== undefined));
  return {
    ...(isLeftOut && UNKNOWN_AMOUNTS),
    deadlines: product.deadlines?.map((deadline) => {
      const { id, name, dueOn, months } = deadline;
      const action = actionOf(deadline);
      return {
        ...{ id, name, action, dueOn, months },
        nextDueOn: action === 'auto' ? nextDueOn(deadline, today) : undefined,
        noticeDays: noticeDaysOf(product, deadline),
      };
    }),
    payments: product.payments?.map((payment) => {
      const { id, name, deadlineId, stoppedOn, loan } = payment;
      const own = withHistoryOf(product, id);
      return {
        ...{ id, name, ...shownPrice(currentPrice(own, id, today)), deadlineId, stoppedOn },
        loan:
          loan && isKnown
            ? {
                ...{ balance: loan.balance, on: loan.on, ratePercent: percentOfRate(loan.rate) },
                estimate: loanEstimate(own, payment, today),
              }
            : undefined,
      };
    }),
    history:
      history &&
      historyOf(product)
        .reverse()
        .slice(0, SHOWN_HISTORY)
        .map(({ id, on, deadlineId, previousDueOn, paymentId, note, ...price }) => ({
          ...{ id, on, deadlineId, previousDueOn, paymentId },
          ...(isKnown && shownPrice(price)),
          note: showsNotes ? note : undefined,
        })),
    cancellation: cancellation && {
      ...{ web: cancellation.web, url: cancellation.url, phone: cancellation.phone },
      ...{ fee: cancellation.fee, note: cancellation.note },
    },
    disposal: disposal && {
      ...{ how: disposal.how, amount: disposal.amount, to: disposal.to },
      note: showsNotes ? disposal.note : undefined,
    },
  };
}

/** 種類によって、入れる所がない項目 */
export const LIMITED_FIELDS = [
  'maker',
  'model',
  'place',
  'purchasedOn',
  'price',
  'shop',
  'orderNumber',
  'siteUrl',
  'warranties',
  'cancellation',
  // 「人」だけに、入れる所がない
  'note',
  'links',
  'payments',
] as const;

/** この種類に入れられない項目に、値を渡しているか。空にすることと、空の並びは、断らない */
export const hasUnsupported = (
  kind: Kind,
  input: {
    readonly [
      Name in
        | (typeof LIMITED_FIELDS)[number]
        | 'manualUrl'
        | 'standard'
        | 'purchases'
        | 'stock'
        | 'stocks'
        | 'vehicle'
        | 'fuel'
        | 'asset'
        | 'currency'
        | 'lots'
        | 'trades'
        | 'dividends'
        | 'dividendLog'
        | 'benefits'
        | 'disposedOn'
        | 'disposalNote'
        | 'targetIds'
    ]?: unknown;
  } & {
    readonly renew?: EntryChanges['renew'];
    readonly history?: EntryChanges['history'];
    readonly care?: readonly { readonly distance?: unknown }[] | undefined;
    readonly careLog?: readonly { readonly odometer?: unknown }[] | undefined;
  },
): boolean => {
  const { manualUrl, renew } = input;
  const isRefused = (field: Parameters<typeof accepts>[1], value: unknown) =>
    hasValue(value) && !accepts(kind, field);
  return (
    LIMITED_FIELDS.some((name) => isRefused(name, input[name])) ||
    isRefused('documents', manualUrl) ||
    isRefused('targets', input.targetIds) ||
    [input.standard, input.purchases, input.stock, input.stocks].some((value) =>
      isRefused('purchases', value),
    ) ||
    isRefused('care', input.care) ||
    isRefused('care', input.careLog) ||
    isRefused('vehicle', input.vehicle) ||
    isRefused('fuel', input.fuel) ||
    [
      ...[input.asset, input.lots, input.trades, input.dividends, input.dividendLog],
      ...[input.benefits, input.currency],
    ].some((value) => isRefused('asset', value)) ||
    isRefused('disposal', input.disposedOn) ||
    (hasValue(input.disposalNote) && kind !== 'contract') ||
    // 家には、走行距離がない
    (input.care ?? []).some(({ distance }) => isRefused('vehicle', distance)) ||
    (input.careLog ?? []).some(({ odometer }) => isRefused('vehicle', odometer)) ||
    // 更新のメモと金額も、メモと支払いと同じに扱う
    isRefused('note', renew?.note) ||
    isRefused('payments', renew?.amount) ||
    isRefused(
      'payments',
      input.history?.map(({ amount, every }) => [amount, every]),
    )
  );
};

/** 解約のしかたは、中のどれかに値があるか */
const hasValue = (value: unknown): boolean =>
  typeof value === 'object' && value !== null
    ? Object.values(value).some(hasValue)
    : value !== undefined && value !== null;

export interface DeadlineToAdd {
  readonly name: string;
  readonly action: DeadlineAction;
  readonly dueOn: string;
  readonly months?: number | undefined;
  /** 何日前に知らせるか。[] は知らせない。なければ、名前と種類で決まる */
  readonly noticeDays?: readonly number[] | undefined;
}

export interface PaymentToAdd {
  readonly name: string;
  readonly amount: number;
  /** `amount` の通貨。なければ円 */
  readonly currency?: Currency | undefined;
  readonly every: number;
  /** この金額になった日。なければ今日 */
  readonly startsOn?: string | undefined;
  readonly loan?: LoanToSet | undefined;
}

/** ローンの、ある日の残高と金利。いつも 3 つそろえて渡す */
export interface LoanToSet {
  readonly balance: number;
  readonly on: string;
  readonly ratePercent: number;
}

/** 新しい画面が足した項目は残す */
function loanOf({ balance, on, ratePercent, ...rest }: LoanToSet, found?: Loan): Loan {
  allRead(rest);
  return {
    ...found,
    ...{ balance, on: on as CalendarDate, rate: rateOfPercent(ratePercent) },
  };
}

/** 先の日の残高では、いまの残りを出せない。前から入っているものは断らない */
const isLoanAhead = (
  loan: LoanToSet | null | undefined,
  today: CalendarDate,
  found?: Loan,
): boolean => !!loan && loan.on > today && loan.on !== found?.on;

/** 新しい記録に入れるローンの、残高の日が先か */
export const hasLoanAhead = (
  payments: readonly PaymentToAdd[] | undefined,
  today: CalendarDate,
): boolean => (payments ?? []).some(({ loan }) => isLoanAhead(loan, today));

/** null は「空にする」 */
type CancellationChange = {
  readonly [Name in keyof Cancellation]?: Cancellation[Name] | null | undefined;
};

export interface EntryChanges {
  readonly deadlines?:
    | readonly ({ readonly id?: string | undefined } & {
        readonly [Name in keyof DeadlineToAdd]?: DeadlineToAdd[Name] | undefined;
      })[]
    | undefined;
  readonly payments?: readonly PaymentChange[] | undefined;
  /** 入れ間違えた、更新と金額の記録を直す。足すことはできない */
  readonly history?:
    | readonly {
        readonly id: string;
        readonly on?: string | undefined;
        readonly amount?: number | undefined;
        readonly currency?: Currency | undefined;
        readonly every?: number | undefined;
      }[]
    | undefined;
  readonly cancellation?: CancellationChange | null | undefined;
  /** 「更新した」 */
  readonly renew?:
    | {
        readonly deadlineId: string;
        readonly dueOn: string;
        readonly on?: string | undefined;
        readonly amount?: number | undefined;
        readonly currency?: Currency | undefined;
        readonly note?: string | undefined;
      }
    | undefined;
  readonly removeDeadlineIds?: readonly string[] | undefined;
  readonly removePaymentIds?: readonly string[] | undefined;
  readonly removeHistoryIds?: readonly string[] | undefined;
}
type DeadlineChange = NonNullable<EntryChanges['deadlines']>[number];
type PaymentChange = { readonly id?: string | undefined } & {
  readonly [Name in keyof Omit<PaymentToAdd, 'loan'>]?: PaymentToAdd[Name] | undefined;
} & {
  readonly loan?: LoanToSet | null | undefined;
  readonly deadlineId?: string | null | undefined;
  readonly stoppedOn?: string | null | undefined;
};

/** 記録に入れる通貨。円なら入れない */
const currencyIn = (currency: Currency | undefined): 'usd' | undefined =>
  currency === 'usd' ? currency : undefined;

export type EntryProblem =
  | 'unknown-item'
  | 'too-many-deadlines'
  | 'too-many-payments'
  | 'too-many-history'
  /** 長さのない `auto` か、長さを渡した `end` */
  | 'deadline-months'
  /** 金額と周期の片方しか分からない */
  | 'payment-price'
  /** 同じ金額が、違う日から入っている。日付の入れ間違いは、記録のほうを直す */
  | 'price-date'
  /** 払うのをやめていない、同じ名前の支払いがもうある */
  | 'same-payment'
  /** 金額のない記録の金額か、続く支払いでない記録の周期 */
  | 'history-price'
  /** ドルの支払いの額を、通貨を付けずに渡した */
  | 'payment-currency'
  /** 更新の金額の通貨が、一緒に払う支払いと違う */
  | 'renew-currency'
  | DollarProblem
  /** 直すと、ほかの記録と同じになる */
  | 'same-history'
  | 'future-date'
  | 'not-renewable'
  | 'not-later';

/** 空にするか、消す。もう空かどうかは見ない */
export const isEmptyingEntries = (change: EntryChanges): boolean =>
  (change.payments ?? []).some(
    ({ deadlineId, stoppedOn, loan }) => deadlineId === null || stoppedOn === null || loan === null,
  ) ||
  change.cancellation === null ||
  Object.values(change.cancellation ?? {}).includes(null) ||
  [change.removeDeadlineIds, change.removePaymentIds, change.removeHistoryIds].some(
    (ids = []) => ids.length > 0,
  );

/** 消す・期限・記録の直し・支払い・更新の順に重ねる。支払いは、足した期限と直した記録の後、更新は、直した金額の後にする */
export function applyEntries(
  product: Product,
  change: EntryChanges,
  today: CalendarDate,
): Product | EntryProblem {
  const { deadlines, history, payments, renew, cancellation, ...removals } = change;
  const { removeDeadlineIds, removePaymentIds, removeHistoryIds, ...rest } = removals;
  allRead(rest);
  const steps = [
    (now: Product) => changeDeadlines(now, deadlines),
    (now: Product) => changeHistory(now, history),
    (now: Product) => changePayments(now, payments, today),
    (now: Product) => renewed(now, renew, today),
  ];
  let after: Product = compact({
    ...withoutRemoved(product, { removeDeadlineIds, removePaymentIds, removeHistoryIds }),
    cancellation: changedCancellation(product.cancellation, cancellation),
  }) as Product;
  for (const step of steps) {
    const next = step(after);
    if (typeof next === 'string') return next;
    // 後の段が、入れたばかりのドルの額を読めるように、段ごとに付け直す
    after = withFormat(next);
  }
  return dollarProblem(after, product) ?? withFormat(after);
}

/** 画面で消すのと同じにする。期限を消しても更新の記録は残し、支払いを消すと金額の記録も消す */
function withoutRemoved(
  product: Product,
  { removeDeadlineIds = [], removePaymentIds = [], removeHistoryIds = [] }: EntryChanges,
): Product {
  const { deadlines, payments, history } = product;
  // 2 台が別々に入れて、隠れているほうも消す。残すと、消したものがまた出てくる
  const removed = new Set(removeHistoryIds.flatMap((id) => [id, ...twinsOf(product, id)]));
  const isRemoved = (entry: HistoryEntry) =>
    removed.has(entry.id) ||
    (isOf(removePaymentIds, entry.paymentId) && entry.deadlineId === undefined);
  return {
    ...product,
    deadlines: deadlines && listOrNone(without(deadlines, removeDeadlineIds), deadlines),
    payments:
      payments &&
      listOrNone(
        without(payments, removePaymentIds).map((payment) =>
          isOf(removeDeadlineIds, payment.deadlineId)
            ? (compact({ ...payment, deadlineId: undefined }) as Payment)
            : payment,
        ),
        payments,
      ),
    history:
      history &&
      listOrNone(
        history
          .filter((entry) => !isRemoved(entry))
          // 更新と一緒の金額は、その 1 回に払った額として残す
          .map((entry) =>
            isOf(removePaymentIds, entry.paymentId)
              ? (compact({ ...entry, paymentId: undefined, every: undefined }) as HistoryEntry)
              : entry,
          ),
        history,
      ),
  } as Product;
}

const isOf = (ids: readonly string[], id: string | undefined): boolean =>
  id !== undefined && ids.includes(id);
const without = <Item extends { readonly id: string }>(
  items: readonly Item[],
  ids: readonly string[],
): readonly Item[] => items.filter(({ id }) => !ids.includes(id));

function changedCancellation(
  before: Cancellation | undefined,
  change: CancellationChange | null | undefined,
): Cancellation | undefined {
  if (change === null) return undefined;
  const given = Object.entries(change ?? {}).filter(([, value]) => value !== undefined);
  if (given.length === 0) return before;
  const values = given.map(
    ([name, value]) =>
      [name, sameToAgent(value, before?.[name as keyof Cancellation]) ?? undefined] as const,
  );
  const after = compact({ ...before, ...Object.fromEntries(values) });
  return Object.keys(after).length > 0 ? after : undefined;
}

function changeDeadlines(
  product: Product,
  changes: readonly DeadlineChange[] = [],
): Product | EntryProblem {
  if (changes.length === 0) return product;
  const { deadlines: before = [] } = product;
  for (const { id, action, months } of changes) {
    const found = before.find((deadline) => deadline.id === id);
    if (!found) continue;
    if (months !== undefined && (action ?? actionOf(found)) === 'end') return 'deadline-months';
    if (action === 'auto' && !isPeriod(months ?? found.months)) return 'deadline-months';
  }
  const kind = kindOf(product);
  const deadlines = changeItems(before, changes, [], (id, change, found) =>
    deadlineOf(kind, id, change, found),
  );
  if (!deadlines) return 'unknown-item';
  // 2 台の分をまとめて超えていても、直すことはできる
  if (deadlines.length > MAX_DEADLINES && deadlines.length > before.length) {
    return 'too-many-deadlines';
  }
  return { ...product, deadlines };
}

function deadlineOf(
  kind: Kind,
  id: string,
  change: Omit<DeadlineChange, 'id'>,
  found?: Deadline,
): Deadline {
  const { name: given, action, dueOn = found?.dueOn, months, noticeDays, ...rest } = change;
  allRead(rest);
  const name = sameToAgent(given, found?.name) ?? found?.name ?? '';
  // 長さのない `auto` は `renew` と見せている。長さだけを渡されても、自動で続くものに変えない
  const kept = found && months !== undefined ? actionOf(found) : found?.action;
  const length = months ?? (found ? found.months : initialMonths(kind, name));
  const deadline = {
    ...found,
    ...{ id, name, dueOn },
    action: action ?? kept,
    months: action === 'end' ? undefined : length,
  } as unknown as Deadline;
  return withNotice(deadline, noticeDays, found && noticeDaysOf({ kind }, deadline));
}

/**
 * 知らせる日を、渡されたものにする。いまと同じなら、替えない。見せた日を送り返されただけで、決まりに任せていたものを、
 * 人が選んだことにしないため
 * @param current 直すものなら、渡されなかったときに使われる日。新しく足すなら undefined
 */
export function withNotice<Item extends Deadline | Warranty>(
  item: Item,
  given: readonly number[] | undefined,
  current: readonly number[] | undefined,
): Item {
  if (!given) return item;
  const notice = usableNotice(given);
  return current && isEqual(notice, current) ? item : { ...item, notice };
}

/** 保証の、何日前に知らせるか */
export const warrantyNotice = (
  product: Pick<AnyProduct, 'kind'>,
  { notice }: Pick<Warranty, 'notice'>,
): readonly number[] =>
  noticeDaysOf(product, { item: 'warranty', name: '', action: 'end', ...(notice && { notice }) });

/**
 * 画面で直すのと同じ。2 台が別々に入れて隠れているほうは、一緒に消す。残すと、直す前のものが出てくる。
 * 見えている記録と同じにするのは断る。片方が隠れ、次に直したときに、「削除」の許可なしで消えるため
 */
function changeHistory(
  product: Product,
  changes: EntryChanges['history'] = [],
): Product | EntryProblem {
  let after = product;
  for (const { id, on, amount, currency, every, ...rest } of changes) {
    allRead(rest);
    const { history = [] } = after;
    const found = history.find((entry) => entry.id === id);
    if (!found) return 'unknown-item';
    const isPaid = found.amount !== undefined;
    const hasCycle = isPaid && found.paymentId !== undefined && found.every !== undefined;
    if ((amount !== undefined && !isPaid) || (every !== undefined && !hasCycle)) {
      return 'history-price';
    }
    if (amount !== undefined && isInUsd(found) && currency === undefined) return 'payment-currency';
    // 続く支払いでない金額は、円だけ
    if (currency === 'usd' && !hasCycle && !isInUsd(found)) return 'history-price';
    const entry = compact({
      ...found,
      ...compact({ on: on as CalendarDate | undefined, amount, every }),
      ...(amount !== undefined && { currency: currencyIn(currency) }),
    }) as HistoryEntry;
    if (isEqual(entry, found)) continue;
    // 途中で同じになった記録を消さないように、直す前のもので決める
    const hidden = twinsOf(product, id);
    after = {
      ...after,
      history: history
        .filter((other) => !hidden.includes(other.id))
        .map((other) => (other === found ? entry : other)),
    };
  }
  return hidesShown(product, after) ? 'same-history' : after;
}

function changePayments(
  product: Product,
  changes: readonly PaymentChange[] = [],
  today: CalendarDate,
): Product | EntryProblem {
  let after = product;
  // 足すものは、直した後の中身と比べる
  const ordered = [
    ...changes.filter(({ id }) => id !== undefined),
    ...changes.filter(({ id }) => id === undefined),
  ];
  // 送り直しかを見るのは、前からあるものだけ。1 度に同じものを 2 つ渡されたら、2 つにする
  const matched = new Set<string>();
  const known = new Set((product.payments ?? []).map(({ id }) => id));
  for (const change of ordered) {
    const isKnown = (id: string) => known.has(id);
    const isComparable = (id: string) => isKnown(id) && !matched.has(id);
    const next = changePayment(after, change, today, isKnown, isComparable);
    if (typeof next === 'string') return next;
    if (change.id === undefined && next.matchedId !== undefined) matched.add(next.matchedId);
    after = withFormat(next.product);
  }
  return after;
}

/** 金額は支払いに持たず、記録に足す。前の金額は消さない */
function changePayment(
  product: Product,
  change: PaymentChange,
  today: CalendarDate,
  isKnown: (id: string) => boolean,
  isComparable: (id: string) => boolean,
): { readonly product: Product; readonly matchedId: string | undefined } | EntryProblem {
  const { id, name, amount, currency, every, startsOn, ...others } = change;
  const { deadlineId, stoppedOn, loan, ...rest } = others;
  allRead(rest);
  const { deadlines = [], payments = [] } = product;
  const on = (startsOn ?? today) as CalendarDate;
  /** 1 度に足すものどうしは比べない。新しいものが始まる日までに止めるものも、もう払っていないとみなす */
  const hasSameName = (added: string) =>
    payments.some(
      (payment) =>
        isKnown(payment.id) &&
        isSameName(agentText(payment.name), added) &&
        (payment.stoppedOn === undefined || (payment.stoppedOn > today && payment.stoppedOn > on)),
    );
  const candidates = payments.filter((payment) => {
    if (id !== undefined) return payment.id === id;
    if (!isComparable(payment.id)) return false;
    // 同じ中身のものがもうあれば、送り直しとみなして足さない。止めたものは、同じとみなさない
    const isSame =
      sameToAgent(name, payment.name) === payment.name &&
      payment.deadlineId === deadlineId &&
      payment.stoppedOn === stoppedOn &&
      isEqual(payment.loan, loan ? loanOf(loan, payment.loan) : undefined);
    if (!isSame) return false;
    const price = priceEntryOf(product, payment.id, on);
    return (
      price?.amount === amount && price?.every === every && price?.currency === currencyIn(currency)
    );
  });
  // 同じ中身のものが 2 つあれば、日も同じほうを、送り直されたものとみなす
  const found =
    candidates.length > 1
      ? (candidates.find((payment) => priceEntryOf(product, payment.id, on)?.on === on) ??
        candidates[0])
      : candidates[0];
  if (id !== undefined && !found) return 'unknown-item';
  // 円に直した額か、ドルのままの額かは、数からは分からない
  if (found && id !== undefined && amount !== undefined && currency === undefined) {
    // 前の日からの額でも、いまの額としてドルを見せている。送り直しなら、同じ円の額と分かっている
    const paid = withHistoryOf(product, id);
    const shown = [on, today].map((day) => currentPriceEntry(paid, id, day));
    if (shown.some((entry) => entry && isInUsd(entry))) return 'payment-currency';
  }
  if (!found && hasSameName(name ?? '')) return 'same-payment';
  if (!found && payments.length >= MAX_PAYMENTS) return 'too-many-payments';
  if (isLoanAhead(loan, today, found?.loan)) return 'future-date';
  if (
    typeof deadlineId === 'string' &&
    deadlineId !== found?.deadlineId &&
    !deadlines.some((deadline) => deadline.id === deadlineId)
  ) {
    return 'unknown-item';
  }
  const payment = compact({
    ...found,
    id: found?.id ?? crypto.randomUUID(),
    name: sameToAgent(name, found?.name) ?? found?.name,
    deadlineId: deadlineId === undefined ? found?.deadlineId : (deadlineId ?? undefined),
    stoppedOn: stoppedOn === undefined ? found?.stoppedOn : (stoppedOn ?? undefined),
    loan: loan === undefined ? found?.loan : loan ? loanOf(loan, found?.loan) : undefined,
  }) as Payment;
  const changed = {
    ...product,
    payments: found
      ? payments.map((other) => (other === found ? payment : other))
      : [...payments, payment],
  };
  const matchedId = found?.id;
  if (amount === undefined && every === undefined) return { product: changed, matchedId };
  const given = { amount, currency, every };
  const priced = withPrice(changed, payment.id, on, given, startsOn !== undefined);
  return typeof priced === 'string' ? priced : { product: priced, matchedId };
}

/**
 * その日からの金額にする。片方だけなら、もう片方はその日の値のまま。もう同じなら、何も足さない。
 * 日を渡されて、同じ金額が違う日から入っていれば断る。日付を直すつもりのものを、黙って捨てるか、
 * 記録を増やすだけにしないため
 */
function withPrice(
  product: Product,
  paymentId: string,
  on: CalendarDate,
  given: Pick<PaymentChange, 'amount' | 'currency' | 'every'>,
  isDateGiven: boolean,
): Product | EntryProblem {
  const before = priceEntryOf(product, paymentId, on);
  const [amount, every] = [given.amount ?? before?.amount, given.every ?? before?.every];
  // 額を渡さなければ、通貨も前のまま
  const currency = given.amount === undefined ? before?.currency : currencyIn(given.currency);
  if (
    before &&
    before.amount === amount &&
    before.every === every &&
    before.currency === currency
  ) {
    return isDateGiven && before.on !== on ? 'price-date' : product;
  }
  const next = isDateGiven ? nextPriceEntryOf(product, paymentId, on) : undefined;
  // 更新の記録の前に、同じ金額の時期があるのは、入れ間違いではない
  if (
    next &&
    next.previousDueOn === undefined &&
    (amount ?? next.amount) === next.amount &&
    (amount === undefined || currency === next.currency) &&
    (every ?? next.every) === next.every
  ) {
    return 'price-date';
  }
  if (amount === undefined || every === undefined) return 'payment-price';
  const { history = [] } = product;
  if (history.length >= MAX_HISTORY) return 'too-many-history';
  const entry = compact({
    ...{ id: crypto.randomUUID(), on, paymentId, amount, currency, every },
  }) as HistoryEntry;
  return { ...product, history: [...history, entry] };
}

/** 画面の「更新した」と同じ。一緒に払う支払いがあれば、その金額の記録にもする */
function renewed(
  product: Product,
  renewal: EntryChanges['renew'],
  today: CalendarDate,
): Product | EntryProblem {
  if (!renewal) return product;
  const { deadlineId, dueOn: renewedTo, on, amount, currency, note, ...rest } = renewal;
  allRead(rest);
  const deadline = product.deadlines?.find(({ id }) => id === deadlineId);
  if (!deadline) return 'unknown-item';
  const dueOn = renewedTo as CalendarDate;
  if (deadline.dueOn === dueOn && isRecorded(product, renewal)) return product;
  const linked = payingOf(product, today).find(({ payment }) => payment.deadlineId === deadlineId);
  if (amount !== undefined) {
    if (currency === undefined && linked?.currency === 'usd') return 'payment-currency';
    if (currencyIn(currency) !== linked?.currency) return 'renew-currency';
  }
  const paid = amount ?? linked?.amount;
  const entry = compact({
    ...{ id: crypto.randomUUID(), deadlineId, dueOn, on: on ?? today },
    ...{ paymentId: linked?.payment.id, amount: paid, every: linked?.every, note },
    currency: linked?.currency,
  }) as Parameters<typeof renewDeadline>[1];
  return renewDeadline(product, entry, product.editedAt);
}

/** 送り直しか。いまの期限に進めた記録が、渡されたものと同じ。更新した日は、前後していることがある */
function isRecorded(product: Product, renewal: NonNullable<EntryChanges['renew']>): boolean {
  const last = historyOf(product)
    .filter(({ deadlineId }) => deadlineId === renewal.deadlineId)
    .reduce<HistoryEntry | undefined>((latest, entry) => {
      const { previousDueOn } = entry;
      if (previousDueOn === undefined || previousDueOn >= renewal.dueOn) return latest;
      return (latest?.previousDueOn ?? '') > previousDueOn ? latest : entry;
    }, undefined);
  return (
    last !== undefined &&
    (renewal.amount === undefined || last.currency === currencyIn(renewal.currency)) &&
    (['on', 'amount', 'note'] as const).every(
      (name) =>
        renewal[name] === undefined || sameToAgent(renewal[name], last[name]) === last[name],
    )
  );
}

/** 新しい記録に入れる期限と支払い。1 つもなければ、項目を作らない */
export function newEntries(
  kind: Kind,
  deadlines: readonly DeadlineToAdd[] = [],
  payments: readonly PaymentToAdd[] = [],
  today: CalendarDate,
): Pick<Product, 'deadlines' | 'payments' | 'history'> {
  const priced = payments.map((payment) => {
    const { name, amount, currency, every, startsOn = today, loan, ...rest } = payment;
    allRead(rest);
    const paymentId = crypto.randomUUID();
    const on = startsOn as CalendarDate;
    return {
      payment: { id: paymentId, name, ...(loan && { loan: loanOf(loan) }) },
      entry: {
        ...{ id: crypto.randomUUID(), on, paymentId, amount },
        ...(currency === 'usd' && { currency }),
        every,
      },
    };
  });
  return {
    ...(deadlines.length > 0 && {
      deadlines: deadlines.map(
        (deadline) => compact(deadlineOf(kind, crypto.randomUUID(), deadline)) as Deadline,
      ),
    }),
    ...(priced.length > 0 && {
      payments: priced.map(({ payment }) => payment),
      history: priced.map(({ entry }) => entry),
    }),
  };
}
