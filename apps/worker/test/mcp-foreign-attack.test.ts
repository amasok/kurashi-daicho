// エージェントによる「海外株・ETF」の振り分けと、新しい版の資産を、壊しにいく (docs/assets.md)。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addShared, openShared, setUpShared } from './support/agent-shared.ts';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';

const OLD = {
  ...{ kind: 'asset', name: 'ほしぞら海外', note: '架空のメモ' },
  asset: { type: 'stock-foreign', code: 'ZZZZ', sector: '架空' },
  lots: [{ id: '000000000001', holder: 'はると', quantity: 10, cost: 100 }],
  quotes: [{ on: '2026-12-24', price: 120, checkedAt: 1 }],
  dividends: [{ id: '000000000002', amount: 1, month: 6, checkedAt: 1 }],
};
interface Detail {
  readonly version: number;
  readonly asset: { readonly type: string };
}

async function start(fields: object = OLD) {
  const made = await setUp();
  const { server, browser, account, library, agent } = made;
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const id = await addProduct(library, account, fields);
  const saved = () => openRecord(account, id);
  const update = (input: object, by = agent, version = 1) =>
    by.result('update_product', { id, version, ...input });
  return { ...made, deleter, id, saved, update };
}

describe('振り分けと、ほかの変更を一緒に渡す', () => {
  it.each([
    ['コードを空にする', { asset: { type: 'etf', code: null } }],
    ['会社のことを空にする', { asset: { type: 'etf', profile: null } }],
    ['メモを空にする', { asset: { type: 'etf' }, note: null }],
    ['持ち分を消す', { asset: { type: 'etf' }, removeLotIds: ['000000000001'] }],
    ['持ち主を空にする', { asset: { type: 'etf' }, lots: [{ id: '000000000001', holder: null }] }],
  ])('%s には「削除」の許可が要り、振り分けもされない', async (_, input) => {
    const { saved, update } = await start();
    const before = await saved();
    expect((await update(input)).isError).toBe(true);
    expect(await saved()).toEqual(before);
  });

  it('振り分けても、ほかの値は何も消えない', async () => {
    const { saved, update } = await start();
    const before = await saved();
    expect((await update({ asset: { type: 'etf' } })).isError).toBe(false);
    const after = await saved();
    expect(after.asset).toEqual({ ...before.asset, type: 'etf' });
    expect([after.lots, after.quotes, after.dividends, after.note]).toEqual([
      ...[before.lots, before.quotes, before.dividends, before.note],
    ]);
  });

  it('資産でないものに type を渡しても、書かない', async () => {
    const { saved, update } = await start({ name: '架空の加湿器' });
    const before = await saved();
    expect((await update({ asset: { type: 'etf' } })).isError).toBe(true);
    expect(await saved()).toEqual(before);
  });
});

describe('許可と版', () => {
  it('見るだけのトークンには、道具が出ず、書かない', async () => {
    const { server, browser, account, saved, update } = await start();
    const reader = new Agent(server, (await connect(browser, account, { canAdd: false })).text);
    const before = await saved();
    const response = await reader.call('update_product', {
      ...{ id: crypto.randomUUID(), version: 1, asset: { type: 'etf' } },
    });
    expect(await response.json()).toHaveProperty('error');
    await expect(update({ asset: { type: 'etf' } }, reader)).rejects.toThrow();
    expect(await saved()).toEqual(before);
  });

  it('古い版で別の種類を渡すと、書かない。同じ種類の送り直しは、版が古くても書かずに済む', async () => {
    const { saved, update } = await start();
    await update({ asset: { type: 'etf' } });
    const before = await saved();
    for (const type of ['stock-foreign', 'etf']) await update({ asset: { type } }, undefined, 1);
    expect(await saved()).toEqual(before);
    expect((await update({ asset: { type: 'etf' } })).isError).toBe(false);
    // いまの版でも、選び直しはできない
    expect((await update({ asset: { type: 'stock-foreign' } }, undefined, 2)).isError).toBe(true);
    expect(await saved()).toEqual(before);
  });

  it('同時に別の種類を渡しても、片方だけが書かれる', async () => {
    const { agent, deleter, id, saved, update } = await start();
    await Promise.all([
      update({ asset: { type: 'etf' } }),
      update({ asset: { type: 'stock-foreign' } }, deleter),
    ]);
    const { asset } = await saved();
    const { version, asset: shown } = await agent.read<Detail>('get_product', { id });
    expect(version).toBe(2);
    expect(asset?.type).toBe(shown.type);
    expect(asset?.typeChosen).toBe(asset?.type === 'stock-foreign' ? true : undefined);
  });

  it('共有の保管庫は、編集できる人のエージェントだけが振り分けられる', async () => {
    const { owner, guest, vault, agent } = await setUpShared({ role: 'edit' });
    const id = await addShared(guest, OLD);
    await owner.setRole(guest, 'view');
    const refused = await agent.result('update_product', {
      ...{ vault, id, version: 1, asset: { type: 'etf' } },
    });
    expect(refused.isError).toBe(true);
    expect(await openShared(owner, id)).toMatchObject({ asset: OLD.asset });
    await owner.setRole(guest, 'edit');
    const again = await agent.result('update_product', {
      ...{ vault, id, version: 1, asset: { type: 'etf' } },
    });
    expect(again).toEqual({ isError: false, text: expect.any(String) as string });
    expect(await openShared(owner, id)).toMatchObject({ asset: { ...OLD.asset, type: 'etf' } });
  });
});

describe('新しい版が書いた、この版の知らない通貨の資産', () => {
  const NEWER = { ...OLD, format: 2, asset: { ...OLD.asset, currency: 'eur' } };

  it.each([
    ['振り分け', 'update_product', { version: 1, asset: { type: 'etf' } }],
    ['名前を直す', 'update_product', { version: 1, name: '別の名前' }],
    ['手放す', 'update_product', { version: 1, disposedOn: '2026-12-01' }],
    ['消す', 'delete_product', { version: 1, name: OLD.name }],
    ['売買を足す', 'record_trade', { lotId: '000000000001', kind: 'buy', quantity: 1, price: 1 }],
  ])('%s は断り、何も書かない。額も返さない', async (_, tool, input) => {
    const { deleter, id } = await start(NEWER);
    const row = () =>
      env.DB.prepare('SELECT version, record, deleted_at FROM products WHERE id = ?')
        .bind(id)
        .first();
    const before = await row();
    const response = await deleter.call(tool, { id, ...input });
    const text = await response.text();
    expect(text).not.toContain('"price":120');
    expect(await row()).toEqual(before);
  });

  it('読む道具のどれにも、名前も額も出ない', async () => {
    const { agent } = await start(NEWER);
    const listed = await (
      await agent.send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    ).json<{
      result?: { tools: { name: string; inputSchema: { required?: string[] } }[] };
    }>();
    const names = (listed.result?.tools ?? [])
      .filter(({ name, inputSchema }) => /^(find|list|get)_/.test(name) && !inputSchema.required)
      .map(({ name }) => name);
    for (const name of names) {
      const text = await (await agent.call(name, {})).text();
      expect([name, text.includes(OLD.name)]).toEqual([name, false]);
    }
  });
});
