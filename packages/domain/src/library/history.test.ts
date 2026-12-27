import { describe, expect, it } from 'vitest';
import { uncheckedItems } from './agent-mark.ts';
import { historyOf, type Renewal, renewDeadline } from './history.ts';
import { mergeProducts } from './merge.ts';
import { currentPrice, paidEstimate } from './money.ts';
import { type Deadline, type HistoryEntry, parseProduct, type Product } from './product.ts';
import { date, id, product, without } from './test-support.ts';

const [SHAKEN, FEE] = [id(41), id(51)];
const deadline: Deadline = {
  ...{ id: SHAKEN, name: '車検', action: 'renew', dueOn: date('2026-12-20'), months: 24 },
};
const base: Product = {
  ...product,
  kind: 'car',
  deadlines: [deadline],
  payments: [{ id: FEE, name: '車検代', deadlineId: SHAKEN }],
};
const renewal: Renewal = {
  ...{ id: id(61), deadlineId: SHAKEN, dueOn: date('2028-12-20'), on: date('2026-12-26') },
  ...{ paymentId: FEE, amount: 90_000, every: 24 },
};
function renewed(fields: Partial<Renewal> = {}, from = base): Product {
  const result = renewDeadline(from, { ...renewal, ...fields }, 2000);
  if (typeof result === 'string') throw new Error(result);
  expect(parseProduct(JSON.stringify(result))).toEqual({ status: 'editable', product: result });
  return result;
}
function merged(mine: Product, theirs: Product): Product {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
}

describe('更新した', () => {
  it('次の期限に替え、前の期限を記録に残す', () => {
    expect(renewed()).toEqual({
      ...base,
      deadlines: [{ ...deadline, dueOn: '2028-12-20' }],
      history: [{ ...without(renewal, 'dueOn'), previousDueOn: '2026-12-20' }],
      editedAt: 2000,
    });
  });

  it('長さがなければ、前の期限との差にする', () => {
    const open = { ...base, deadlines: [without(deadline, 'months')] };
    const after = renewed({ dueOn: date('2027-12-20') }, open);
    expect(after.deadlines?.[0]?.months).toBe(12);
  });

  it('長さのない「自動で続く」は、更新した後も、手続きが要るものとして残る', () => {
    const open = { ...without(deadline, 'months'), action: 'auto' };
    const after = renewed({}, { ...base, deadlines: [open] });
    expect(after.deadlines).toEqual([{ ...deadline, dueOn: '2028-12-20' }]);
  });

  it('前の期限より後でなければ断る', () => {
    for (const dueOn of [deadline.dueOn, date('2020-01-01')]) {
      expect(renewDeadline(base, { ...renewal, dueOn }, 1)).toBe('not-later');
    }
  });

  it('期限がないか、手続きの要らないものは断る。記録がいっぱいでも断る', () => {
    const other = { ...renewal, deadlineId: id(99) };
    expect(renewDeadline(base, other, 1)).toBe('not-renewable');
    const ended = { ...base, deadlines: [{ ...deadline, action: 'end' }] };
    expect(renewDeadline(ended, renewal, 1)).toBe('not-renewable');
    const on = date('2026-01-01');
    const history = Array.from({ length: 60 }, (_, n) => ({ id: id(100 + n), on }));
    expect(renewDeadline({ ...base, history }, renewal, 1)).toBe('too-many-history');
  });

  it('エージェントが入れた期限を人が更新したら、その期限だけを確かめたことにする', () => {
    const unchecked = ['name', `deadline:${SHAKEN}`];
    const agent = { name: '架空', at: 1, action: 'added', unchecked } as const;
    expect(uncheckedItems(renewed({}, { ...base, agent }))).toEqual(['name']);
  });
});

describe('2 台が別々に「更新した」を押した', () => {
  const today = date('2026-12-27');

  it('聞かずにまとまり、記録は 1 つに見え、1 回分だけを数える', () => {
    const both = merged(renewed(), renewed({ id: id(60), on: today }));
    expect(both.deadlines).toEqual(renewed().deadlines);
    expect(both.history).toHaveLength(2);
    expect(historyOf(both).map((entry) => entry.id)).toEqual([id(60)]);
    expect(paidEstimate(both, { id: FEE, name: '車検代' }, today)).toBe(90_000);
  });

  it('金額かメモが違えば両方を見せ、目安では ID が小さいほうだけを数える', () => {
    const both = merged(renewed(), renewed({ id: id(60), amount: 80_000 }));
    expect(historyOf(both)).toHaveLength(2);
    expect(paidEstimate(both, { id: FEE, name: '車検代' }, today)).toBe(80_000);
    expect(historyOf(merged(renewed(), renewed({ id: id(60), note: 'メモ' })))).toHaveLength(2);
  });
});

it('値上げの後に前の金額へ戻したものは、同じ記録にしない', () => {
  const at = (number: number, on: string, amount: number): HistoryEntry => ({
    ...{ id: id(number), on: date(on), paymentId: FEE, every: 1 },
    amount,
  });
  const history = [at(1, '2026-01-01', 500), at(2, '2026-05-01', 700), at(3, '2026-09-01', 500)];
  expect(historyOf({ history })).toEqual(history);
  expect(currentPrice({ ...base, history }, FEE, date('2026-12-27'))?.amount).toBe(500);
});

it('古い順に並べ、同じ日なら並びの順を変えない', () => {
  const entry = (note: string, number: number, on: string) => ({
    id: id(number),
    on: date(on),
    note,
  });
  const history = [
    entry('い', 3, '2026-02-01'),
    entry('う', 2, '2026-02-01'),
    entry('え', 1, '2026-03-01'),
    entry('あ', 4, '2026-01-01'),
  ];
  expect(historyOf({ history }).map(({ note }) => note)).toEqual(['あ', 'い', 'う', 'え']);
  expect(historyOf({})).toEqual([]);
});
