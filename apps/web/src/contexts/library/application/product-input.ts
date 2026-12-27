import {
  type CalendarDate,
  markChecked,
  MAX_NOTE_LENGTH,
  MAX_PRICE,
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

/** 画面で入れるもの。どれも文字列のまま持つ */
export interface ProductInput {
  readonly name: string;
  readonly nickname: string;
  readonly maker: string;
  readonly model: string;
  readonly purchasedOn: string;
  readonly price: string;
  readonly note: string;
  readonly siteUrl: string;
  readonly warranties: readonly WarrantyInput[];
}

/** 空にして保存したら、なくす項目 */
const ENTERED = ['nickname', 'maker', 'model', 'purchasedOn', 'price', 'note', 'siteUrl'] as const;

export const blankWarranty = (type: WarrantyType): WarrantyInput => ({
  id: crypto.randomUUID(),
  type,
  startsOn: '',
  term: 'none',
  endsOn: '',
});

/** 画面には、メーカーの保証の欄をいつも 1 つ出す */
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
  return {
    name: product?.name ?? '',
    nickname: product?.nickname ?? '',
    maker: product?.maker ?? '',
    model: product?.model ?? '',
    purchasedOn: product?.purchasedOn ?? '',
    price: product?.price === undefined ? '' : String(product.price),
    note: product?.note ?? '',
    siteUrl: product?.siteUrl ?? '',
    warranties: [maker, ...warranties.filter(({ id }) => id !== maker.id)],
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
 * 入力を製品に重ねる。画面に出していない項目・保証・書類は、そのまま残す。
 * 人が見て保存したので、エージェントが入れた項目も、確かめたことにする
 * @returns 決まりに合わなければ null
 */
export function applyInput(base: Product | null, input: ProductInput, now: number): Product | null {
  const warranties = new Map(base?.warranties.map((warranty) => [warranty.id, warranty]));
  for (const entered of input.warranties) {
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
  const product: Product = {
    documents: [],
    // 消されていたものを直して保存するのは、戻すこと
    ...(omit(base ?? undefined, ...ENTERED, 'deletedAt') as Partial<Product>),
    format: PRODUCT_FORMAT,
    name: input.name.trim(),
    ...(nickname && { nickname }),
    ...(maker && { maker }),
    ...(model && { model }),
    ...(purchasedOn && { purchasedOn }),
    ...(price !== undefined && { price }),
    ...(note && { note }),
    ...(siteUrl !== undefined && { siteUrl }),
    warranties: [...warranties.values()],
    editedAt: now,
  };
  // 公式サイトを替えたら、前のサイトの画像はもう待たない
  return parseProduct(JSON.stringify(product)).status === 'editable'
    ? settled(markChecked(product))
    : null;
}

/** 決まりに合わない、はじめの項目。`id` は、保証のとき */
export function firstMistake(input: ProductInput): {
  readonly item: 'name' | 'purchasedOn' | 'startsOn' | 'endsOn' | 'price' | 'note' | 'siteUrl';
  readonly id?: string;
} | null {
  if (input.name.trim() === '') return { item: 'name' };
  if (!isDateOrBlank(input.purchasedOn)) return { item: 'purchasedOn' };
  for (const warranty of input.warranties) {
    if (warranty.term === 'none') continue;
    if (!isDateOrBlank(warranty.startsOn)) return { item: 'startsOn', id: warranty.id };
    if (!toWarranty(warranty)) return { item: 'endsOn', id: warranty.id };
  }
  if (input.price.trim() !== '' && parsePrice(input.price) === undefined) return { item: 'price' };
  if (input.note.trim().length > MAX_NOTE_LENGTH) return { item: 'note' };
  if (input.siteUrl.trim() !== '' && readLinkUrl(input.siteUrl).problem) return { item: 'siteUrl' };
  return null;
}

const isDateOrBlank = (text: string): text is CalendarDate | '' =>
  text === '' || parseCalendarDate(text) !== undefined;

function omit(value: object | undefined, ...names: string[]): object {
  return Object.fromEntries(Object.entries(value ?? {}).filter(([name]) => !names.includes(name)));
}
