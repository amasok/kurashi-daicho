import {
  addBenefit,
  type Benefit,
  type BenefitInput,
  type BenefitProblem,
  benefitYear,
  dateInJapan,
  type HeldLot,
  isEqual,
  isSameHolder,
  markBenefitsChecked,
  needsBenefits,
  type LotDividend,
  type LotFigures,
  type Product,
  removeBenefit,
  replaceBenefit,
  takesBenefits,
  dividendTotal,
  yieldsWithBenefits,
} from '@torisetsu/domain/library';
import { allRead } from './all-read.ts';
import { changed, newCareId } from './care.ts';
import type { AnyProduct } from './records.ts';

// 株主優待 (docs/assets.md の「株主優待」)。形と長さは、もう確かめてある

/** 1 度に返す数。理由は `assets.ts` の `SHOWN` と同じ */
const SHOWN = { benefits: 12, steps: 12 } as const;

/** 渡さなかった項目は変えない。null は「空にする」 */
export interface BenefitChange {
  /** なければ、新しく足す */
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly kind?: string | undefined;
  readonly months?: readonly number[] | undefined;
  /** 渡したら、まとめて入れ替える */
  readonly steps?:
    readonly { readonly quantity: number; readonly value?: number | undefined }[] | undefined;
  readonly spend?: number | null | undefined;
  readonly cap?: number | null | undefined;
  readonly unused?: boolean | undefined;
  readonly note?: string | null | undefined;
}

export interface BenefitChanges {
  readonly benefits?: readonly BenefitChange[] | undefined;
  readonly removeBenefitIds?: readonly string[] | undefined;
}

export type BenefitRefusal =
  | 'unknown-item'
  | 'too-large'
  | 'too-many-benefits'
  /** 株でないか、種類と値の組み合わせが違う */
  | 'invalid-benefit'
  /** 同じ名前の優待が、もうある */
  | 'same-benefit'
  /** 入っている額を、確かめたと言わずに変えようとした。`update_assets` だけ */
  | 'benefit-value';

const PROBLEMS = {
  invalid: 'invalid-benefit',
  changed: 'unknown-item',
  'too-many': 'too-many-benefits',
  'too-large': 'too-large',
} as const satisfies Record<BenefitProblem, BenefitRefusal>;

const problemOr = (result: Product | BenefitProblem): Product | BenefitRefusal =>
  typeof result === 'string' ? PROBLEMS[result] : result;

interface HeldFigures {
  readonly lot: HeldLot;
  readonly figures: LotFigures;
  readonly dividend: LotDividend | undefined;
}

/** @param held 配当の予定が多すぎて計算しない記録なら null */
export function benefitsOf(
  product: AnyProduct,
  held: readonly HeldFigures[] | null,
  percent: (rate: number | undefined) => number | undefined,
) {
  const all = product.benefits ?? [];
  if (!takesBenefits(product) || all.length === 0) return {};
  const benefits = all.slice(0, SHOWN.benefits);
  const canCount =
    held !== null &&
    benefits.length === all.length &&
    benefits.every(
      ({ steps, months }) => steps.length <= SHOWN.steps && months.length <= SHOWN.steps,
    );
  const year = canCount
    ? benefitYear(
        product,
        held.map(({ lot }) => lot),
      )
    : undefined;
  const total = held && year && dividendTotal(yieldsWithBenefits(year, held));
  return {
    benefits: benefits.map(({ id, name, kind, months, steps, ...rest }, index) => {
      const row = year?.rows[index];
      return {
        ...{ id, name, kind, months: months.slice(0, SHOWN.steps) },
        steps: steps.slice(0, SHOWN.steps).map(({ quantity, value }) => ({ quantity, value })),
        ...{ spend: rest.spend, cap: rest.cap, unused: rest.unused, note: rest.note },
        ...{ state: row?.state, yearly: row?.yen },
      };
    }),
    ...(all.length > benefits.length && { benefitsOmitted: all.length - benefits.length }),
    benefitTotal: year &&
      total && {
        ...{ yearly: year.yen, unpriced: year.unpriced },
        percentOnCostWithDividends: percent(total.onCost),
        percentOnValueWithDividends: percent(total.onValue),
      },
  };
}

/** 直した後の優待。種類を替えるなら、値の意味が変わるので、段階も渡してもらう */
function inputOf(
  change: Omit<BenefitChange, 'id'>,
  found: Benefit | undefined,
): BenefitInput | undefined {
  const { name = found?.name, kind = found?.kind, months = found?.months, ...others } = change;
  const { steps: changedSteps, spend: usual, cap: most, unused, note, ...rest } = others;
  allRead(rest);
  const isSameKind = kind === found?.kind;
  const steps =
    changedSteps?.map(({ quantity, value, ...unread }) => {
      allRead(unread);
      return { quantity, ...(value !== undefined && { value }) };
    }) ?? (isSameKind ? found?.steps : undefined);
  if (name === undefined || kind === undefined || !months || !steps) return undefined;
  const [spend, cap] = [changed(usual, found?.spend), changed(most, found?.cap)];
  const input = {
    ...{ id: found?.id ?? newCareId(), kind, months, steps },
    name: changed(name, found?.name) ?? name,
    unused: (unused ?? found?.unused) || undefined,
    note: changed(note, found?.note),
  };
  // 使えない項目を渡されたら、黙って落とさずに断る
  if (kind === 'amount' && (typeof usual === 'number' || typeof most === 'number')) {
    return undefined;
  }
  if (kind === 'yearly' && typeof most === 'number') return undefined;
  return { ...input, spend, cap };
}

/** null で空にするか、消す。もう空かどうかは見ない */
export const isEmptyingBenefits = ({
  benefits = [],
  removeBenefitIds = [],
}: BenefitChanges): boolean =>
  removeBenefitIds.length > 0 || benefits.some((change) => Object.values(change).includes(null));

/**
 * 前からある段階・額・使う前提・権利の月が、入れ替えでなくなるか。なくすことには「削除」が要る。
 * 数が減らない入れ替え (3 月を 4 月に、100 株を 200 株に) は、直すこととみなす
 */
export const losesBenefits = (
  { benefits: before = [] }: Pick<Product, 'benefits'>,
  { benefits = [] }: BenefitChanges,
): boolean =>
  benefits.some((change) => {
    const found = change.id !== undefined && before.find(({ id }) => id === change.id);
    if (!found) return false;
    const { kind = found.kind, months = found.months, steps = found.steps } = change;
    const valued = (list: readonly { readonly value?: number | undefined }[]) =>
      list.filter(({ value }) => value !== undefined).length;
    return (
      months.length < new Set(found.months).size ||
      steps.length < found.steps.length ||
      valued(steps) < valued(found.steps) ||
      // ほかの段階に額を足しても、残した段階の額をなくすなら、なくすこと
      found.steps.some(
        ({ quantity, value }) =>
          value !== undefined &&
          steps.some((step) => step.quantity === quantity && step.value === undefined),
      ) ||
      (kind === 'amount' && found.spend !== undefined) ||
      (kind !== 'percent' && found.cap !== undefined)
    );
  });

/** 消す・直す・足すの順に重ねる。足すものは、直した後の、前からあるものと比べる */
export function applyBenefits(
  product: Product,
  change: BenefitChanges,
  allowed: ReadonlySet<string>,
  at: number,
): Product | BenefitRefusal {
  // 呼ぶ側が渡す、ほかの項目は見ない
  const { benefits = [], removeBenefitIds = [], ...rest } = change;
  allRead(rest);
  let after = product;
  // もうないものは、送り直しなので、断らない
  for (const id of removeBenefitIds) {
    if (after.benefits?.some((benefit) => benefit.id === id)) after = removeBenefit(after, id, at);
  }
  for (const change of benefits) {
    if (change.id === undefined) continue;
    const found = after.benefits?.find(({ id }) => id === change.id);
    if (!found) return 'unknown-item';
    const input = inputOf(change, found);
    const next = input ? problemOr(replaceBenefit(after, input, at)) : 'invalid-benefit';
    if (typeof next === 'string') return next;
    after = next;
  }
  const known = after.benefits ?? [];
  const matched = new Set<string>();
  for (const change of benefits) {
    if (change.id !== undefined) continue;
    const input = inputOf(change, undefined);
    if (!input) return 'invalid-benefit';
    const alone = problemOr(addBenefit({ ...after, benefits: [] }, input, at));
    if (typeof alone === 'string') return alone;
    const [made] = alone.benefits ?? [];
    // 応答が届かずに送り直されたもの。1 度に同じものを 2 つ渡されたら、2 つにする
    const same = known.find(
      (found) => !matched.has(found.id) && isEqual({ ...made, id: found.id }, found),
    );
    if (same) {
      matched.add(same.id);
      continue;
    }
    if (known.some(({ id, name }) => !allowed.has(id) && isSameHolder(name, input.name))) {
      return 'same-benefit';
    }
    const next = problemOr(addBenefit(after, input, at));
    if (typeof next === 'string') return next;
    after = next;
  }
  return after;
}

/**
 * 調べ直して見つけた優待。使う前提の額・使わない・メモは人が決めるので、受け取らない。種類を替えると、人が決めた額の意味が
 * 変わるので、`kind` は足すときだけ (`packages/contract` で確かめる)
 */
export interface FoundBenefit extends Pick<BenefitChange, 'id' | 'name' | 'kind' | 'months'> {
  readonly steps?: BenefitChange['steps'];
  readonly cap?: number | undefined;
  /** 入っている額を変えてよいと、会社の発表で確かめてある */
  readonly valueChecked?: boolean | undefined;
}
export interface FoundBenefits {
  /** 足すか直すものだけ。変わらないものは渡さない */
  readonly benefits?: readonly FoundBenefit[] | undefined;
  readonly removeBenefitIds?: readonly string[] | undefined;
  /** 調べて、変わっていないか、優待がないと分かった */
  readonly benefitsChecked?: true | undefined;
}

export const touchesBenefits = ({
  benefits,
  removeBenefitIds = [],
  benefitsChecked,
}: FoundBenefits): boolean =>
  // 空の並びだけでは、確かめたことにしない
  benefits !== undefined || removeBenefitIds.length > 0 || benefitsChecked === true;

/** 比べるのに要る項目だけ。人が決めた、使う前提の額・使わない・メモは返さない */
export function foundBenefitsOf({ benefits = [] }: Pick<Product, 'benefits'>) {
  const omitted = benefits.length - SHOWN.benefits;
  return {
    benefits: benefits.slice(0, SHOWN.benefits).map(({ id, name, kind, months, steps, cap }) => ({
      ...{ id, name, kind, months: months.slice(0, SHOWN.steps) },
      steps: steps.slice(0, SHOWN.steps).map(({ quantity, value }) => ({ quantity, value })),
      cap,
    })),
    ...(omitted > 0 && { benefitsOmitted: omitted }),
  };
}

/**
 * `update_product` と同じ道で直せる形にする。渡されなかった段階の額は、同じ株数のものを残す
 * @returns 入っている額を、確かめずに変えようとしていれば 'benefit-value'
 */
export function benefitChangesOf(
  { benefits: before = [] }: Pick<Product, 'benefits'>,
  { benefits = [], removeBenefitIds = [] }: FoundBenefits,
): BenefitChanges | 'benefit-value' {
  const changes: BenefitChange[] = [];
  for (const { valueChecked = false, ...given } of benefits) {
    const found = given.id === undefined ? undefined : before.find(({ id }) => id === given.id);
    const steps = given.steps?.map(({ quantity, value, ...rest }) => {
      allRead(rest);
      const kept = found?.steps.find((step) => step.quantity === quantity)?.value;
      return { quantity, value: value ?? kept };
    });
    if (found && steps && !valueChecked && changesValues(found, steps)) return 'benefit-value';
    changes.push({ ...given, ...(steps && { steps }) });
  }
  return { benefits: changes, removeBenefitIds };
}

/**
 * 金額の優待の額が変わるか。人が決めた品物の額と、券の額面は、記録からは見分けられないので、どちらも確かめてもらう。
 * 株数だけが変わった段階は、額をそのまま移していれば、変わったとみなさない
 */
function changesValues(
  { kind, steps: before }: Pick<Benefit, 'kind' | 'steps'>,
  steps: NonNullable<BenefitChange['steps']>,
): boolean {
  if (kind !== 'amount') return false;
  const at = (list: typeof steps, quantity: number) =>
    list.find((step) => step.quantity === quantity);
  if (steps.some(({ quantity, value }) => (at(before, quantity) ?? { value }).value !== value)) {
    return true;
  }
  const valuesOnlyIn = (list: typeof steps, other: typeof steps) =>
    list.flatMap(({ quantity, value }) =>
      value === undefined || at(other, quantity) ? [] : [value],
    );
  const [gone, fresh] = [valuesOnlyIn(before, steps), valuesOnlyIn(steps, before)];
  const isMoved =
    fresh.every((value) => gone.includes(value)) && gone.every((value) => fresh.includes(value));
  // 段階を減らすだけなら、「削除」の許可で決める
  const isRemovedOnly = fresh.length === 0 && steps.every(({ quantity }) => at(before, quantity));
  return !isMoved && !isRemovedOnly;
}

/**
 * 優待を直し、確かめた時刻を付ける
 * @param isFresh 確かめたばかりの時刻か。何も変わらなければ、書かない
 */
export function withFoundBenefits(
  product: Product,
  changes: BenefitChanges,
  isFresh: (checkedAt: number | undefined) => boolean,
  at: number,
): Product | BenefitRefusal {
  const applied = applyBenefits(product, changes, new Set(), at);
  if (typeof applied === 'string') return applied;
  // 同じ値の送り直しでも、直す関数は新しい記録を返す
  const after = isEqual(applied.benefits ?? [], product.benefits ?? []) ? product : applied;
  const isKnown =
    after === product &&
    isFresh(product.asset?.benefitsCheckedAt) &&
    // 権利の月の終わりに確かめて、月が替わってすぐ確かめ直したときも、時刻を進める
    !needsBenefits(product, at, dateInJapan(at));
  return isKnown ? product : problemOr(markBenefitsChecked(after, at));
}
