// 暗号資産の道具を壊しにいく: 単位の往復と、記録の値の漏れ (docs/assets.md の「暗号資産」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addProduct, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26
const LOT = '000000000001';
/** 記録の値が、見せる値の一部にならない数を選ぶ */
const CHEAP = {
  ...{ kind: 'asset', name: '架空の安いコイン' },
  asset: { type: 'crypto', per: 1_000_000, code: 'YYY' },
  // 1 枚 0.0011223344 円 (記録は 1122.3344)
  lots: [{ id: LOT, holder: 'はると', quantity: 3_000_000, cost: 1122.3344 }],
  quotes: [{ on: '2026-12-24', price: 1324.3546, checkedAt: 1 }],
};
const RECORDED = /1122\.3344|1324\.3546|1500\.5|1600\.25/;

interface Detail {
  readonly version: number;
  readonly lots: { readonly id: string; readonly quantity: number; readonly cost: number }[];
  readonly trades?: { readonly id: string }[];
}

async function start(fields: object = CHEAP) {
  const made = await setUp();
  const id = await addProduct(made.library, made.account, fields);
  const detail = () => made.agent.read<Detail>('get_product', { id });
  const edit = async (input: object) =>
    made.agent.result('update_product', { id, version: (await detail()).version, ...input });
  const saved = () => openRecord(made.account, id);
  return { ...made, id, detail, edit, saved };
}

describe('記録の値が、どの返事にも出ない', () => {
  it('売買・持ち分・値段の道具を通して、1 枚を単位にした値だけが出る', async () => {
    const { agent, id, detail, edit, saved } = await start();
    const answers: string[] = [];
    const call = async (name: string, input: object = {}) => {
      const answer = await agent.result(name, input);
      answers.push(answer.text);
      return answer;
    };
    const buy = { id, kind: 'buy', on: '2026-12-01', quantity: 1000, price: 0.001_500_5 };
    expect((await call('record_trade', buy)).isError).not.toBe(true);
    await call('record_trade', buy);
    await call('record_trade', { ...buy, price: undefined, priceUnknown: true });
    const [trade] = (await detail()).trades ?? [];
    expect((await edit({ trades: [{ id: trade?.id, price: 0.001_600_25 }] })).isError).not.toBe(
      true,
    );
    expect((await saved()).trades).toMatchObject([{ quantity: 1000, price: 1600.25 }]);
    // いまの数と平均の買値を、そのまま返しても断らない
    const [lot] = (await detail()).lots;
    const same = await edit({ lots: [{ id: LOT, quantity: lot?.quantity, cost: lot?.cost }] });
    expect(same.isError, same.text).not.toBe(true);
    await call('get_product', { id });
    await call('find_products', {});
    await call('list_stale_assets');
    await call('update_prices', { prices: [{ id, price: 1, priceOn: '2026-12-25' }] });
    await call('update_prices', { prices: [{ id, price: 0.0012, priceOn: '2026-12-23' }] });
    await call('update_assets', { updates: [{ id, price: 1, priceOn: '2026-12-25' }] });
    await call('add_product', {
      ...{ kind: 'asset', name: '架空の安いコイン' },
      asset: { type: 'crypto', cheapCoin: true },
    });
    await edit({ lots: [{ holder: 'はると', quantity: lot?.quantity, cost: lot?.cost }] });
    for (const answer of answers) expect(answer).not.toMatch(RECORDED);
  });

  it('数を合わせた記録を、枚数で直せる', async () => {
    const { edit, saved } = await start({
      ...CHEAP,
      trades: [
        {
          ...{ id: '000000000002', lotId: LOT, on: '2026-03-01', kind: 'adjust' },
          ...{ quantity: 2_000_000, cost: 1500.5 },
        },
      ],
    });
    const answer = await edit({
      trades: [{ id: '000000000002', quantity: 9_999_999_999, cost: 0.000_000_000_1 }],
    });
    expect(answer.isError, answer.text).not.toBe(true);
    expect((await saved()).trades).toMatchObject([{ quantity: 9_999_999_999, cost: 0.0001 }]);
    const fine = await edit({ trades: [{ id: '000000000002', quantity: 1.000_01 }] });
    expect(fine.isError).toBe(true);
  });
});
