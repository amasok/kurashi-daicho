// 段 6-1 で足した項目のまとめ方
import { describe, expect, it } from 'vitest';
import { addedByAgent, markItemChecked, uncheckedItems } from './agent-mark.ts';
import { mergeProducts, type Side } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { date, everything as base, id, without } from './test-support.ts';

const [first, second] = base.deadlines ?? [];
if (!first || !second) throw new Error('期限がない');

type Change = Partial<Product> & Record<string, unknown>;

function merge(mine: Change, theirs: Change, choices?: Record<string, Side>, from = base) {
  const result = mergeProducts(
    {
      base: from,
      mine: { ...from, ...mine, editedAt: 2000 },
      theirs: { ...from, ...theirs, editedAt: 3000 },
    },
    choices,
  );
  if (result.status === 'merged') {
    expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
  }
  return result;
}

it('何も変えていなければ、足した項目もすべて残る', () => {
  expect(merge({}, {})).toEqual({ status: 'merged', product: { ...base, editedAt: 3000 } });
});

describe('種類', () => {
  it('重なりを選んでまとめても残る', () => {
    const from = { ...base, kind: 'person' };
    expect(merge({ name: '自分' }, { name: '相手' }, { name: 'mine' }, from)).toMatchObject({
      status: 'merged',
      product: { kind: 'person', name: '自分' },
    });
  });

  it('知らない種類も残す。元が分からなくても、片方にしかなくても残す', () => {
    expect(merge({}, {}, {}, { ...base, kind: 'pet' })).toMatchObject({ product: { kind: 'pet' } });
    const plain = without(base, 'kind');
    for (const from of [null, base, plain]) {
      for (const [mine, theirs] of [
        [plain, base],
        [base, plain],
      ] as const) {
        expect(mergeProducts({ base: from, mine, theirs })).toMatchObject({
          status: 'merged',
          product: { kind: 'car' },
        });
      }
    }
  });
});

it('期限・支払い・記録は、ID ごとに比べる', () => {
  const added = { ...first, id: id(43), name: '点検' };
  const renamed = { ...first, name: '次の車検' };
  const entry = { id: id(63), on: date('2026-12-01'), note: '直した' };
  const history = [...(base.history ?? []), entry];
  const stoppedOn = date('2026-12-01');
  const payments = (base.payments ?? []).map((payment) => ({ ...payment, stoppedOn }));
  expect(
    merge(
      { deadlines: [first, second, added], history },
      { deadlines: [renamed, second], payments },
    ),
  ).toEqual({
    status: 'merged',
    product: { ...base, deadlines: [renamed, second, added], payments, history, editedAt: 3000 },
  });
});

it('両方が同じ期限を別の日にしたら、選んでもらう', () => {
  const mine = { ...first, dueOn: date('2028-01-31') };
  const theirs = { ...first, dueOn: date('2028-02-01') };
  const key = `deadline:${first.id}`;
  const sides = [{ deadlines: [mine, second] }, { deadlines: [theirs, second] }] as const;
  expect(merge(...sides)).toEqual({
    status: 'conflicted',
    conflicts: [{ key, item: 'deadline', mine, theirs }],
  });
  expect(merge(...sides, { [key]: 'mine' })).toMatchObject({
    status: 'merged',
    product: { deadlines: [mine, second] },
  });
});

it('解約のしかたと手放した記録は、それぞれ 1 つの値として選んでもらう', () => {
  const mine = { cancellation: { web: false }, disposal: { how: 'given' } };
  const theirs = { cancellation: { web: true }, disposal: { how: 'discarded' } };
  expect(merge(mine, theirs)).toEqual({
    status: 'conflicted',
    conflicts: (['cancellation', 'disposal'] as const).map((item) => ({
      ...{ key: item, item },
      ...{ mine: mine[item], theirs: theirs[item] },
    })),
  });
});

it('画面に出せない違いがあれば、選ばせずに更新を促す', () => {
  const deadlines = (fields: object) => ({ deadlines: [{ ...first, ...fields }, second] });
  const fee = (later: number) => ({ cancellation: { fee: 'なし', later } });
  for (const [mine, theirs] of [
    [deadlines({ action: 'pause' }), deadlines({ action: 'end' })],
    [deadlines({ later: 1 }), deadlines({ later: 2 })],
    [{ disposal: { how: 'a' } }, { disposal: { how: 'b' } }],
    [fee(1), fee(2)],
  ] as [Change, Change][]) {
    expect(merge(mine, theirs)).toEqual({ status: 'update-required' });
  }
  // 知らない値が同じなら、見える違いだけを選んでもらえる
  const paused = (name: string) => deadlines({ action: 'pause', name });
  expect(merge(paused('あ'), paused('い')).status).toBe('conflicted');
});

it('エージェントが入れた項目に印が付き、まとめると、人が直した期限だけ外れる', () => {
  const theirs = addedByAgent(base, '架空', 3000);
  const marks = uncheckedItems(theirs);
  const key = `deadline:${first.id}`;
  const others = [`deadline:${second.id}`, `payment:${id(51)}`, `history:${id(61)}`];
  expect(marks).toEqual(expect.arrayContaining([key, ...others, 'cancellation', 'disposal']));
  const renamed = { ...theirs, deadlines: [{ ...first, name: '直した' }, second] };
  const merged = mergeProducts({ base: theirs, mine: markItemChecked(renamed, key), theirs });
  if (merged.status !== 'merged') throw new Error(merged.status);
  expect(uncheckedItems(merged.product)).toEqual(marks.filter((mark) => mark !== key));
});
