// 資産を、道具の引数の細工と、件数の多さで、引き出せないか・書けないか (docs/assets.md)。値は架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addShared, allowVault, setUpShared } from './support/agent-shared.ts';
import { ON } from './support/signals.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const LOT = { id: '000000000001', holder: 'はると', quantity: 100, cost: 2000 };
const ASSET = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  asset: { type: 'stock-jp', code: '0000' },
  lots: [LOT],
};

async function setUp() {
  const { owner, vault, agent } = await setUpShared({ canDelete: true }, ON);
  await allowVault(owner, true, 'people');
  return { owner, vault, agent };
}
const records = async () =>
  (await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results;

describe('資産', () => {
  it('1 ページに収まらない数があっても、どのページにも出ない', async () => {
    const { owner, vault, agent } = await setUp();
    for (let number = 0; number < 60; number += 1) await addShared(owner, ASSET);
    let cursor: string | undefined;
    for (let turn = 0; turn < 10; turn += 1) {
      const result = await agent.result('find_products', { vault, ...(cursor && { cursor }) });
      expect(result.isError).toBe(false);
      expect(result.text).not.toMatch(/ほしぞら|はると|0000|unreadable/);
      cursor = /"cursor":"([^"]+)"/.exec(result.text)?.[1];
      if (!cursor) break;
    }
    expect(cursor).toBeUndefined();
  });

  it('ほかの記録を、引数で資産に変えられない。持ち分や値段も足せない', async () => {
    const { owner, vault, agent } = await setUp();
    const id = await addShared(owner, { name: '架空の加湿器' });
    const before = await records();
    for (const extra of [
      { kind: 'asset' },
      { asset: ASSET.asset },
      { lots: [LOT] },
      { quotes: [{ on: '2026-12-01', price: 1, checkedAt: 1 }] },
    ]) {
      const updated = await agent.result('update_product', { vault, id, version: 1, ...extra });
      expect([extra, updated.isError]).toEqual([extra, true]);
      const added = await agent.result('add_product', { vault, name: '別の架空の品', ...extra });
      expect([extra, added.isError]).toEqual([extra, true]);
    }
    expect(await records()).toEqual(before);
  });
});
