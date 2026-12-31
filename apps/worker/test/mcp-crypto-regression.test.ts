// 暗号資産の道具を壊しにいく: 単位の往復と、記録の値の漏れ (docs/assets.md の「暗号資産」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addProduct, setUp, openRecord } from './support/mcp.ts';

// テストの「今日」は 2026-12-26
interface Detail {
  readonly version: number;
}

async function start(fields: object) {
  const made = await setUp();
  const id = await addProduct(made.library, made.account, fields);
  const detail = () => made.agent.read<Detail>('get_product', { id });
  const edit = async (input: object) =>
    made.agent.result('update_product', { id, version: (await detail()).version, ...input });
  return { ...made, id, detail, edit };
}

describe('値段の記録だけに値段がある「ほか」', () => {
  it('暗号資産にしても、まとめて入れた値段が残る', async () => {
    const { agent, id, detail, edit } = await start({
      ...{ kind: 'asset', name: '架空のもの' },
      asset: { type: 'other' },
    });
    await agent.read('update_prices', { prices: [{ id, price: 500, priceOn: '2026-12-25' }] });
    expect(await detail()).toMatchObject({ quote: { price: 500, on: '2026-12-25' } });
    expect((await edit({ asset: { type: 'crypto' } })).isError).not.toBe(true);
    expect(await detail()).toMatchObject({ quote: { price: 500, on: '2026-12-25' } });
  });

  it('大きく違う値段は、写した後も、確かめてもらう', async () => {
    const { account, agent, id, edit } = await start({
      ...{ kind: 'asset', name: '架空のもの', asset: { type: 'other' } },
    });
    const at = (price: number, priceOn: string) => ({ id, price, priceOn, priceChecked: true });
    await agent.read('update_prices', { prices: [at(500, '2026-12-24')] });
    await agent.read('update_prices', { prices: [at(5000, '2026-12-25')] });
    expect((await edit({ asset: { type: 'crypto' } })).isError).not.toBe(true);
    const marks = (await openRecord(account, id)).agent?.unchecked ?? [];
    expect(marks.filter((key) => key.startsWith('ask:'))).toEqual(['ask:quote:2026-12-25']);
  });
});
