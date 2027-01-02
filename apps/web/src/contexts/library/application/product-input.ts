import {
  accepts,
  addLot,
  addPurchase,
  addStock,
  type Asset,
  type CalendarDate,
  careId,
  changeTargets,
  type ContractTarget,
  type Cancellation,
  dateInJapan,
  type Deadline,
  type DeadlineAction,
  initialMonths,
  isMmf,
  keepsBalance,
  type Kind,
  kindOf,
  latestBalance,
  markSeen,
  MAX_NOTE_LENGTH,
  MAX_SHORT_NOTE_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_WARRANTIES,
  NOTICE_WHEN_CHOSEN,
  parseCalendarDate,
  parseProduct,
  type Product,
  PRODUCT_FORMAT,
  readLinkUrl,
  setBalance,
  settled,
  type Warranty,
  type WarrantyNames,
  type WarrantyType,
  withAsset,
  withMmf,
  withStandard,
  withFormat,
} from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
import {
  type AssetFields,
  assetFields,
  assetMistake,
  currencyIn,
  enteredAsset,
  isBlankLot,
  type LotFields,
  lotFields,
  lotMistake,
  toAsset,
  toLot,
  toMmf,
} from './asset-input.ts';
import { type BalanceFields, balanceFields, isBlankBalance, toBalance } from './balance-input.ts';
import { currencyPart, parsePayment, parsePrice } from './price.ts';
import {
  isUnknown,
  scheduleInput,
  type ScheduleInput,
  type ScheduleMistake,
  scheduleMistake,
  toSchedule,
} from './schedule-input.ts';
import {
  quantityInput,
  type QuantityInput,
  quantityMistake,
  stockMistake,
  toStandard,
  toStockInput,
} from './supply-input.ts';

/** 保証の入力。日付は、入れていなければ空 */
export interface WarrantyInput {
  readonly id: string;
  readonly type: WarrantyType;
  readonly name: string;
  readonly maker: string;
  readonly model: string;
  /** 対象になるもの */
  readonly covers: string;
  /** 連絡先 */
  readonly contact: string;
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

/** 登録のときにだけ入れる、はじめの期限と支払いと、買った記録と、家にある量。後からは、詳細の画面で 1 つずつ直す */
export interface FirstEntries {
  /** 保存に失敗して押し直しても、同じ ID のままにする */
  readonly ids: {
    readonly deadline: string;
    readonly payment: string;
    readonly history: string;
    readonly purchase: string;
    readonly stock: string;
    readonly lot: string;
  };
  /** 資産の、はじめの持ち分。何も入れなければ、作らない */
  readonly lot: LotFields;
  /** 現金・預金と MMF の、はじめの残高。額が空なら、作らない */
  readonly balance: BalanceFields;
  readonly dueOn: string;
  /** 続く支払いの金額か、消耗品に払った額 */
  readonly amount: string;
  /** 契約の、`amount` の通貨。なければ円 */
  readonly currency?: Currency;
  /** 消耗品を買った日 */
  readonly boughtOn: string;
  /** 消耗品の、いま家にある量。単位を省けば、標準の単位 */
  readonly stock: QuantityInput;
  /** 何か月ごとに払うか */
  readonly every: 1 | 12;
  /** 自動で続くものを、更新の前に知らせる */
  readonly notifies: boolean;
  /** 金額の記録を始める日。買った日は、これより後にできない */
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
  readonly place: string;
  readonly purchasedOn: string;
  readonly price: string;
  /** 購入先 */
  readonly shop: string;
  readonly orderNumber: string;
  readonly note: string;
  readonly siteUrl: string;
  readonly warranties: readonly WarrantyInput[];
  readonly cancellation: CancellationInput;
  /** 消耗品の、標準の量 */
  readonly standard: QuantityInput;
  /** リマインダーの、いつ・だれに・何回 */
  readonly schedule: ScheduleInput;
  /** 資産の、銘柄のこと */
  readonly asset: AssetFields;
  /** 契約と消耗品の、対象 */
  readonly targets: readonly ContractTarget[];
  /** 直すときは null */
  readonly first: FirstEntries | null;
}

/** 空にして保存したら、なくす項目 */
const ENTERED = [
  'nickname',
  'maker',
  'model',
  'place',
  'purchasedOn',
  'price',
  'shop',
  'orderNumber',
  'note',
  'siteUrl',
  'cancellation',
] as const;

export const blankWarranty = (type: WarrantyType): WarrantyInput => ({
  id: crypto.randomUUID(),
  type,
  ...{ name: '', maker: '', model: '', covers: '', contact: '' },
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
      purchase: crypto.randomUUID(),
      stock: careId(crypto.randomUUID()),
      lot: careId(crypto.randomUUID()),
    },
    lot: lotFields(),
    balance: balanceFields(undefined, today),
    stock: { quantity: '', unit: '' },
    ...{ dueOn: '', amount: '', boughtOn: today, every: 1, notifies: false, today },
  },
});

/** 画面には、メーカーの保証の欄をいつも 1 つ出す。種類に合わない項目は、画面で直せないので空にする */
export function toInput(product: Product | null): ProductInput {
  const warranties = (product?.warranties ?? []).map(
    ({
      id,
      type,
      name,
      maker,
      model,
      covers,
      contact,
      startsOn,
      months,
      endsOn,
    }): WarrantyInput => ({
      id,
      type,
      name: name ?? '',
      maker: maker ?? '',
      model: model ?? '',
      covers: covers ?? '',
      contact: contact ?? '',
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
    place: accepts(kind, 'place') ? (product?.place ?? '') : '',
    purchasedOn: product?.purchasedOn ?? '',
    price: product?.price === undefined ? '' : String(product.price),
    shop: accepts(kind, 'shop') ? (product?.shop ?? '') : '',
    orderNumber: accepts(kind, 'orderNumber') ? (product?.orderNumber ?? '') : '',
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
    standard: quantityInput(product?.standard),
    schedule: scheduleInput(product?.schedule),
    asset: assetFields(product?.asset),
    targets: accepts(kind, 'targets') ? (product?.targets ?? []) : [],
    first: null,
  };
}

/** 空の欄は、入れない */
export function toWarrantyNames(
  input: Pick<WarrantyInput, 'name' | 'maker' | 'model'>,
): WarrantyNames {
  const [name, maker, model] = [input.name.trim(), input.maker.trim(), input.model.trim()];
  return { ...(name && { name }), ...(maker && { maker }), ...(model && { model }) };
}

/** 対象になるものと連絡先。空の欄は undefined にして、`nameWarranty` でなくす */
export const toWarrantyTerms = (
  input: Pick<WarrantyInput, 'covers' | 'contact'>,
): { readonly covers: string | undefined; readonly contact: string | undefined } => ({
  covers: input.covers.trim() || undefined,
  contact: input.contact.trim() || undefined,
});

/** 名前・メーカー・型番・対象になるもの・連絡先の、どれかを入れてある */
export const isDescribed = (warranty: WarrantyInput): boolean =>
  Object.values({ ...toWarrantyNames(warranty), ...toWarrantyTerms(warranty) }).some(Boolean);

/** 名前などだけを入れて、長さを選んでいない、新しい保証。黙って捨てると、入れたつもりのものが残らない */
const isUnfinished = (
  warranty: WarrantyInput,
  before: Pick<Product, 'warranties'> | null | undefined,
): boolean =>
  warranty.term === 'none' &&
  isDescribed(warranty) &&
  !before?.warranties.some(({ id }) => id === warranty.id);

/** 決まりに合う保証。入れていないか、足りなければ undefined */
export function toWarranty(input: WarrantyInput): Warranty | undefined {
  const startsOn = parseCalendarDate(input.startsOn);
  const { covers, contact } = toWarrantyTerms(input);
  const from = {
    ...{ id: input.id, type: input.type },
    ...toWarrantyNames(input),
    ...(covers && { covers }),
    ...(contact && { contact }),
    ...(startsOn && { startsOn }),
  };
  if (typeof input.term === 'number') return { ...from, months: input.term };
  const endsOn = input.term === 'date' ? parseCalendarDate(input.endsOn) : undefined;
  return endsOn && { ...from, endsOn };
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
    if (isUnfinished(entered, base)) return null;
    if (entered.term === 'none') {
      warranties.delete(entered.id);
      continue;
    }
    const warranty = toWarranty(entered);
    if (!warranty || !isDateOrBlank(entered.startsOn)) return null;
    const kept = omit(
      warranties.get(entered.id),
      ...['name', 'maker', 'model', 'covers', 'contact', 'startsOn', 'months', 'endsOn'],
    );
    warranties.set(entered.id, { ...kept, ...warranty });
  }
  if (warranties.size > Math.max(MAX_WARRANTIES, base?.warranties.length ?? 0)) return null;
  if (!isDateOrBlank(input.purchasedOn)) return null;
  const purchasedOn = parseCalendarDate(input.purchasedOn);
  const price = parsePrice(input.price);
  if (price === undefined && input.price.trim() !== '') return null;
  const { url: siteUrl } = readLinkUrl(input.siteUrl);
  if (siteUrl === undefined && input.siteUrl.trim() !== '') return null;
  const [nickname, maker, model, place, shop, orderNumber, note] = [
    input.nickname.trim(),
    input.maker.trim(),
    input.model.trim(),
    input.place.trim(),
    input.shop.trim(),
    input.orderNumber.trim(),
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
    ...(place && { place }),
    ...(purchasedOn && { purchasedOn }),
    ...(price !== undefined && { price }),
    ...(shop && { shop }),
    ...(orderNumber && { orderNumber }),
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
  const scheduled = accepts(kind, 'schedule')
    ? withSchedule(product, input.schedule, now)
    : product;
  const supplied =
    scheduled && accepts(kind, 'purchases') ? withSupply(scheduled, input, !base, now) : scheduled;
  const entire =
    supplied && accepts(kind, 'asset') ? withHolding(supplied, input, !base, now) : supplied;
  const linked = entire && accepts(kind, 'targets') ? withTargets(entire, input, now) : entire;
  // ドルの支払いがあるのに、前の版でも読める形にしてしまわない
  const formatted = linked && withFormat(linked);
  // 公式サイトを替えたら、前のサイトの画像はもう待たない
  return formatted && parseProduct(JSON.stringify(formatted)).status === 'editable'
    ? settled(markSeen(formatted))
    : null;
}

/** 直す前から変わった対象だけを、足すか外す */
function withTargets(product: Product, { targets }: ProductInput, now: number): Product | null {
  const remove = (product.targets ?? []).flatMap(({ id }) =>
    targets.some((target) => target.id === id) ? [] : [id],
  );
  const changed = changeTargets(product, { add: targets, remove }, now);
  return typeof changed === 'string' ? null : changed;
}

function withSchedule(product: Product, input: ScheduleInput, now: number): Product | null {
  const schedule = toSchedule(input, product.schedule, now);
  return schedule ? { ...product, schedule } : null;
}

/** 消耗品の標準の量と、登録のときの、はじめの買った記録と、家にある量を入れる */
function withSupply(
  product: Product,
  { standard: entered, first }: ProductInput,
  isNew: boolean,
  now: number,
): Product | null {
  const standard = toStandard(entered, product.standard);
  if (standard === null) return null;
  const measured = withStandard(product, standard, now);
  if (measured === 'invalid') return null;
  if (!isNew || !first) return measured;
  if (boughtMistake(first) !== null || firstStockMistake(first) !== null) return null;
  const on = parseCalendarDate(first.boughtOn);
  const purchase = { id: first.ids.purchase, price: parsePrice(first.amount) };
  const bought =
    on && !isBlankPurchase(first) ? addPurchase(measured, { ...purchase, on }, now) : measured;
  if (typeof bought === 'string') return null;
  const stock = toStockInput(first.ids.stock, { ...first.stock, on: first.today }, first.today);
  if (!stock) return bought;
  const counted = addStock(
    bought,
    { ...stock, unit: stock.unit?.trim() ? stock.unit : undefined },
    now,
  );
  return typeof counted === 'string' ? null : counted;
}

/** 資産の銘柄のことと、登録のときの、はじめの持ち分か残高を入れる */
function withHolding(
  product: Product,
  { asset, first }: ProductInput,
  isNew: boolean,
  now: number,
): Product | null {
  const named = withAsset(product, toAsset(asset, product.asset), now);
  if (typeof named === 'string') return null;
  if (keepsBalance(named.asset)) {
    const counted = isNew && first ? withFirstBalance(named, first, now) : named;
    return counted && isMmf(named.asset)
      ? withMmfFields(counted, asset, product.asset, now)
      : counted;
  }
  if (!isNew || !first) return named;
  if (isBlankLot(first.lot, asset)) return named;
  if (lotMistake(first.lot, named.asset, first.today)) return null;
  const lot = toLot(first.ids.lot, first.lot, named.asset);
  const held = lot && addLot(named, lot, now);
  return held === undefined || typeof held === 'string' ? null : held;
}

function withFirstBalance(
  product: Product,
  { balance: entered, today }: FirstEntries,
  now: number,
): Product | null {
  if (isBlankBalance(entered)) return product;
  const balance = toBalance(entered, today, currencyIn(product.asset));
  const counted = typeof balance === 'string' ? balance : setBalance(product, balance, now);
  return typeof counted === 'string' ? null : counted;
}

/**
 * MMF の利回りと、円で払った額。払った額は、いちばん新しい残高に結び付くので、残高の後に入れる
 * @param before 直す前のもの。触っていない欄を見分ける
 */
function withMmfFields(
  product: Product,
  fields: AssetFields,
  before: Asset | undefined,
  now: number,
): Product | null {
  const input = toMmf(fields, before);
  if (typeof input === 'string') return null;
  const changed = withMmf(product, input, dateInJapan(now), now);
  return typeof changed === 'string' ? null : changed;
}

/** 金額も日付も、入れていない */
const isBlankPurchase = ({ amount, boughtOn, today }: FirstEntries): boolean =>
  amount.trim() === '' && (boughtOn === today || boughtOn === '');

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
  { ids, dueOn: text, amount: price, currency, every, notifies, today }: FirstEntries,
): Pick<Product, 'deadlines' | 'payments' | 'history'> | null {
  const dueOn = parseCalendarDate(text);
  if (!dueOn && text !== '') return null;
  const form = FIRST_DEADLINES[kind];
  const amount = accepts(kind, 'payments') ? parsePayment(price, currency) : undefined;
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
      history: [
        {
          id: ids.history,
          on: today,
          paymentId: ids.payment,
          amount,
          ...currencyPart(currency),
          every,
        },
      ],
    }),
  };
}

function boughtMistake(first: FirstEntries | null): 'boughtOn' | 'amount' | null {
  if (!first || isBlankPurchase(first)) return null;
  const on = parseCalendarDate(first.boughtOn);
  if (!on || on > first.today) return 'boughtOn';
  return first.amount.trim() !== '' && parsePrice(first.amount) === undefined ? 'amount' : null;
}

/** 量も単位も空なら、数えていない */
function firstStockMistake({ stock, today }: FirstEntries): 'stock' | 'stockUnit' | null {
  if (stock.quantity.trim() === '' && stock.unit.trim() === '') return null;
  const mistake = stockMistake({ ...stock, on: today }, today);
  return mistake && (mistake === 'unit' ? 'stockUnit' : 'stock');
}

/**
 * 決まりに合わない、はじめの項目。`id` は、保証の ID か、持ち分か残高の欄の名前
 * @param before 直す前の記録。前から入っている標準の量と、この版が知らない時刻の決まりは、断らずに残す
 */
export function firstMistake(
  input: ProductInput,
  before?: Pick<Product, 'standard' | 'schedule' | 'asset' | 'warranties'> | null,
): {
  readonly item:
    | 'name'
    | 'amount'
    | 'dueOn'
    | 'boughtOn'
    | 'stock'
    | 'stockUnit'
    | 'quantity'
    | 'unit'
    | 'purchasedOn'
    | 'startsOn'
    | 'endsOn'
    | 'term'
    | 'price'
    | 'note'
    | 'siteUrl'
    | 'leaveUrl'
    | 'lot'
    | 'balance'
    | keyof AssetFields
    | ScheduleMistake;
  readonly id?: string;
} | null {
  if (input.name.trim() === '') return { item: 'name' };
  if (accepts(input.kind, 'schedule') && !isUnknown(before?.schedule)) {
    const mistake = scheduleMistake(input.schedule);
    if (mistake) return { item: mistake };
  }
  if (accepts(input.kind, 'purchases')) {
    const mistake =
      quantityMistake(input.standard, before?.standard) ??
      boughtMistake(input.first) ??
      (input.first && firstStockMistake(input.first));
    if (mistake) return { item: mistake };
  }
  if (accepts(input.kind, 'asset')) {
    const mistake = assetMistake(input.asset, before?.asset);
    if (mistake) return { item: mistake };
    const { lot, balance, today } = input.first ?? {};
    if (keepsBalance(input.asset)) {
      const entered =
        balance && today && !isBlankBalance(balance)
          ? toBalance(balance, today, currencyIn(input.asset))
          : undefined;
      if (typeof entered === 'string') return { item: 'balance', id: entered };
      const mmf = isMmf(input.asset) ? toMmf(input.asset, before?.asset) : {};
      const held = before ? latestBalance(before, dateInJapan(Date.now())) : entered;
      // 払った額は、残高に結び付ける
      if (typeof mmf === 'object' && mmf.paidYen != null && !held?.amount) {
        return { item: 'paidYen' };
      }
    }
    const wrong =
      !keepsBalance(input.asset) &&
      lot &&
      today &&
      !isBlankLot(lot, input.asset) &&
      lotMistake(lot, enteredAsset(input.asset), today);
    if (wrong) return { item: 'lot', id: wrong };
  }
  const { amount, currency, dueOn } = input.first ?? { amount: '', dueOn: '' };
  if (amount.trim() !== '' && parsePayment(amount, currency) === undefined)
    return { item: 'amount' };
  if (!isDateOrBlank(dueOn)) return { item: 'dueOn' };
  if (!isDateOrBlank(input.purchasedOn)) return { item: 'purchasedOn' };
  for (const warranty of input.warranties) {
    if (isUnfinished(warranty, before)) return { item: 'term', id: warranty.id };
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
