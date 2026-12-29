import {
  type Asset,
  type Benefit,
  type BenefitInput,
  type BenefitKind,
  type BenefitStep,
  benefitYear,
  type BenefitRow,
  heldLots,
  isBenefitKind,
  isBenefitValue,
  isBenefitYen,
  isHolding,
  MAX_ASSET_TEXT_LENGTH,
  MAX_BENEFIT_NOTE_LENGTH,
  oneLine,
  type Product,
} from '@torisetsu/domain/library';
import { holdingText } from './asset-input.ts';
import { parseDecimal, parsePrice } from './price.ts';

// 株主優待の入力と、読ませる文 (docs/assets.md の「株主優待」)。入力は、どれも文字列のまま持つ

/** 1 つの段階。値は種類ごとに意味が違うので、選び直しても混ざらないように別に持つ */
export type StepFields = Readonly<Record<'quantity' | BenefitKind, string>> & {
  /** 直すもの。新しい段階なら undefined */
  readonly before?: BenefitStep;
};

export interface BenefitFields {
  readonly name: string;
  readonly kind: BenefitKind;
  readonly months: readonly number[];
  readonly steps: readonly StepFields[];
  readonly spend: string;
  readonly cap: string;
  readonly unused: boolean;
  readonly note: string;
}

export const NO_STEP: StepFields = { quantity: '', amount: '', percent: '', yearly: '' };

const textOf = (value: number | undefined): string => (value === undefined ? '' : String(value));

export function benefitFields(benefit: Benefit | undefined): BenefitFields {
  const kind = benefit && isBenefitKind(benefit.kind) ? benefit.kind : 'amount';
  return {
    ...{ name: benefit?.name ?? '', kind, months: benefit?.months ?? [] },
    steps: benefit?.steps.map((before) => ({
      ...{ ...NO_STEP, before, quantity: String(before.quantity) },
      [kind]: textOf(before.value),
    })) ?? [NO_STEP],
    ...{ spend: textOf(benefit?.spend), cap: textOf(benefit?.cap) },
    ...{ unused: benefit?.unused ?? false, note: benefit?.note ?? '' },
  };
}

/** 触っていない欄は、範囲を外れた値でも前のまま残す。空なら undefined、読めなければ null */
function read(
  text: string,
  before: number | undefined,
  parse: (text: string) => number | undefined,
  isUsable: (value: number | undefined) => boolean,
): number | undefined | null {
  if (text === textOf(before)) return before;
  if (text.trim() === '') return undefined;
  const value = parse(text);
  return value !== undefined && isUsable(value) ? value : null;
}

const parsePercent = (text: string) => parseDecimal(text.replace(/\s*[%％]\s*$/, ''));

/** @returns 決まりに合わなければ、直してもらう欄。段階の欄は「0 quantity」のように、番号を付ける */
export function toBenefitInput(
  id: string,
  input: BenefitFields,
  found: Benefit | undefined,
): BenefitInput | string {
  const isTooLong = (text: string, limit: number, before = '') =>
    text.trim().length > limit && text !== before;
  const { name, note } = input;
  if (name.trim() === '' || isTooLong(name, MAX_ASSET_TEXT_LENGTH, found?.name)) return 'name';
  const benefit = readBenefit(id, input, found);
  if (typeof benefit === 'string') return benefit;
  return isTooLong(note, MAX_BENEFIT_NOTE_LENGTH, found?.note) ? 'note' : benefit;
}

/** 額だけを読む。名前とメモは確かめないので、名前より先に額を入れても、計算した額を見せられる */
export function readBenefit(
  id: string,
  input: BenefitFields,
  found: Benefit | undefined,
): BenefitInput | string {
  const { name, kind, months, unused, note } = input;
  const steps: BenefitStep[] = [];
  for (const [index, step] of input.steps.entries()) {
    const before = kind === found?.kind ? step.before : undefined;
    const quantity = read(step.quantity, step.before?.quantity, parseDecimal, isHolding);
    if (typeof quantity !== 'number' || steps.some((each) => each.quantity === quantity)) {
      return `${String(index)} quantity`;
    }
    const value = read(
      step[kind],
      before?.value,
      kind === 'percent' ? parsePercent : parsePrice,
      (each) => isBenefitValue(kind, each),
    );
    if (value === null) return `${String(index)} value`;
    steps.push({ quantity, ...(value !== undefined && { value }) });
  }
  const isDiscount = kind !== 'amount';
  const spend = isDiscount ? read(input.spend, found?.spend, parsePrice, isBenefitYen) : undefined;
  if (spend === null) return 'spend';
  const cap =
    kind === 'percent' ? read(input.cap, found?.cap, parsePrice, isBenefitYen) : undefined;
  if (cap === null) return 'cap';
  return {
    ...{ id, name, kind, months, steps, spend, cap, note },
    unused: unused || undefined,
  };
}

/** 入力の途中の優待を、いまの持ち分に当てたもの */
export const previewBenefit = (
  product: Pick<Product, 'kind' | 'asset' | 'lots' | 'trades' | 'tradeSums'>,
  { id, name, kind, months, steps, spend, cap }: BenefitInput,
): BenefitRow | undefined =>
  benefitYear(
    {
      ...product,
      benefits: [
        {
          ...{ id, name, kind, months, steps },
          ...(spend !== undefined && { spend }),
          ...(cap !== undefined && { cap }),
        },
      ],
    },
    heldLots(product),
  ).rows[0];

/** 「3月・9月」。知らない月は、そのまま出す */
export const benefitMonths = (months: readonly number[]): string =>
  months.map((month) => `${String(month)}月`).join('・');

/** 段階と、使う前提と、上限。書き出し・重なり・詳細で、同じ文を使う */
export function benefitTexts(
  { kind, steps, spend, cap }: Benefit,
  asset: Asset | undefined,
  amountText: (amount: number) => string,
  countText: (text: string) => string = (text) => text,
): string[] {
  const valueText = (value: number | undefined) =>
    !isBenefitKind(kind)
      ? 'この版では読めない決まり'
      : value === undefined
        ? '額はまだ'
        : kind === 'percent'
          ? `${String(value)}% 引き`
          : kind === 'yearly'
            ? `1 年で ${amountText(value)}引き`
            : `1 回 ${amountText(value)}分`;
  return [
    ...steps.map(
      ({ quantity, value }) =>
        `${countText(holdingText(asset, { quantity }))}以上で ${valueText(value)}`,
    ),
    ...(spend === undefined ? [] : [`1 年で ${amountText(spend)}使う前提`]),
    ...(cap === undefined ? [] : [`1 年の割引は ${amountText(cap)}まで`]),
  ];
}

export const benefitName = ({ name }: Pick<Benefit, 'name'>): string => oneLine(name);
