import {
  type CalendarDate,
  parseCalendarDate,
  parseProduct,
  type Product,
  PRODUCT_FORMAT,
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
  readonly maker: string;
  readonly model: string;
  readonly purchasedOn: string;
  readonly warranties: readonly WarrantyInput[];
}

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
    maker: product?.maker ?? '',
    model: product?.model ?? '',
    purchasedOn: product?.purchasedOn ?? '',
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
 * 入力を製品に重ねる。画面に出していない項目・保証・書類は、そのまま残す。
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
  const [maker, model] = [input.maker.trim(), input.model.trim()];
  const product: Product = {
    documents: [],
    // 消されていたものを直して保存するのは、戻すこと
    ...(omit(base ?? undefined, 'maker', 'model', 'purchasedOn', 'deletedAt') as Partial<Product>),
    format: PRODUCT_FORMAT,
    name: input.name.trim(),
    ...(maker && { maker }),
    ...(model && { model }),
    ...(purchasedOn && { purchasedOn }),
    warranties: [...warranties.values()],
    editedAt: now,
  };
  return parseProduct(JSON.stringify(product)).status === 'editable' ? product : null;
}

const TEXT_ITEMS = ['name', 'maker', 'model', 'purchasedOn'] as const;
export type InputItem = (typeof TEXT_ITEMS)[number] | 'warranties';

/** 決まりに合わない、はじめの項目。`id` は、保証のとき */
export function firstMistake(
  input: ProductInput,
): { readonly item: 'name' | 'purchasedOn' | 'startsOn' | 'endsOn'; readonly id?: string } | null {
  if (input.name.trim() === '') return { item: 'name' };
  if (!isDateOrBlank(input.purchasedOn)) return { item: 'purchasedOn' };
  for (const warranty of input.warranties) {
    if (warranty.term === 'none') continue;
    if (!isDateOrBlank(warranty.startsOn)) return { item: 'startsOn', id: warranty.id };
    if (!toWarranty(warranty)) return { item: 'endsOn', id: warranty.id };
  }
  return null;
}

/** 入力のうち、ほかの端末で変わった内容と違う項目 */
export function differences(input: ProductInput, latest: Product): InputItem[] {
  const theirs = toInput(latest);
  const texts = TEXT_ITEMS.filter((item) => input[item].trim() !== theirs[item]);
  const key = (warranty: WarrantyInput | undefined) =>
    JSON.stringify(warranty && toWarranty(warranty));
  const same = input.warranties.every(
    (warranty) => key(warranty) === key(theirs.warranties.find(({ id }) => id === warranty.id)),
  );
  return same ? texts : [...texts, 'warranties'];
}

const isDateOrBlank = (text: string): text is CalendarDate | '' =>
  text === '' || parseCalendarDate(text) !== undefined;

function omit(value: object | undefined, ...names: string[]): object {
  return Object.fromEntries(Object.entries(value ?? {}).filter(([name]) => !names.includes(name)));
}
