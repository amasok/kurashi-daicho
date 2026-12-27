import {
  accepts,
  type CalendarDate,
  type Cancellation,
  type Deadline,
  type DeadlineAction,
  initialMonths,
  type Kind,
  kindOf,
  markChecked,
  MAX_NOTE_LENGTH,
  MAX_PRICE,
  MAX_SHORT_NOTE_LENGTH,
  MAX_TEXT_LENGTH,
  NOTICE_WHEN_CHOSEN,
  parseCalendarDate,
  parseProduct,
  type Product,
  PRODUCT_FORMAT,
  readLinkUrl,
  settled,
  type Warranty,
  type WarrantyType,
} from '@torisetsu/domain/library';

/** 保証の入力。日付は、入れていなければ空 */
export interface WarrantyInput {
  readonly id: string;
  readonly type: WarrantyType;
  readonly startsOn: string;
  /** 終わりの決め方。`none` は、この保証がない */
  readonly term: 'none' | 'date' | number;
  readonly endsOn: string;
}

/** 解約のしかたの入力 */
export interface CancellationInput {
  /** 空なら、分からない */
  readonly web: '' | 'yes' | 'no';
  readonly url: string;
  readonly phone: string;
  readonly fee: string;
  readonly note: string;
}

/** 登録のときにだけ入れる、はじめの期限と支払い。後からは、詳細の画面で 1 つずつ直す */
export interface FirstEntries {
  /** 保存に失敗して押し直しても、同じ ID のままにする */
  readonly ids: { readonly deadline: string; readonly payment: string; readonly history: string };
  readonly dueOn: string;
  readonly amount: string;
  /** 何か月ごとに払うか */
  readonly every: 1 | 12;
  /** 自動で続くものを、更新の前に知らせる */
  readonly notifies: boolean;
  /** 金額の記録を始める日 */
  readonly today: CalendarDate;
}

/** 登録のときに日付を聞く期限。保証のある製品には聞かない */
export const FIRST_DEADLINES: Partial<
  Record<Kind, { readonly name: string; readonly action: DeadlineAction }>
> = {
  car: { name: '車検', action: 'renew' },
  home: { name: '点検', action: 'renew' },
  contract: { name: '更新日', action: 'auto' },
  person: { name: '有効期限', action: 'renew' },
};

/** 画面で入れるもの。どれも文字列のまま持つ */
export interface ProductInput {
  /** 直すときは使わない。種類は、入れた後に変えられない */
  readonly kind: Kind;
  readonly name: string;
  readonly nickname: string;
  readonly maker: string;
  readonly model: string;
  readonly purchasedOn: string;
  readonly price: string;
  readonly note: string;
  readonly siteUrl: string;
  readonly warranties: readonly WarrantyInput[];
  readonly cancellation: CancellationInput;
  /** 直すときは null */
  readonly first: FirstEntries | null;
}

/** 空にして保存したら、なくす項目 */
const ENTERED = [
  'nickname',
  'maker',
  'model',
  'purchasedOn',
  'price',
  'note',
  'siteUrl',
  'cancellation',
] as const;

export const blankWarranty = (type: WarrantyType): WarrantyInput => ({
  id: crypto.randomUUID(),
  type,
  startsOn: '',
  term: 'none',
  endsOn: '',
});

/** 新しく登録するときの、空の入力 */
export const newInput = (kind: Kind, today: CalendarDate): ProductInput => ({
  ...toInput(null),
  kind,
  ...(!accepts(kind, 'warranties') && { warranties: [] }),
  first: {
    ids: {
      deadline: crypto.randomUUID(),
      payment: crypto.randomUUID(),
      history: crypto.randomUUID(),
    },
    ...{ dueOn: '', amount: '', every: 1, notifies: false, today },
  },
});

/** 画面には、メーカーの保証の欄をいつも 1 つ出す。種類に合わない項目は、画面で直せないので空にする */
export function toInput(product: Product | null): ProductInput {
  const warranties = (product?.warranties ?? []).map(
    ({ id, type, startsOn, months, endsOn }): WarrantyInput => ({
      id,
      type,
      startsOn: startsOn ?? '',
      term: months ?? 'date',
      endsOn: endsOn ?? '',
    }),
  );
  const maker = warranties.find(({ type }) => type === 'maker') ?? blankWarranty('maker');
  const { web, url, phone, fee, note } = product?.cancellation ?? {};
  const kind = kindOf(product ?? {});
  return {
    kind,
    name: product?.name ?? '',
    nickname: product?.nickname ?? '',
    maker: product?.maker ?? '',
    model: product?.model ?? '',
    purchasedOn: product?.purchasedOn ?? '',
    price: product?.price === undefined ? '' : String(product.price),
    note: accepts(kind, 'note') ? (product?.note ?? '') : '',
    siteUrl: accepts(kind, 'siteUrl') ? (product?.siteUrl ?? '') : '',
    warranties: accepts(kind, 'warranties')
      ? [maker, ...warranties.filter(({ id }) => id !== maker.id)]
      : [],
    cancellation: {
      web: web === undefined ? '' : web ? 'yes' : 'no',
      url: url ?? '',
      phone: phone ?? '',
      fee: fee ?? '',
      note: note ?? '',
    },
    first: null,
  };
}

/** 決まりに合う保証。入れていないか、足りなければ undefined */
export function toWarranty(input: WarrantyInput): Warranty | undefined {
  const startsOn = parseCalendarDate(input.startsOn);
  const from = { id: input.id, type: input.type, ...(startsOn && { startsOn }) };
  if (typeof input.term === 'number') return { ...from, months: input.term };
  const endsOn = input.term === 'date' ? parseCalendarDate(input.endsOn) : undefined;
  return endsOn && { ...from, endsOn };
}

/**
 * 購入価格を読む。全角の数字、3 桁ごとのカンマ、「¥」「円」があってもよい。
 * 「12,80」のように、数を打ち間違えていそうなものは読まない
 * @returns 読めなければ undefined
 */
export function parsePrice(text: string): number | undefined {
  // 日本語のキーボードでは、¥ が \ として入ることがある
  const [, digits] =
    /^[¥\\]?\s*(\d+|\d{1,3}(?:,\d{3})+)\s*円?$/.exec(text.normalize('NFKC').trim()) ?? [];
  const price = Number(digits?.replaceAll(',', ''));
  return price <= MAX_PRICE ? price : undefined;
}

/**
 * 入力を製品に重ねる。画面に出していない項目・保証・書類は、そのまま残す。種類に合わない項目は、
 * 渡されても入れず、前から入っていれば残す。人が見て保存したので、エージェントが入れた項目も、
 * 確かめたことにする
 * @returns 決まりに合わなければ null
 */
export function applyInput(base: Product | null, input: ProductInput, now: number): Product | null {
  const kind = base ? kindOf(base) : input.kind;
  const warranties = new Map(base?.warranties.map((warranty) => [warranty.id, warranty]));
  for (const entered of accepts(kind, 'warranties') ? input.warranties : []) {
    if (entered.term === 'none') {
      warranties.delete(entered.id);
      continue;
    }
    const warranty = toWarranty(entered);
    if (!warranty || !isDateOrBlank(entered.startsOn)) return null;
    const kept = omit(warranties.get(entered.id), 'startsOn', 'months', 'endsOn');
    warranties.set(entered.id, { ...kept, ...warranty });
  }
  if (!isDateOrBlank(input.purchasedOn)) return null;
  const purchasedOn = parseCalendarDate(input.purchasedOn);
  const price = parsePrice(input.price);
  if (price === undefined && input.price.trim() !== '') return null;
  const { url: siteUrl } = readLinkUrl(input.siteUrl);
  if (siteUrl === undefined && input.siteUrl.trim() !== '') return null;
  const [nickname, maker, model, note] = [
    input.nickname.trim(),
    input.maker.trim(),
    input.model.trim(),
    input.note.trim(),
  ];
  const cancellation = toCancellation(base?.cancellation, input.cancellation);
  if (cancellation === null) return null;
  const first = base || !input.first ? {} : toFirstEntries(kind, input.first);
  if (first === null) return null;
  const entered: Partial<Product> = {
    ...(nickname && { nickname }),
    ...(maker && { maker }),
    ...(model && { model }),
    ...(purchasedOn && { purchasedOn }),
    ...(price !== undefined && { price }),
    ...(note && { note }),
    ...(siteUrl !== undefined && { siteUrl }),
    ...(cancellation && { cancellation }),
  };
  const used = ENTERED.filter((name) => accepts(kind, name));
  const product: Product = {
    documents: [],
    // 消されていたものを直して保存するのは、戻すこと
    ...(omit(base ?? undefined, ...used, 'deletedAt') as Partial<Product>),
    format: PRODUCT_FORMAT,
    ...(!base && kind !== 'product' && { kind }),
    name: input.name.trim(),
    ...pick(entered, used),
    ...first,
    warranties: [...warranties.values()],
    editedAt: now,
  };
  // 公式サイトを替えたら、前のサイトの画像はもう待たない
  return parseProduct(JSON.stringify(product)).status === 'editable'
    ? settled(markChecked(product))
    : null;
}

/** @returns 何も入っていなければ undefined、決まりに合わなければ null */
function toCancellation(
  before: Cancellation | undefined,
  input: CancellationInput,
): Cancellation | null | undefined {
  const { url } = readLinkUrl(input.url);
  if (url === undefined && input.url.trim() !== '') return null;
  const [phone, fee, note] = [input.phone.trim(), input.fee.trim(), input.note.trim()];
  // 前から入っている長いものは、断らずに残す
  const isTooLong = (text: string, length: number, old: string | undefined) =>
    text.length > length && text !== old?.trim();
  if (
    isTooLong(phone, MAX_TEXT_LENGTH, before?.phone) ||
    isTooLong(fee, MAX_SHORT_NOTE_LENGTH, before?.fee) ||
    isTooLong(note, MAX_SHORT_NOTE_LENGTH, before?.note)
  ) {
    return null;
  }
  const cancellation: Cancellation = {
    ...omit(before, 'web', 'url', 'phone', 'fee', 'note'),
    ...(input.web !== '' && { web: input.web === 'yes' }),
    ...(url !== undefined && { url }),
    ...(phone && { phone }),
    ...(fee && { fee }),
    ...(note && { note }),
  };
  return Object.keys(cancellation).length > 0 ? cancellation : undefined;
}

/** 登録と一緒に入れる、期限と支払い。入れていないものは作らない */
function toFirstEntries(
  kind: Kind,
  { ids, dueOn: text, amount: price, every, notifies, today }: FirstEntries,
): Pick<Product, 'deadlines' | 'payments' | 'history'> | null {
  const dueOn = parseCalendarDate(text);
  if (!dueOn && text !== '') return null;
  const form = FIRST_DEADLINES[kind];
  const amount = accepts(kind, 'payments') ? parsePrice(price) : undefined;
  if (amount === undefined && price.trim() !== '' && accepts(kind, 'payments')) return null;
  // 契約は、払う間隔で更新される
  const months = form?.action === 'auto' ? every : form && initialMonths(kind, form.name);
  const deadline: Deadline | undefined = form &&
    dueOn && {
      id: ids.deadline,
      ...form,
      dueOn,
      ...(months !== undefined && { months }),
      ...(form.action === 'auto' && notifies && { notice: NOTICE_WHEN_CHOSEN }),
    };
  const payment = {
    id: ids.payment,
    name: every === 1 ? '月額' : '年額',
    ...(deadline && { deadlineId: deadline.id }),
  };
  return {
    ...(deadline && { deadlines: [deadline] }),
    ...(amount !== undefined && {
      payments: [payment],
      history: [{ id: ids.history, on: today, paymentId: ids.payment, amount, every }],
    }),
  };
}

/** 決まりに合わない、はじめの項目。`id` は、保証のとき */
export function firstMistake(input: ProductInput): {
  readonly item:
    | 'name'
    | 'amount'
    | 'dueOn'
    | 'purchasedOn'
    | 'startsOn'
    | 'endsOn'
    | 'price'
    | 'note'
    | 'siteUrl'
    | 'leaveUrl';
  readonly id?: string;
} | null {
  if (input.name.trim() === '') return { item: 'name' };
  const { amount, dueOn } = input.first ?? { amount: '', dueOn: '' };
  if (amount.trim() !== '' && parsePrice(amount) === undefined) return { item: 'amount' };
  if (!isDateOrBlank(dueOn)) return { item: 'dueOn' };
  if (!isDateOrBlank(input.purchasedOn)) return { item: 'purchasedOn' };
  for (const warranty of input.warranties) {
    if (warranty.term === 'none') continue;
    if (!isDateOrBlank(warranty.startsOn)) return { item: 'startsOn', id: warranty.id };
    if (!toWarranty(warranty)) return { item: 'endsOn', id: warranty.id };
  }
  if (input.price.trim() !== '' && parsePrice(input.price) === undefined) return { item: 'price' };
  if (input.note.trim().length > MAX_NOTE_LENGTH) return { item: 'note' };
  if (input.siteUrl.trim() !== '' && readLinkUrl(input.siteUrl).problem) return { item: 'siteUrl' };
  const { url } = input.cancellation;
  if (url.trim() !== '' && readLinkUrl(url).problem) return { item: 'leaveUrl' };
  return null;
}

export const isDateOrBlank = (text: string): text is CalendarDate | '' =>
  text === '' || parseCalendarDate(text) !== undefined;

function omit(value: object | undefined, ...names: string[]): object {
  return Object.fromEntries(Object.entries(value ?? {}).filter(([name]) => !names.includes(name)));
}

const pick = <T extends object>(value: T, names: readonly (keyof T)[]): Partial<T> =>
  Object.fromEntries(
    Object.entries(value).filter(([name]) => names.some((other) => other === name)),
  ) as Partial<T>;
