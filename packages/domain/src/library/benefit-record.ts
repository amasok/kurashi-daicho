import { markItemChecked } from './agent-mark.ts';
import { isHolding } from './asset.ts';
import { isBenefitKind, isBenefitValue, isBenefitYen, takesBenefits } from './benefit.ts';
import { isMonth } from './dividend.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { itemKey } from './items.ts';
import { oneLine } from './links.ts';
import {
  type Benefit,
  type BenefitStep,
  MAX_ASSET_TEXT_LENGTH,
  MAX_BENEFIT_NOTE_LENGTH,
  MAX_BENEFIT_STEPS,
  MAX_BENEFITS,
  type Product,
} from './product.ts';
import { fits, sized } from './record-input.ts';

// 株主優待を、足す・直す・消す (docs/assets.md の「株主優待」)。知らない項目は残し、前から入っている範囲を
// 外れた値は、断らない

/** 省いた項目と、空の文字列は、なくす */
export type BenefitInput = Pick<Benefit, 'id' | 'name' | 'kind' | 'months' | 'steps'> & {
  readonly [Name in 'spend' | 'cap' | 'unused' | 'note']?: Benefit[Name] | undefined;
};

export type BenefitProblem =
  /** 種類か、値の決まりに合わない */
  | 'invalid'
  /** 足す ID がもうあるか、直すものがない */
  | 'changed'
  /** 優待の数の上限 */
  | 'too-many'
  /** 記録の大きさの上限を超える */
  | 'too-large';

/** ID は乱数にする。2 台で別々に足した優待は、名前が同じでも両方残す */
export function addBenefit(
  product: Product,
  input: BenefitInput,
  now: number,
): Product | BenefitProblem {
  const { benefits = [] } = product;
  if (!takesBenefits(product)) return 'invalid';
  if (benefits.some(({ id }) => id === input.id)) return 'changed';
  if (benefits.length >= MAX_BENEFITS) return 'too-many';
  const benefit = toBenefit(input, undefined);
  return benefit ? sized(product, withList(product, [...benefits, benefit], now)) : 'invalid';
}

export function replaceBenefit(
  product: Product,
  input: BenefitInput,
  now: number,
): Product | BenefitProblem {
  const { benefits = [] } = product;
  const found = benefits.find(({ id }) => id === input.id);
  if (!found) return 'changed';
  const benefit = takesBenefits(product) ? toBenefit(input, found) : undefined;
  if (!benefit) return 'invalid';
  const replaced = { ...without(found, ['spend', 'cap', 'unused', 'note']), ...benefit };
  return sized(
    product,
    withList(
      markItemChecked(product, itemKey('benefit', input.id)),
      benefits.map((each) => (each === found ? replaced : each)),
      now,
    ),
  );
}

export const removeBenefit = (product: Product, id: string, now: number): Product =>
  withList(
    markItemChecked(product, itemKey('benefit', id)),
    (product.benefits ?? []).filter((benefit) => benefit.id !== id),
    now,
  );

/** @returns 決まりに合わなければ undefined。直していなければ、範囲を外れた値も残す */
function toBenefit(input: BenefitInput, found: Benefit | undefined): Benefit | undefined {
  const { id, kind, spend, cap, unused } = input;
  const isKept = kind === found?.kind;
  const name = oneLine(input.name).trim();
  const note = input.note?.trim() ?? '';
  if (!isKept && !isBenefitKind(kind)) return undefined;
  if (name === '' || !fits(name, MAX_ASSET_TEXT_LENGTH, found?.name)) return undefined;
  if (!fits(note, MAX_BENEFIT_NOTE_LENGTH, found?.note)) return undefined;
  const months = isEqual(input.months, found?.months)
    ? input.months
    : [...new Set(input.months)].sort((a, b) => a - b);
  if (months !== input.months && !months.every(isMonth)) return undefined;
  const steps = toSteps(input, isKept ? found : undefined);
  if (!steps) return undefined;
  // 使う前提と上限は、割引だけ。ほかの種類に替えたら、なくす
  const amounts = {
    ...(kind !== 'amount' && spend !== undefined && { spend }),
    ...(kind !== 'amount' && kind !== 'yearly' && cap !== undefined && { cap }),
  };
  const isUsable = (['spend', 'cap'] as const).every(
    (each) =>
      amounts[each] === undefined || isBenefitYen(amounts[each]) || amounts[each] === found?.[each],
  );
  if (!isUsable) return undefined;
  return {
    ...{ id, name, kind, months, steps, ...amounts },
    ...(unused && { unused }),
    ...(note !== '' && { note }),
  };
}

/** @param found 種類が同じときだけ。値の意味が変わるため */
function toSteps(
  { kind, steps }: BenefitInput,
  found: Benefit | undefined,
): readonly BenefitStep[] | undefined {
  if (found && isEqual(steps, found.steps)) return found.steps;
  const stepAt = (quantity: number) => found?.steps.find((step) => step.quantity === quantity);
  const isUsable = ({ quantity, value }: BenefitStep) =>
    (isHolding(quantity) || stepAt(quantity) !== undefined) &&
    (value === undefined ||
      (isBenefitKind(kind) && isBenefitValue(kind, value)) ||
      stepAt(quantity)?.value === value);
  const quantities = new Set(steps.map(({ quantity }) => quantity));
  if (
    steps.length === 0 ||
    steps.length > Math.max(MAX_BENEFIT_STEPS, found?.steps.length ?? 0) ||
    quantities.size < steps.length ||
    !steps.every(isUsable)
  ) {
    return undefined;
  }
  return [...steps]
    .sort((a, b) => a.quantity - b.quantity)
    .map(({ quantity, value }) => ({
      ...without(stepAt(quantity) ?? { quantity }, ['value']),
      quantity,
      ...(value !== undefined && { value }),
    }));
}

/** 1 つもなくなったら、項目ごと外す */
const withList = (product: Product, benefits: readonly Benefit[], editedAt: number): Product => ({
  ...without(product, ['benefits']),
  ...(benefits.length > 0 && { benefits }),
  editedAt,
});

/** 株主優待を、いま確かめたことにする。優待のない株にも付ける */
export function markBenefitsChecked(product: Product, now: number): Product | BenefitProblem {
  const { asset } = product;
  if (!asset || !takesBenefits(product)) return 'invalid';
  return sized(product, {
    ...product,
    asset: { ...asset, benefitsCheckedAt: now },
    editedAt: now,
  });
}
