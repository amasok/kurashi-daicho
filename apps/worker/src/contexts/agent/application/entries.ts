import {
  accepts,
  actionOf,
  type CalendarDate,
  type Cancellation,
  careId,
  currentPrice,
  type Deadline,
  type DeadlineAction,
  disposalOf,
  type HistoryEntry,
  historyOf,
  initialMonths,
  isEqual,
  isPeriod,
  type Kind,
  kindOf,
  MAX_DEADLINES,
  MAX_HISTORY,
  MAX_PAYMENTS,
  nextDueOn,
  type Payment,
  type PaymentItem,
  payingOf,
  type Product,
  renewDeadline,
  sameToAgent,
  twinsOf,
} from '@torisetsu/domain/library';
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
const priceOf = (product: AnyProduct, paymentId: string, on: CalendarDate) =>
  currentPrice(withHistoryOf(product, paymentId), paymentId, on);

/** いま払っているもの。1 つもなければ undefined */
export function payingNow(product: AnyProduct, today: CalendarDate) {
  const paying = (product.payments ?? []).flatMap((payment) =>
    payingOf({ ...withHistoryOf(product, payment.id), payments: [payment] }, today).map(
      ({ amount, every }) => ({ name: payment.name, amount, every }),
    ),
  );
  return paying.length > 0 ? paying : undefined;
}

export function entriesOf(product: AnyProduct, today: CalendarDate) {
  const { cancellation, history } = product;
  const showsNotes = accepts(kindOf(product), 'note');
  const disposal = disposalOf(product);
  return {
    deadlines: product.deadlines?.map((deadline) => {
      const { id, name, dueOn, months } = deadline;
      const action = actionOf(deadline);
      return {
        ...{ id, name, action, dueOn, months },
        nextDueOn: action === 'auto' ? nextDueOn(deadline, today) : undefined,
      };
    }),
    payments: product.payments?.map(({ id, name, deadlineId, stoppedOn, items = [] }) => {
      const { amount, every } = priceOf(product, id, today) ?? {};
      return {
        ...{ id, name, amount, every, deadlineId, stoppedOn },
        items:
          items.length > 0
            ? items.map((item) => ({ id: item.id, name: item.name, amount: item.amount }))
            : undefined,
      };
    }),
    history:
      history &&
      historyOf(product)
        .reverse()
        .slice(0, SHOWN_HISTORY)
        .map(({ id, on, deadlineId, previousDueOn, paymentId, amount, every, note }) => ({
          ...{ id, on, deadlineId, previousDueOn, paymentId, amount, every },
          note: showsNotes ? note : undefined,
        })),
    cancellation: cancellation && {
      ...{ web: cancellation.web, url: cancellation.url, phone: cancellation.phone },
      ...{ fee: cancellation.fee, note: cancellation.note },
    },
    disposal: disposal && { how: disposal.how, amount: disposal.amount, to: disposal.to },
  };
}

/** 種類によって、入れる所がない項目 */
export const LIMITED_FIELDS = [
  'maker',
  'model',
  'place',
  'purchasedOn',
  'price',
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
    [input.standard, input.purchases, input.stock, input.stocks].some((value) =>
      isRefused('purchases', value),
    ) ||
    isRefused('care', input.care) ||
    isRefused('care', input.careLog) ||
    isRefused('vehicle', input.vehicle) ||
    isRefused('fuel', input.fuel) ||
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
}

export interface PaymentToAdd {
  readonly name: string;
  readonly amount: number;
  readonly every: number;
  /** この金額になった日。なければ今日 */
  readonly startsOn?: string | undefined;
  readonly items?: readonly PaymentItemToPut[] | undefined;
}

/** 内訳。`id` は、前からあるものを残すときだけ付ける */
interface PaymentItemToPut {
  readonly id?: string | undefined;
  readonly name: string;
  readonly amount?: number | undefined;
}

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
        readonly note?: string | undefined;
      }
    | undefined;
  readonly removeDeadlineIds?: readonly string[] | undefined;
  readonly removePaymentIds?: readonly string[] | undefined;
  readonly removeHistoryIds?: readonly string[] | undefined;
}
type DeadlineChange = NonNullable<EntryChanges['deadlines']>[number];
type PaymentChange = { readonly id?: string | undefined } & {
  readonly [Name in keyof PaymentToAdd]?: PaymentToAdd[Name] | undefined;
} & {
  readonly deadlineId?: string | null | undefined;
  readonly stoppedOn?: string | null | undefined;
};

export type EntryProblem =
  | 'unknown-item'
  | 'too-many-deadlines'
  | 'too-many-payments'
  | 'too-many-history'
  /** 長さのない `auto` か、長さを渡した `end` */
  | 'deadline-months'
  /** 金額と周期の片方しか分からない */
  | 'payment-price'
  /** 金額のない記録の金額か、続く支払いでない記録の周期 */
  | 'history-price'
  | 'not-renewable'
  | 'not-later';

/** 空にするか、消す。もう空かどうかは見ない */
export const isEmptyingEntries = (change: EntryChanges): boolean =>
  (change.payments ?? []).some(
    ({ deadlineId, stoppedOn }) => deadlineId === null || stoppedOn === null,
  ) ||
  change.cancellation === null ||
  Object.values(change.cancellation ?? {}).includes(null) ||
  [change.removeDeadlineIds, change.removePaymentIds, change.removeHistoryIds].some(
    (ids = []) => ids.length > 0,
  );

/**
 * 渡された内訳の 1 つずつに、前からあるものを当てる。id がなければ、同じ名前のものにする
 * @returns ない id があれば undefined
 */
function matchItems(
  before: readonly PaymentItem[],
  given: readonly PaymentItemToPut[],
):
  | readonly { readonly put: PaymentItemToPut; readonly found: PaymentItem | undefined }[]
  | undefined {
  const byId = given.map(({ id }) => before.find((item) => item.id === id));
  if (given.some(({ id }, index) => id !== undefined && !byId[index])) return undefined;
  const left = before.filter((item) => !byId.includes(item));
  return given.map((put, index) => {
    if (put.id !== undefined) return { put, found: byId[index] };
    const same = left.findIndex((item) => sameToAgent(put.name, item.name) === item.name);
    return { put, found: same < 0 ? undefined : left.splice(same, 1)[0] };
  });
}

/** 前からある内訳か、その金額がなくなるか。並びを丸ごと渡すので、いまの記録と比べて決める */
export const losesPaymentItems = (product: Product, { payments = [] }: EntryChanges): boolean =>
  payments.some(({ id, items }) => {
    const { items: before = [] } = product.payments?.find((payment) => payment.id === id) ?? {};
    const matched = items && matchItems(before, items);
    if (!matched) return false;
    return before.some((item) => {
      const kept = matched.find(({ found }) => found === item);
      return !kept || (item.amount !== undefined && kept.put.amount === undefined);
    });
  });

/** @returns ない id があれば 'unknown-item' */
function changedPaymentItems(
  before: Payment['items'],
  given: readonly PaymentItemToPut[] | undefined,
): Payment['items'] | 'unknown-item' {
  if (!given) return before;
  const matched = matchItems(before ?? [], given);
  if (!matched) return 'unknown-item';
  const items = matched.map(
    ({ put, found }) =>
      compact({
        ...found,
        id: found?.id ?? careId(crypto.randomUUID()),
        name: sameToAgent(put.name, found?.name),
        amount: put.amount,
      }) as PaymentItem,
  );
  return listOrNone(items, before);
}

/** 消す・期限・記録の直し・支払い・更新の順に重ねる。支払いは、足した期限と直した記録の後、更新は、直した金額の後にする */
export function applyEntries(
  product: Product,
  change: EntryChanges,
  today: CalendarDate,
): Product | EntryProblem {
  const steps = [
    (now: Product) => changeDeadlines(now, change.deadlines),
    (now: Product) => changeHistory(now, change.history),
    (now: Product) => changePayments(now, change.payments, today),
    (now: Product) => renewed(now, change.renew, today),
  ];
  let after: Product = compact({
    ...withoutRemoved(product, change),
    cancellation: changedCancellation(product.cancellation, change.cancellation),
  }) as Product;
  for (const step of steps) {
    const next = step(after);
    if (typeof next === 'string') return next;
    after = next;
  }
  return after;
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

function deadlineOf(kind: Kind, id: string, change: DeadlineChange, found?: Deadline): Deadline {
  const { dueOn = found?.dueOn, months } = change;
  const name = sameToAgent(change.name, found?.name) ?? found?.name ?? '';
  // 長さのない `auto` は `renew` と見せている。長さだけを渡されても、自動で続くものに変えない
  const kept = found && months !== undefined ? actionOf(found) : found?.action;
  const length = months ?? (found ? found.months : initialMonths(kind, name));
  return {
    ...found,
    ...{ id, name, dueOn },
    action: change.action ?? kept,
    months: change.action === 'end' ? undefined : length,
  } as unknown as Deadline;
}

/** 画面で直すのと同じ。2 台が別々に入れて隠れているほうは、一緒に消す。残すと、直す前のものが出てくる */
function changeHistory(
  product: Product,
  changes: EntryChanges['history'] = [],
): Product | EntryProblem {
  let after = product;
  for (const { id, on, amount, every } of changes) {
    const { history = [] } = after;
    const found = history.find((entry) => entry.id === id);
    if (!found) return 'unknown-item';
    const isPaid = found.amount !== undefined;
    const hasCycle = isPaid && found.paymentId !== undefined && found.every !== undefined;
    if ((amount !== undefined && !isPaid) || (every !== undefined && !hasCycle)) {
      return 'history-price';
    }
    const entry = {
      ...found,
      ...compact({ on: on as CalendarDate | undefined, amount, every }),
    };
    // 直した後で、ほかの記録と同じになることがある。送り直しで、それを消さない
    if (isEqual(entry, found)) continue;
    const hidden = twinsOf(after, id);
    after = {
      ...after,
      history: history
        .filter((other) => !hidden.includes(other.id))
        .map((other) => (other === found ? entry : other)),
    };
  }
  return after;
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
    const next = changePayment(after, change, today, (id) => known.has(id) && !matched.has(id));
    if (typeof next === 'string') return next;
    if (change.id === undefined && next.matchedId !== undefined) matched.add(next.matchedId);
    after = next.product;
  }
  return after;
}

/** 金額は支払いに持たず、記録に足す。前の金額は消さない */
function changePayment(
  product: Product,
  { id, name, amount, every, startsOn, deadlineId, stoppedOn, items: given }: PaymentChange,
  today: CalendarDate,
  isComparable: (id: string) => boolean,
): { readonly product: Product; readonly matchedId: string | undefined } | EntryProblem {
  const { deadlines = [], payments = [] } = product;
  const on = (startsOn ?? today) as CalendarDate;
  const found = payments.find((payment) => {
    if (id !== undefined) return payment.id === id;
    if (!isComparable(payment.id)) return false;
    // 同じ中身のものがもうあれば、送り直しとみなして足さない。止めたものは、同じとみなさない
    const price = priceOf(product, payment.id, on);
    const isSamePrice = price?.amount === amount && price?.every === every;
    const isSame = payment.deadlineId === deadlineId && payment.stoppedOn === stoppedOn;
    const isSameName = sameToAgent(name, payment.name) === payment.name;
    return isSameName && isSamePrice && isSame && hasSameItems(payment.items, given);
  });
  if (id !== undefined && !found) return 'unknown-item';
  if (!found && payments.length >= MAX_PAYMENTS) return 'too-many-payments';
  if (
    typeof deadlineId === 'string' &&
    deadlineId !== found?.deadlineId &&
    !deadlines.some((deadline) => deadline.id === deadlineId)
  ) {
    return 'unknown-item';
  }
  const items = changedPaymentItems(found?.items, given);
  if (items === 'unknown-item') return items;
  const payment = compact({
    ...found,
    id: found?.id ?? crypto.randomUUID(),
    name: sameToAgent(name, found?.name) ?? found?.name,
    deadlineId: deadlineId === undefined ? found?.deadlineId : (deadlineId ?? undefined),
    stoppedOn: stoppedOn === undefined ? found?.stoppedOn : (stoppedOn ?? undefined),
    items,
  }) as Payment;
  const changed = {
    ...product,
    payments: found
      ? payments.map((other) => (other === found ? payment : other))
      : [...payments, payment],
  };
  const matchedId = found?.id;
  if (amount === undefined && every === undefined) return { product: changed, matchedId };
  const priced = withPrice(changed, payment.id, on, { amount, every });
  return typeof priced === 'string' ? priced : { product: priced, matchedId };
}

/** 送り直しかを見るときの、内訳の比べ方。渡されていなければ、違うとはみなさない */
const hasSameItems = (
  held: Payment['items'] = [],
  given: readonly PaymentItemToPut[] | undefined,
): boolean =>
  given === undefined ||
  (held.length === given.length &&
    held.every(({ name, amount }, index) => {
      const put = given[index];
      return put && sameToAgent(put.name, name) === name && put.amount === amount;
    }));

/** その日からの金額にする。片方だけなら、もう片方はその日の値のまま。もう同じなら、何も足さない */
function withPrice(
  product: Product,
  paymentId: string,
  on: CalendarDate,
  given: { readonly amount: number | undefined; readonly every: number | undefined },
): Product | EntryProblem {
  const before = priceOf(product, paymentId, on);
  const [amount, every] = [given.amount ?? before?.amount, given.every ?? before?.every];
  if (amount === undefined || every === undefined) return 'payment-price';
  if (before?.amount === amount && before.every === every) return product;
  const { history = [] } = product;
  if (history.length >= MAX_HISTORY) return 'too-many-history';
  const entry = { id: crypto.randomUUID(), on, paymentId, amount, every };
  return { ...product, history: [...history, entry] };
}

/** 画面の「更新した」と同じ。一緒に払う支払いがあれば、その金額の記録にもする */
function renewed(
  product: Product,
  renewal: EntryChanges['renew'],
  today: CalendarDate,
): Product | EntryProblem {
  if (!renewal) return product;
  const { deadlineId, amount, note } = renewal;
  const deadline = product.deadlines?.find(({ id }) => id === deadlineId);
  if (!deadline) return 'unknown-item';
  const dueOn = renewal.dueOn as CalendarDate;
  if (deadline.dueOn === dueOn && isRecorded(product, renewal)) return product;
  const linked = payingOf(product, today).find(({ payment }) => payment.deadlineId === deadlineId);
  const paid = amount ?? linked?.amount;
  const entry = compact({
    ...{ id: crypto.randomUUID(), deadlineId, dueOn, on: renewal.on ?? today },
    ...{ paymentId: linked?.payment.id, amount: paid, every: linked?.every, note },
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
    (['on', 'amount', 'note'] as const).every(
      (name) =>
        renewal[name] === undefined || sameToAgent(renewal[name], last[name]) === last[name],
    )
  );
}

const newPaymentItems = (given: readonly PaymentItemToPut[] = []): Payment['items'] =>
  given.length === 0
    ? undefined
    : given.map(({ name, amount }) => ({
        ...{ id: careId(crypto.randomUUID()), name },
        ...(amount !== undefined && { amount }),
      }));

/** 新しい記録に入れる期限と支払い。1 つもなければ、項目を作らない */
export function newEntries(
  kind: Kind,
  deadlines: readonly DeadlineToAdd[] = [],
  payments: readonly PaymentToAdd[] = [],
  today: CalendarDate,
): Pick<Product, 'deadlines' | 'payments' | 'history'> {
  const priced = payments.map(({ name, amount, every, startsOn = today, items: given }) => {
    const paymentId = crypto.randomUUID();
    const on = startsOn as CalendarDate;
    const items = newPaymentItems(given);
    return {
      payment: { id: paymentId, name, ...(items && { items }) },
      entry: { id: crypto.randomUUID(), on, paymentId, amount, every },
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
