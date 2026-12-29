// 積立と再投資で足りない日を、エージェントから壊しにいく。値は架空のもの
import {
  type CalendarDate,
  fillRounds,
  reopenRound,
  uncheckedItems,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  newProduct,
  openRecord,
  sealProduct,
  setUp,
} from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const LOT = '000000000001';
const NOW = Date.UTC(2026, 11, 26, 3);
const FUND = {
  ...{ kind: 'asset', name: 'ほしぞら全世界株式' },
  asset: {
    ...{ type: 'fund', per: 10_000, dividendsCheckedAt: NOW },
    profile: { text: '世界の株に分けて持つ。', on: '2026-12-20' },
  },
  lots: [{ id: LOT, quantity: 100_000, plans: [{ amount: 54_321, day: 10, from: '2026-10' }] }],
  quotes: [{ on: '2026-12-25', price: 25_000, checkedAt: NOW }],
};

interface Result {
  readonly updated: boolean;
  readonly ignoredDates?: string[];
  readonly message?: string;
}

async function start(fields: object = FUND) {
  const made = await setUp();
  const { account, library, agent } = made;
  const id = await addProduct(library, account, fields);
  const update = async (input: object, by: Agent = agent) => {
    const { results } = await by.read<{ results: Result[] }>('update_assets', {
      updates: [{ id, ...input }],
    });
    const [first] = results;
    if (!first) throw new Error('結果がない');
    return first;
  };
  const saved = () => openRecord(account, id);
  return { ...made, id, update, saved };
}
const at = (on: string, price = 24_000) => ({ on, price });

describe('update_assets の dates を壊しにいく', () => {
  it('人が同じ月を先に記録した所へ書いても、1 か月に 1 つ', async () => {
    const { server, account, library, update, saved, id } = await start();
    const before = await saved();
    const byPerson = fillRounds(
      before,
      [{ on: '2026-10-13' as CalendarDate, price: 23_000 }],
      '2026-12-26' as CalendarDate,
      NOW,
    );
    if ('problem' in byPerson) throw new Error(byPerson.problem);
    let isWritten = false;
    beforeWrite({ server }, async () => {
      if (isWritten) return;
      isWritten = true;
      await library.write(id, 1, {
        record: await sealProduct(account, id, newProduct(byPerson.product), 2),
      });
    });
    const result = await update({ dates: [at('2026-10-13'), at('2026-11-10')] });
    expect(result).toMatchObject({ updated: true, ignoredDates: ['2026-10-13'] });
    const { trades } = await saved();
    expect(trades?.map(({ on, price }) => [on, price])).toEqual([
      ['2026-10-13', 23_000],
      ['2026-11-10', 24_000],
    ]);
  });

  it('追加の許可がないエージェントは、日付も見られない', async () => {
    const { server, browser, account } = await start();
    const reader = new Agent(server, (await connect(browser, account, { canAdd: false })).text);
    const response = await reader.call('list_stale_assets');
    expect(await response.text()).not.toContain('2026-10-13');
  });

  it('基準価額の小数の桁あふれ、分配金が基準価額以上、none と値段の併記は、書かない', async () => {
    const { agent, id, saved } = await start();
    const wrong: unknown[] = [
      [{ on: '2026-10-13', price: 24_000.000_01 }],
      [{ on: '2026-10-13', price: 1_000_000_000 }],
      [{ on: '2026-10-13', price: -1 }],
      [{ on: '2026-10-13', price: '24000' }],
      [{ on: '2026-10-13', none: true, distribution: 0 }],
      [{ on: '2026-10-13', none: true, priceChecked: true }],
    ];
    for (const dates of wrong) {
      const result = await agent.result('update_assets', { updates: [{ id, dates }] });
      expect([dates, result.isError]).toEqual([dates, true]);
    }
    const bigger = await agent.result('update_assets', {
      updates: [{ id, dates: [{ ...at('2026-10-13'), distribution: 24_000 }] }],
    });
    expect(bigger.text).toContain('"updated":false');
    expect((await saved()).trades).toBeUndefined();
  });

  it('「その日はない」を何度返しても、10 回で頼まなくなり、値段と確かめた時刻は変わらない', async () => {
    const { agent, update, saved } = await start();
    let on = '2026-10-13';
    for (let count = 0; count <= 10; count += 1) {
      await update({ dates: [{ on, none: true }] });
      const found = await agent.read<{ assets: { pastDates?: { on: string }[] }[] }>(
        'list_stale_assets',
      );
      on = found.assets[0]?.pastDates?.[0]?.on ?? '';
    }
    expect(on).toBe('2026-11-10');
    const product = await saved();
    expect(product.quotes).toEqual(FUND.quotes);
    expect(product.trades).toBeUndefined();
    expect(product.rounds?.[0]?.plan?.moved).toEqual([
      expect.objectContaining({ month: '2026-10', tries: 11 }),
    ]);
  });
});

const OTHER = '000000000002';
const TWO_LOTS = {
  ...FUND,
  asset: { ...FUND.asset, distribution: { day: 20, months: [12] } },
  lots: [
    { id: LOT, quantity: 100_000, plans: [{ amount: 54_321, day: 10, from: '2026-11' }] },
    {
      ...{ id: OTHER, quantity: 200_000, plans: [{ amount: 30_000, day: 10, from: '2026-11' }] },
      reinvests: [{ from: '2026-12' }],
    },
  ],
};
/** 1 回に渡せるのは 3 日まで。積立の 2 日と、決算日 */
const PLAN_DATES = [at('2026-11-10'), at('2026-12-10')];
const PAYDAY = '2026-12-21';
const paid = (distribution?: number, price = 24_000) => ({
  ...at(PAYDAY, price),
  ...(distribution !== undefined && { distribution }),
});
const roundMarks = (product: Parameters<typeof uncheckedItems>[0]) =>
  uncheckedItems(product).filter((key) => key.startsWith('round:'));

describe('2 つの持ち分と複数の日で、断ったら何も書かない', () => {
  const latest = { price: 25_100, priceOn: '2026-12-25' };

  it.each([
    ['最後の日の分配金が大きすぎる', [...PLAN_DATES, paid(2400.0001)], latest],
    ['最後の日の値段が跳んでいる', [...PLAN_DATES, paid(0, 60_000)], latest],
    ['最後の日の分配金がない', [...PLAN_DATES, paid()], latest],
    ['途中の日で 1 口も買えない', [at('2026-11-10'), big('2026-12-10'), paid(0)], latest],
    ['最後の日の分配金が基準価額以上', [...PLAN_DATES, big(PAYDAY, 24_000, 24_000)], latest],
    ['いまの値段だけが跳んでいる', [...PLAN_DATES, paid(0)], { ...latest, price: 90_000 }],
    ['いまの値段の日が先', [...PLAN_DATES, paid(0)], { ...latest, priceOn: '2027-01-01' }],
  ])('%s', async (_, dates, price) => {
    const { update, saved } = await start(TWO_LOTS);
    const before = await saved();
    expect(await update({ ...price, dates })).toMatchObject({ updated: false });
    expect(await saved()).toEqual(before);
  });

  it('値段のない資産では、確かめた日が混ざっていても、ほかの日を比べられなければ書かない', async () => {
    const { update, saved } = await start({ ...TWO_LOTS, quotes: [] });
    const before = await saved();
    const dates = [{ ...at('2026-11-10'), priceChecked: true }, at('2026-12-10')];
    expect(await update({ dates })).toMatchObject({ updated: false, date: '2026-12-10' });
    expect(await saved()).toEqual(before);
  });

  it('値段のない資産で、一緒に渡した値段の日が先なら、日付の分も書かない', async () => {
    const { update, saved } = await start({ ...TWO_LOTS, quotes: [] });
    const before = await saved();
    const result = await update({ price: 24_000, priceOn: '2027-01-01', dates: PLAN_DATES });
    expect(result).toMatchObject({ updated: false });
    expect(await saved()).toEqual(before);
  });
});

/** 値段の桁を確かめたと言って送るもの */
function big(on: string, price = 999_999_999, distribution?: number) {
  return { on, price, priceChecked: true, ...(distribution !== undefined && { distribution }) };
}

describe('同じ日を、同時に入れる', () => {
  it('同じ呼び出しを 2 つ並べても、持ち分と月ごとに 1 つ', async () => {
    const { update, saved } = await start(TWO_LOTS);
    const input = { dates: [...PLAN_DATES, paid(100)] };
    await Promise.all([update(input), update(input)]);
    const { trades = [] } = await saved();
    const slots = trades.map(({ lotId, on }) => `${lotId} ${on}`);
    expect(slots).toHaveLength(5);
    expect(new Set(slots).size).toBe(5);
  });

  it.each([
    ['分配金 0 が後', 100, 0],
    ['分配金 0 が先', 0, 100],
  ])('違う分配金が重なっても、買い増しと印の両方は残らない (%s)', async (_, first, second) => {
    const { update, saved } = await start(TWO_LOTS);
    await update({ dates: PLAN_DATES });
    await Promise.all([update({ dates: [paid(first)] }), update({ dates: [paid(second)] })]);
    const product = await saved();
    const bought = product.trades?.filter(({ from }) => from === 'reinvest') ?? [];
    expect(bought.length + roundMarks(product).length).toBe(1);
  });

  it('断る呼び出しと重なっても、断った側の値は残らない', async () => {
    const { update, saved } = await start(TWO_LOTS);
    await Promise.all([
      update({ dates: PLAN_DATES }),
      update({ dates: [at('2026-11-10', 90_000)] }),
    ]);
    const { trades = [] } = await saved();
    expect(trades.map(({ price }) => price)).not.toContain(90_000);
  });
});

describe('もう一度入れる回', () => {
  it('人がもう一度頼んだ回を入れ直すと買い増しは 1 つで、また 0 なら、また印が付く', async () => {
    const { account, library, update, saved, id } = await start(TWO_LOTS);
    await update({ dates: PLAN_DATES });
    await update({ dates: [paid(0)] });
    const key = `round:${OTHER}:2026-12`;
    expect(roundMarks(await saved())).toEqual([key]);
    const reopen = async (version: number) => {
      const reopened = reopenRound(await saved(), { lotId: OTHER, month: '2026-12' }, NOW);
      if (typeof reopened === 'string') throw new Error(reopened);
      await library.write(id, version, {
        record: await sealProduct(account, id, newProduct(reopened), version + 1),
      });
    };
    // 足した後と、積立、0 の回で、版は 3
    await reopen(3);
    expect(roundMarks(await saved())).toEqual([]);
    expect(await update({ dates: [paid(0)] })).toMatchObject({ updated: true });
    expect(roundMarks(await saved())).toEqual([key]);
    await reopen(5);
    expect(await update({ dates: [paid(100)] })).toMatchObject({ updated: true });
    const product = await saved();
    expect(roundMarks(product)).toEqual([]);
    expect(product.trades?.filter(({ from }) => from === 'reinvest')).toHaveLength(1);
  });
});
