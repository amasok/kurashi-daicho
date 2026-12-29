// 資産を扱う道具から、決めた項目のほかが漏れないか、引数の細工で書けないか (docs/assets.md)。値は架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addShared, setUpShared } from './support/agent-shared.ts';
import { ON } from './support/signals.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const LOT = {
  ...{ id: '000000000001', holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
  ...{ quantity: 137, cost: 2011, boughtOn: '2024-02-03', shop: '架空の店' },
};
const ASSET = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  nickname: 'よびな',
  note: 'ひみつのメモ',
  asset: { type: 'stock-jp', code: '0000', highDividend: true },
  lots: [LOT],
  dividendLog: [{ id: '000000000009', on: '2024-06-01', amount: 45, received: 4913 }],
};

const setUp = () => setUpShared({ canDelete: true }, ON);
const records = async () =>
  (await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results;

describe('資産', () => {
  it('list_stale_assets は、どのページでも、数・買値・持ち主・口座・店・メモ・入った額を返さない', async () => {
    const { owner, vault, agent } = await setUp();
    for (let number = 0; number < 60; number += 1) await addShared(owner, ASSET);
    let [cursor, count] = [undefined as string | undefined, 0];
    for (let turn = 0; turn < 10; turn += 1) {
      const { text, isError } = await agent.result('list_stale_assets', {
        vault,
        ...(cursor && { cursor }),
      });
      expect(isError).toBe(false);
      // 乱数の ID と cursor に、同じ数字が並ぶことがある
      expect(text.replace(/"(id|cursor)":"[^"]+"/g, '')).not.toMatch(
        /はると|ひかり|137|2011|2024|架空の店|ひみつ|よびな|4913|specific/,
      );
      count += text.match(/ほしぞら/g)?.length ?? 0;
      cursor = /"cursor":"([^"]+)"/.exec(text)?.[1];
      if (!cursor) break;
    }
    expect([cursor, count]).toEqual([undefined, 60]);
  });

  it('ほかの記録を、引数で資産に変えられない。持ち分や値段も足せない', async () => {
    const { owner, vault, agent } = await setUp();
    const id = await addShared(owner, { name: '架空の加湿器' });
    const before = await records();
    for (const extra of [
      { kind: 'asset' },
      { asset: { code: '0000' } },
      { lots: [{ quantity: 1 }] },
      { dividends: [{ amount: 1, month: 6 }] },
      { quotes: [{ on: '2026-12-01', price: 1, checkedAt: 1 }] },
    ]) {
      const updated = await agent.result('update_product', { vault, id, version: 1, ...extra });
      expect([extra, updated.isError]).toEqual([extra, true]);
      const added = await agent.result('add_product', { vault, name: '別の架空の品', ...extra });
      expect([extra, added.isError]).toEqual([extra, true]);
    }
    const update = { id, price: 1, priceOn: '2026-01-05' };
    const { text } = await agent.result('update_assets', { vault, updates: [update] });
    expect(text).toContain('資産ではありません');
    expect(await records()).toEqual(before);
  });
});
