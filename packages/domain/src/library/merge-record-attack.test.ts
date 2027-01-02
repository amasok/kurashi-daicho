// 足した項目 (期限・支払い・更新の記録・解約・手放し・種類) を含む記録を、種を固定した乱数で直してまとめる。
// 1 つ前の画面の書き直しと、エージェントの印も重ねる。値は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, markChecked, uncheckedItems } from './agent-mark.ts';
import { historyOf, renewDeadline } from './history.ts';
import { itemKey, itemValue, LISTS, type ListItem, SINGLE_FIELDS } from './items.ts';
import { mergeProducts, type Side } from './merge.ts';
import { paidEstimate } from './money.ts';
import { parseProduct as parsePrevious } from './previous-product.fixture.ts';
import { type Deadline, type Payment, parseProduct, type Product } from './product.ts';
import { careIdOf, date, everything, id, without } from './test-support.ts';

type Fields = Record<string, unknown>;

/** 種を固定した乱数 (mulberry32) */
function random(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) % limit;
  };
}
type Random = ReturnType<typeof random>;

const LIST_NAMES = Object.keys(LISTS) as ListItem[];
const ALL_KEYS = (products: readonly Product[]): string[] => [
  ...SINGLE_FIELDS,
  ...LIST_NAMES.flatMap((item) => [
    ...new Set(
      products.flatMap((p) => (p[LISTS[item]] ?? []).map((found) => itemKey(item, found.id))),
    ),
  ]),
];
const json = (value: unknown) => (value === undefined ? 'undefined' : JSON.stringify(value));
const listOf = (product: Product, item: ListItem) =>
  (product[LISTS[item]] ?? []) as readonly unknown[] as readonly Fields[];

const base = (): Product => {
  const { careLog = [], trades = [], ...rest } = without(everything, 'disposedOn', 'disposal');
  // やることか持ち分を消しても、記録が残っていれば戻る。ここでは項目ごとの決まりだけを見るので、切り離しておく
  const plain = {
    ...rest,
    careLog: careLog.map((found) => ({ ...found, taskId: careIdOf(99) })),
    trades: trades.map((found) => ({ ...found, lotId: careIdOf(98) })),
  };
  return JSON.parse(JSON.stringify(plain)) as Product;
};

/** 画面かエージェントの、1 回の直し。値は呼ぶたびに違う */
function change(next: Random, product: Product, value: () => string): Product {
  const n = () => Number(value().split('-')[1]);
  const item = LIST_NAMES[next(LIST_NAMES.length)] ?? 'deadline';
  const list = listOf(product, item);
  const at = next(list.length || 1);
  const target = list[at];
  const withList = (items: readonly unknown[]) => ({ ...product, [LISTS[item]]: items });
  const put = (fields: Fields) =>
    target
      ? withList(list.map((found) => (found === target ? { ...found, ...fields } : found)))
      : product;
  switch (next(12)) {
    case 0:
      return { ...product, name: value() };
    case 1:
      return next(3) === 0
        ? without(product, 'cancellation')
        : { ...product, cancellation: { ...product.cancellation, fee: value() } };
    case 2:
      return {
        ...product,
        disposedOn: date(`2026-0${String(1 + next(8))}-01`),
        disposal: { how: next(5) === 0 ? value() : 'sold', to: value() },
      };
    case 3:
      // 1 つ前の画面の「手放すのを取り消す」は、日だけを消す
      return without(product, 'disposedOn');
    case 4:
      if (item === 'deadline') return put({ name: value() });
      if (item === 'payment') return put({ name: value() });
      if (item === 'care') return put({ name: value() });
      if (['history', 'purchase', 'careLog', 'fuel'].includes(item)) return put({ note: value() });
      if (item === 'link') return put({ name: value() });
      if (item === 'stock') return put({ unit: value() });
      if (item === 'lot') return put({ holder: value() });
      if (item === 'trade') return put({ price: n() });
      if (item === 'dividend' || item === 'dividendLog') return put({ amount: n() });
      if (item === 'benefit') return put({ spend: n() });
      if (item === 'stockSplit') return put({ to: n() + 1 });
      return put({ notice: [n()] });
    case 5:
      if (item === 'deadline') return put({ action: next(2) ? value() : 'auto' });
      if (item === 'payment') return put({ stoppedOn: date('2026-11-30') });
      return put({ future: value() });
    case 6:
      return target ? withList(list.filter((found) => found !== target)) : product;
    case 7: {
      const hasShortId = [
        ...['care', 'careLog', 'fuel', 'lot', 'stock', 'dividend', 'dividendLog', 'trade'],
        ...['benefit', 'stockSplit'],
      ].includes(item);
      const added = hasShortId ? careIdOf(500 + next(3)) : id(500 + next(3));
      if (list.some((found) => found.id === added) || item === 'link' || item === 'warranty')
        return product;
      const made =
        item === 'deadline'
          ? { id: added, name: value(), action: 'renew', dueOn: date('2027-03-01') }
          : item === 'payment' || item === 'care'
            ? { id: added, name: value() }
            : item === 'lot'
              ? { id: added, quantity: 1, holder: value() }
              : item === 'target'
                ? { id: added }
                : item === 'dividend'
                  ? { id: added, amount: n(), month: 3, checkedAt: 1 }
                  : item === 'dividendLog'
                    ? { id: added, on: date('2026-07-01'), amount: n() }
                    : item === 'stockSplit'
                      ? {
                          ...{ id: added, on: date(`203${String(1 + next(8))}-10-01`) },
                          ...{ from: 1, to: n() + 1 },
                        }
                      : item === 'benefit'
                        ? { id: added, name: value(), kind: 'amount', months: [3], steps: [] }
                        : item === 'trade'
                          ? {
                              ...{ id: added, lotId: careIdOf(98), on: date('2026-07-01') },
                              ...{ kind: 'buy', quantity: 1, price: n() },
                            }
                          : {
                              id: added,
                              on: date('2026-07-01'),
                              ...(item === 'stock'
                                ? { quantity: 1, unit: value() }
                                : { note: value() }),
                              ...(item === 'careLog' && { taskId: careIdOf(99) }),
                            };
      return withList([...list, made]);
    }
    case 8:
      return { ...product, kind: 'car', [next(2) ? 'future' : 'later']: value() };
    case 9: {
      const [found] = (product.deadlines ?? []).filter(({ action }) => action === 'renew');
      if (!found) return product;
      const renewed = renewDeadline(
        product,
        {
          id: id(2000 + n()),
          deadlineId: found.id,
          // 値で見分けるので、次の期限も毎回違うものにする
          dueOn: date(`${String(2030 + n())}-01-31`),
          on: date('2026-12-01'),
          note: value(),
        },
        product.editedAt,
      );
      return typeof renewed === 'string' ? product : renewed;
    }
    default:
      return product;
  }
}

/** この違いは、画面に出せるか。出せない違いがあれば「更新が要ります」になってよい */
function hasUnseen(mine: Product, theirs: Product, from: Product): boolean {
  const unseenOf = (value: unknown) => {
    const fields = (value ?? {}) as Fields;
    const action = ['renew', 'auto', 'end'].includes(fields.action as string) ? '' : fields.action;
    const how = ['sold', 'given', 'discarded'].includes(fields.how as string) ? '' : fields.how;
    return json([fields.future, action, how]);
  };
  const differs = (pick: (p: Product) => unknown) => {
    const [b, m, t] = [from, mine, theirs].map((p) => json(pick(p)));
    return m !== t && b !== m && b !== t;
  };
  if (['future', 'later'].some((name) => differs((p) => (p as unknown as Fields)[name])))
    return true;
  return ALL_KEYS([from, mine, theirs]).some((key) => {
    const m = itemValue(mine, key).value;
    const t = itemValue(theirs, key).value;
    return (
      m !== undefined &&
      t !== undefined &&
      differs((p) => itemValue(p, key).value) &&
      unseenOf(m) !== unseenOf(t)
    );
  });
}

const SEEDS = 6000;

describe('足した項目を含む 3 つの記録', () => {
  it(
    '片方だけの変更が残り、kind が消えず、読める形になり、入れ替えても同じ結論になる',
    { timeout: 60_000 },
    () => {
      const seen = { merged: 0, conflicted: 0, 'update-required': 0 };
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        const next = random(seed);
        let serial = 0;
        const value = () => `v-${String(++serial)}`;
        const from = base();
        const edit = (time: number) => {
          let out: Product = JSON.parse(JSON.stringify(from)) as Product;
          for (let count = next(4); count > 0; count -= 1) out = change(next, out, value);
          return { ...out, editedAt: time };
        };
        const [mine, theirs] = [edit(2000), edit(3000)];
        for (const side of [mine, theirs]) {
          expect(parseProduct(json(side)).status, `seed ${String(seed)}`).toBe('editable');
        }
        const versions = { base: from, mine, theirs };
        const first = mergeProducts(versions);
        const reverse = mergeProducts({ base: from, mine: theirs, theirs: mine });
        seen[first.status] += 1;
        expect(reverse.status, `seed ${String(seed)}`).toBe(first.status);
        // 画面に出せない違いがあるときだけ、必ず「更新が要ります」
        expect(first.status === 'update-required', `seed ${String(seed)}`).toBe(
          hasUnseen(mine, theirs, from),
        );
        if (first.status === 'update-required') continue;
        const choices: Record<string, Side> = {};
        if (first.status === 'conflicted') {
          for (const { key } of first.conflicts) choices[key] = next(2) ? 'mine' : 'theirs';
        }
        const done = mergeProducts(versions, choices);
        if (done.status !== 'merged') expect.fail(`seed ${String(seed)}: ${done.status}`);
        const merged = done.product;
        expect(parseProduct(json(merged)), `seed ${String(seed)}`).toEqual({
          status: 'editable',
          product: merged,
        });
        expect(merged.kind, `seed ${String(seed)}`).toBe('car');

        const keys = ALL_KEYS([from, mine, theirs, merged]);
        const names = [...keys, 'future', 'later'];
        for (const key of names) {
          const pick = (p: Product) =>
            json(
              key === 'future' || key === 'later'
                ? (p as unknown as Fields)[key]
                : itemValue(p, key).value,
            );
          const [b, m, t, now] = [from, mine, theirs, merged].map(pick);
          const at = `seed ${String(seed)} ${key}`;
          if (choices[key]) {
            expect(now, at).toBe(choices[key] === 'mine' ? m : t);
          } else {
            // 並びの項目は、片方が外して片方が直していれば、聞かずに直したほうを残す
            const kept = m !== b && t !== b && m === 'undefined' ? t : m === b ? t : m;
            expect(now, at).toBe(kept);
            if (m !== b && t !== b && m !== 'undefined' && t !== 'undefined') expect(t, at).toBe(m);
          }
        }
      }
      for (const count of Object.values(seen)) expect(count).toBeGreaterThan(SEEDS / 100);
    },
  );

  it.each(LIST_NAMES)('並びの %s の知らない項目が両側で違えば、選ばせない', (item) => {
    const from: Product = {
      ...base(),
      links: [{ id: id(71), type: 'other', name: '紙', url: 'https://example.com/a' }],
    };
    const edit = (label: string): Product => ({
      ...from,
      [LISTS[item]]: listOf(from, item).map((found) => ({ ...found, future: label })),
    });
    const result = mergeProducts({ base: from, mine: edit('a'), theirs: edit('b') });
    expect(result).toEqual({ status: 'update-required' });
  });

  it.each(['mine', 'theirs'] as const)(
    '元が分からなくても、片方にしかない kind を残す (%s にある)',
    (side) => {
      const person: Product = { ...base(), kind: 'person' };
      const plain = without(person, 'kind') as Product;
      const versions =
        side === 'mine'
          ? { base: null, mine: person, theirs: plain }
          : { base: null, mine: plain, theirs: person };
      const result = mergeProducts(versions);
      if (result.status !== 'merged') throw new Error(result.status);
      expect(result.product.kind).toBe('person');
    },
  );
});

describe('2 台の端末とエージェントが、足した項目を重ねて書く', () => {
  it('見ていないエージェントの値には印が残り、見た値の印は戻らない', { timeout: 60_000 }, () => {
    const problems: string[] = [];
    for (let seed = 1; seed <= 2500 && problems.length < 5; seed += 1) {
      const next = random(seed);
      let serial = 0;
      let time = 1000;
      const value = () => `v-${String(++serial)}`;
      const seen = new Set<string>();
      const byAgent = new Set<string>();
      const signature = (p: Product, key: string) => `${key}=${json(itemValue(p, key).value)}`;
      let server: Product = base();
      const devices = [0, 1].map(() => ({ base: server, mine: server, looked: new Set<string>() }));
      for (let step = 0; step < 12; step += 1) {
        const device = devices[next(2)];
        if (!device) continue;
        const action = next(4);
        ++time;
        if (action === 0) {
          let out = server;
          for (let count = 1 + next(3); count > 0; count -= 1) out = change(next, out, value);
          const written = editedByAgent(server, { ...out, editedAt: time }, 'お手伝い', time);
          for (const key of ALL_KEYS([server, written])) {
            if (signature(server, key) !== signature(written, key)) {
              byAgent.add(signature(written, key));
            }
          }
          server = written;
          continue;
        }
        if (action === 1) {
          // 人の直しは、いまの画面と同じに、すべて確かめたことにする
          for (const key of uncheckedItems(device.mine)) {
            device.looked.add(signature(device.mine, key));
          }
          const edited = markChecked({ ...change(next, device.mine, value), editedAt: time });
          for (const key of ALL_KEYS([device.mine, edited])) {
            if (signature(device.mine, key) !== signature(edited, key)) {
              device.looked.add(signature(edited, key));
            }
          }
          device.mine = edited;
          continue;
        }
        if (device.mine === device.base) {
          device.base = device.mine = server;
          continue;
        }
        const versions = { base: device.base, mine: device.mine, theirs: server };
        let result = mergeProducts(versions);
        const chosen: Record<string, Side> = {};
        if (result.status === 'conflicted') {
          for (const { key } of result.conflicts) {
            chosen[key] = next(2) === 0 ? 'mine' : 'theirs';
            seen.add(signature(versions.mine, key));
            seen.add(signature(versions.theirs, key));
          }
          result = mergeProducts(versions, chosen);
        }
        if (result.status === 'update-required') break;
        const at = `seed ${String(seed)} step ${String(step)}`;
        if (result.status !== 'merged') {
          problems.push(`${at}: ${result.status}`);
          break;
        }
        const merged = result.product;
        for (const found of device.looked) seen.add(found);
        if (parseProduct(json(merged)).status !== 'editable') problems.push(`${at}: 読めない`);
        const unchecked = uncheckedItems(merged);
        for (const key of ALL_KEYS([merged])) {
          if (itemValue(merged, key).value === undefined) continue;
          const now = signature(merged, key);
          if (byAgent.has(now) && !seen.has(now) && !unchecked.includes(key)) {
            problems.push(`${at}: 見ていない値の印が消えた ${now}`);
          }
          if (seen.has(now) && unchecked.includes(key)) {
            problems.push(`${at}: 見た値に印が戻った ${now}`);
          }
        }
        server = merged;
        device.base = device.mine = merged;
      }
    }
    expect(problems).toEqual([]);
  });
});

describe('2 台が別々に「更新した」を押す', () => {
  const payment: Payment = { id: id(51), name: '任意保険' };
  const deadline: Deadline = {
    id: id(41),
    name: '車検',
    action: 'renew',
    dueOn: date('2026-01-31'),
  };
  const from: Product = {
    ...base(),
    deadlines: [deadline],
    payments: [payment],
    history: [{ id: id(61), on: date('2025-01-31'), paymentId: id(51), amount: 100, every: 12 }],
  };
  const renew = (historyId: string, on: string, amount: number) => {
    const out = renewDeadline(
      from,
      {
        id: historyId,
        deadlineId: id(41),
        dueOn: date('2028-01-31'),
        on: date(on),
        paymentId: id(51),
        amount,
        every: 24,
      },
      2000,
    );
    if (typeof out === 'string') throw new Error(out);
    return out;
  };

  it.each([
    ['同じ金額で、別の日', 200, '2026-02-10'],
    ['違う金額', 300, '2026-01-20'],
  ])('聞かずにまとまり、払った額は二重に数えない: %s', (_name, amount, on) => {
    const mine = renew(id(72), '2026-01-20', 200);
    const theirs = renew(id(71), on, amount);
    for (const [a, b] of [
      [mine, theirs],
      [theirs, mine],
    ] as const) {
      const result = mergeProducts({ base: from, mine: a, theirs: b });
      if (result.status !== 'merged') throw new Error(result.status);
      const merged = result.product;
      expect(merged.deadlines).toEqual(mine.deadlines);
      expect(historyOf(merged)).toHaveLength(amount === 200 ? 2 : 3);
      expect(paidEstimate(merged, payment, date('2026-12-27'))).toBe(100 + amount);
    }
  });
});

describe('1 つ前の画面が書き直した記録と、いまの画面の記録', () => {
  /** 1 つ前の画面で開いて直し、書く */
  const previous = (product: Product, edit: (read: Fields) => Fields): Product => {
    const read = parsePrevious(json(product));
    if (read.status !== 'editable') throw new Error('1 つ前の画面で読めない');
    const written = json({ ...edit(read.product as unknown as Fields), editedAt: 3000 });
    const now = parseProduct(written);
    if (now.status !== 'editable') throw new Error('いまの画面で読めない');
    return now.product;
  };
  const from = everything;
  const mine: Product = {
    ...from,
    deadlines: from.deadlines?.map((found) => ({ ...found, name: `${found.name}の新` })) ?? [],
    disposal: { ...from.disposal, to: '別の店' },
    editedAt: 2000,
  };

  it('名前を直した分と、足した項目の直しが、どちらも残る', () => {
    const theirs = previous(from, (read) => ({ ...read, name: '新しい名前' }));
    const result = mergeProducts({ base: from, mine, theirs });
    expect(result).toEqual({
      status: 'merged',
      product: { ...mine, name: '新しい名前', editedAt: 3000 },
    });
  });

  it('1 つ前の画面で手放すのを取り消すと disposal だけが残るが、手放し先の直しと重なっても読める', () => {
    const theirs = previous(from, (read) => without(read as { disposedOn?: string }, 'disposedOn'));
    const result = mergeProducts({ base: from, mine, theirs });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(result.product.disposedOn).toBeUndefined();
    expect(result.product.kind).toBe('car');
    expect(parseProduct(json(result.product)).status).toBe('editable');
  });

  it('1 つ前の画面が保証を直しても、知らせる時期は残る', () => {
    const theirs = previous(from, (read) => ({
      ...read,
      warranties: (read.warranties as Fields[]).map((found) => ({ ...found, months: 36 })),
    }));
    const result = mergeProducts({ base: from, mine, theirs });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(result.product.warranties).toEqual([
      { ...from.warranties[0], months: 36, notice: [30, 7] },
    ]);
  });
});
