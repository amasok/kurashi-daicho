// 積立と再投資で足りない日を、エージェントから壊しにいく。値は架空のもの
import { type CalendarDate, fillRounds } from '@torisetsu/domain/library';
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
