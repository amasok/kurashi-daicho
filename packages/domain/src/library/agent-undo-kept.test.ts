// 前の内容に戻すときに、人が後から決めたことを残す (docs/assets.md の「前の内容に戻す」)。中身は架空のもの
import { describe, expect, it } from 'vitest';
import { sortForeign } from './asset-record.ts';
import { withHighDividend } from './dividend-record.ts';
import { addEntry, removeDeadline } from './entries.ts';
import { addPurchase } from './purchases.ts';
import { latestRound, readSignalSchedule, restoredSchedule } from '../reminder/index.ts';
import type { ProductLink, Schedule } from './product.ts';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { keysOfGroups, undoGroups, undone, undoPlan } from './agent-undo.ts';
import { setBalance } from './balance.ts';
import { createBasis } from './holding-basis.ts';
import { setDividends } from './dividend-record.ts';
import { withMmf } from './mmf-record.ts';
import type { Product } from './product.ts';
import {
  careIdOf,
  date,
  everything,
  id,
  mmf,
  product,
  stock,
  supply,
  without,
} from './test-support.ts';

const AT = 2_000_000_000_000;
const ok = <T>(found: T | string): T => {
  if (typeof found === 'string') throw new Error(found);
  return found;
};
const write = (from: Product, after: Product) => editedByAgent(from, after, '架空の係', AT);
const all = (from: Product): Product => {
  const keys = keysOfGroups(undoPlan(from, undoGroups(from), AT + 99).groups);
  return keys.length === 0 ? from : ok(undone(from, from, keys, AT + 99));
};
const first = { id: careIdOf(11), amount: 50, month: 3, checkedAt: 1 };
const second = { id: careIdOf(12), amount: 50, month: 9, checkedAt: 1 };
const twice: Product = { ...stock, dividends: [first, second] };
const once = write(twice, ok(setDividends(twice, { dividends: [{ ...first, amount: 100 }] }, AT)));

describe('人が後から直したもの', () => {
  it('人が配当の予定を直した後は、消えた回を足し戻して額を増やさない', () => {
    const fixed = ok(setDividends(once, { dividends: [{ ...first, amount: 120 }] }, AT + 10));
    expect(all(fixed).dividends).toEqual(fixed.dividends);
  });

  it('人が配当の予定をすべて消した後は、足し戻さない', () => {
    const fixed = ok(setDividends(once, { dividends: [] }, AT + 10));
    expect(all(fixed).dividends).toBeUndefined();
  });

  const today = date('2026-12-29');
  const got = ok(setBalance(mmf, { on: today, amount: 15_000 }, AT));
  const bought = write(mmf, ok(withMmf(got, { paidYen: 2_250_000 }, today, AT)));

  it('人が残高を直した後に、MMF の払った額だけを前に戻さない', () => {
    const fixed = ok(setBalance(bought, { on: today, amount: 15_100 }, AT + 10));
    expect(all(fixed).asset?.paid).toEqual(fixed.asset?.paid);
  });

  it('細工した前の内容の積立が、上限と値の決まりを超えていたら、書き戻さない', () => {
    const edited = write(stock, {
      ...stock,
      lots: (stock.lots ?? []).map((lot) => ({ ...lot, quantity: 5 })),
    });
    const before = edited.agent?.before as { at: number; items: { key: string; value: object }[] };
    const plans = Array.from({ length: 40 }, (_, index) => ({
      ...{ from: `${String(2030 + index)}-01`, amount: -1e300, day: 99.5 },
    }));
    const items = before.items.map((item) => ({ ...item, value: { ...item.value, plans } }));
    // 共有の相手は、印 (`basis`) も作り直せる
    const map = new Map(items.map((item) => [item.key, item]));
    const basisOf = createBasis(edited, {
      keys: edited.agent?.unchecked ?? [],
      isWaiting: (key) => edited.agent?.unchecked.includes(key) ?? false,
      before: (key) => ({ known: map.has(key), value: map.get(key)?.value }),
    });
    const crafted = {
      ...edited,
      agent: {
        ...edited.agent,
        before: {
          ...before,
          items: items.map((item) => ({ ...item, basis: basisOf(item.key, item.value) })),
        },
      },
    } as unknown as Product;
    expect(all(crafted).lots?.[0]?.plans).toBeUndefined();
  });

  it('値段の印だけがあって、前もいまも値がなくても、落ちない', () => {
    const key = 'quote:2026-12-01';
    const record = {
      ...stock,
      quotes: [],
      agent: {
        ...{ name: '架空の係', at: AT, action: 'edited', unchecked: [key, `ask:${key}`] },
        before: { at: AT, items: [{ key }] },
      },
    } as unknown as Product;
    expect(() => all(record)).not.toThrow();
  });

  it('エージェントが消した配当の予定を人が入れ直したら、古い額に戻さない', () => {
    const gone = write(twice, ok(setDividends(twice, { dividends: [first] }, AT)));
    const inputs = [first, { amount: 70, month: 9 }];
    const fixed = ok(setDividends(gone, { dividends: inputs }, AT + 10));
    expect(all(fixed).dividends).toEqual(fixed.dividends);
    expect(uncheckedItems(fixed)).toEqual([]);
  });

  it('人が付けた「高配当」は残し、エージェントが変えた業種だけを戻す', () => {
    const from: Product = { ...stock, asset: { type: 'stock-jp', sector: '輸送用機器' } };
    const edited = write(from, { ...from, asset: { type: 'stock-jp', sector: '電気機器' } });
    const back = all(ok(withHighDividend(edited, true, AT + 10)));
    expect(back.asset).toEqual({ ...from.asset, highDividend: true });
  });

  it('エージェントが付けた「高配当」は、戻すと外れる', () => {
    const edited = write(stock, ok(withHighDividend(stock, true, AT)));
    expect(all(edited).asset).toEqual(stock.asset);
  });

  it('人が選んだ ETF は残し、エージェントが変えた銘柄のことと配当だけを戻す', () => {
    const from: Product = {
      ...without(stock, 'lots', 'quotes'),
      ...{ asset: { type: 'stock-foreign', code: 'HZ' }, dividends: [first] },
    };
    const edited = write(from, {
      ...from,
      asset: { type: 'stock-foreign', code: 'HY' },
      dividends: [{ ...first, amount: 99 }],
    });
    const back = all(ok(sortForeign(edited, 'etf', AT + 10)));
    expect(back.asset).toEqual({ type: 'etf', code: 'HZ' });
    expect(back.dividends?.[0]?.amount).toBe(50);
    const byAgent = write(from, ok(sortForeign(from, 'etf', AT)));
    expect(all(byAgent).asset).toEqual(from.asset);
  });
});

describe('リマインダーの予定', () => {
  const todo = (schedule: Partial<Schedule>): Product => ({
    ...{
      format: 1,
      kind: 'todo',
      name: '架空の水やり',
      warranties: [],
      documents: [],
      editedAt: 1,
    },
    schedule: {
      ...{ repeat: 'daily', time: '08:00', again: 1, to: 'all' },
      ...{ from: Date.parse('2026-12-01T00:00:00Z'), ...schedule },
    },
  });
  const moved = (from: Product, schedule: Partial<Schedule>) =>
    editedByAgent(
      from,
      { ...from, schedule: { ...(from.schedule as Schedule), ...schedule } },
      '架空の係',
      Date.parse('2026-12-31T00:00:00Z'),
    );
  const now = Date.parse('2027-01-01T00:00:00Z');
  const undo = (from: Product, at = now) => undone(from, from, ['schedule'], at, restoredSchedule);

  it('時刻を戻しても、過ぎた回を知らせず、2 台で戻しても同じ値になる', () => {
    const from = todo({});
    const edited = moved(from, { time: '20:00', from: Date.parse('2026-12-31T00:00:00Z') });
    const back = ok(undo(edited));
    expect(back.schedule).toMatchObject({ repeat: 'daily', time: '08:00' });
    const signal = readSignalSchedule(back.schedule as Schedule);
    expect(signal && latestRound(signal, now)).toBeUndefined();
    expect(ok(undo(edited, now + 3_600_000)).schedule).toEqual(back.schedule);
  });

  it('1 回だけの予定は、過ぎていたら戻さず、先なら前の日時に戻す', () => {
    const edited = (day: string) =>
      moved(todo({ repeat: 'once', date: date(day) }), { date: date('2027-01-10') });
    expect(undo(edited('2026-12-31'))).toBe('past');
    expect(
      undoPlan(edited('2026-12-31'), undoGroups(edited('2026-12-31')), now, restoredSchedule)
        .groups,
    ).toEqual([]);
    expect(ok(undo(edited('2027-01-05'))).schedule?.date).toBe('2027-01-05');
  });

  it('知らせ直す回数だけなら、回は変えない', () => {
    const edited = moved(todo({}), { again: 3 });
    expect(ok(undo(edited)).schedule).toEqual(todo({}).schedule);
    // 細工した回数は、読めない予定になるので書き戻さない
    expect(undo(moved(todo({ again: 60 }), { again: 3 }))).toBe('invalid');
  });
});

describe('数の上限と、つながり', () => {
  it('ほかのリンクがあっても、消したリンクと、直したリンクを戻せる', () => {
    const link = (number: number): ProductLink => ({
      ...{ id: id(300 + number), type: 'other', name: `資料${String(number)}` },
      url: 'https://example.com/a',
    });
    const from: Product = { ...product, documents: [], links: [link(1), link(2), link(3)] };
    const gone = write(from, { ...from, links: [link(1), link(3)] });
    expect(all(gone).links).toEqual([link(1), link(3), link(2)]);
    const renamed = write(from, { ...from, links: [link(1), { ...link(2), name: '別' }, link(3)] });
    expect(all(renamed).links).toEqual(from.links);
  });

  it('戻すと買った記録が上限を超えるなら、戻さない', () => {
    const purchase = (number: number) => ({
      ...{ id: id(1000 + number), on: date('2026-01-01'), price: 100 + number },
    });
    const from: Product = {
      ...without(supply, 'stocks'),
      purchases: Array.from({ length: 100 }, (_, index) => purchase(index)),
    };
    const edited = write(from, { ...from, purchases: from.purchases?.slice(1) ?? [] });
    const full = ok(addPurchase(edited, { ...purchase(200), on: date('2026-12-01') }, AT + 10));
    expect(undone(full, full, [`purchase:${id(1000)}`], AT + 99)).toBe('too-large');
  });

  it('期限を消してあっても、エージェントが消した更新の記録は戻せる', () => {
    const plain: Product = { ...product, documents: [] };
    const [deadline] = everything.deadlines ?? [];
    if (!deadline) throw new Error('期限がない');
    const entry = { id: id(900), on: date('2026-11-01'), deadlineId: deadline.id, name: '車検' };
    const from = ok(addEntry({ ...plain, deadlines: [deadline] }, 'history', entry as never, 1));
    const gone = removeDeadline(write(from, without(from, 'history')), deadline.id, AT + 10);
    expect(all(gone).history).toEqual(from.history);
  });
});
