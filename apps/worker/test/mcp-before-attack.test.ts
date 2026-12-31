// 前の内容 (docs/assets.md) のせいで、上限ぎりぎりの記録の書き込みが断られたり、余計にまとまったりしないこと。中身は架空のもの
import { MAX_LIVE_RECORD_BYTES, type Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, newProduct, openRecord, setUp } from './support/mcp.ts';
import { ON } from './support/signals.ts';

const OLD = Date.UTC(2026, 10, 1);
const LOT = '000000000001';
const PAST = 'まえのひみつ'.repeat(120);
/** 暗号にした後の大きさ (`record-input.ts` と同じ) */
const sealedBytes = (record: object) =>
  29 + new TextEncoder().encode(JSON.stringify(record)).length;
const short = (index: number) => String(index).padStart(12, '0');
const day = (index: number) => `2025-${String((index % 12) + 1).padStart(2, '0')}-10`;
const mark = (withPast: boolean) => ({
  ...{ name: '架空の前の係', at: OLD, action: 'edited', unchecked: ['note'] },
  ...(withPast && { before: { at: OLD, items: [{ key: 'note', value: PAST }] } }),
});
const STOCK = {
  ...{ kind: 'asset', name: 'ほしぞら自動車', note: 'いま' },
  asset: { type: 'stock-jp', code: '0000' },
  lots: [{ id: LOT, holder: 'はると', quantity: 10_000, cost: 2000 }],
  trades: Array.from({ length: 30 }, (_, index) => ({
    ...{ id: short(100 + index), lotId: LOT, kind: 'buy', on: day(index) },
    ...{ quantity: 1, price: 2000 },
  })),
};
const CAR = {
  ...{ kind: 'car', name: 'ほしぞら号', note: 'いま' },
  fuel: Array.from({ length: 30 }, (_, index) => ({
    ...{ id: short(200 + index), on: day(index), price: 5000, quantity: 30 },
  })),
};

type Room = Awaited<ReturnType<typeof ready>>;
async function ready() {
  const { server, browser, account, library } = await setUp(ON);
  const { text } = await connect(browser, account, { canDelete: true, assetScope: 'all' });
  return { agent: new Agent(server, text), account, library };
}

/** 前の内容がない記録が `target` バイトになる詰め物をして、書いた後を、ある場合とない場合で返す */
async function run(
  { agent, account, library }: Room,
  fields: object,
  tool: string,
  input: (id: string) => object,
  target: number,
) {
  const bare = newProduct({ ...fields, agent: mark(false), later: '' });
  const later = 'z'.repeat(target - sealedBytes(bare));
  const outcomes = [];
  for (const withPast of [false, true]) {
    const id = await addProduct(library, account, { ...fields, agent: mark(withPast), later });
    const { text } = await agent.result(tool, input(id));
    expect(text).not.toContain('引数が違います');
    expect(text).not.toContain('まえのひみつ');
    const record: Product = await openRecord(account, id);
    outcomes.push({ text, record });
  }
  return outcomes;
}

const WRITES: readonly (readonly [string, object, string, (id: string) => object])[] = [
  ['製品を直す', STOCK, 'update_product', (id) => ({ id, version: 1, name: '別の名前' })],
  [
    '資産の更新',
    STOCK,
    'update_assets',
    (id) => ({ updates: [{ id, price: 2100, priceOn: '2026-12-25' }] }),
  ],
  ['売買', STOCK, 'record_trade', (id) => ({ id, kind: 'buy', quantity: 1, price: 2100 })],
  ['消す', STOCK, 'delete_product', (id) => ({ id, version: 1, name: STOCK.name })],
  ['給油', CAR, 'record_fuel', (id) => ({ id, price: 5000, quantity: 30 })],
];

/** ID と時刻は、走らせるたびに違う */
const shape = ({ trades, fuel, note, name, deletedAt }: Product) => ({
  ...{ trades: trades?.length, fuel: fuel?.length, note, name },
  isDeleted: deletedAt !== undefined,
});

describe('上限ぎりぎりの記録', () => {
  /** 前の内容の分の大きさ */
  const EXTRA =
    sealedBytes(newProduct({ agent: mark(true) })) -
    sealedBytes(newProduct({ agent: mark(false) }));

  it.each(WRITES)(
    '%s: 前の内容があっても、ないときと同じに書ける',
    async (_label, fields, tool, input) => {
      const room = await ready();
      // 前の内容がある記録が、上限の少し下になる所
      for (const under of [0, 40, 200, 700, 1500]) {
        const target = MAX_LIVE_RECORD_BYTES - under - EXTRA;
        const [bare, past] = await run(room, fields, tool, input, target);
        if (!bare || !past) throw new Error('走っていない');
        expect(past.record.editedAt + (past.record.deletedAt ?? 0)).toBeGreaterThan(0);
        expect([under, shape(past.record)]).toEqual([under, shape(bare.record)]);
      }
    },
    60_000,
  );

  it('前の内容を足すと超える書き換えは、前の内容を捨てて書く', async () => {
    const { agent, account, library } = await ready();
    for (const under of [5, 60, 150]) {
      const fields = { ...STOCK, note: 'め'.repeat(400) };
      const bare = newProduct({ ...fields, later: '' });
      const later = 'z'.repeat(MAX_LIVE_RECORD_BYTES - under - sealedBytes(bare));
      const id = await addProduct(library, account, { ...fields, later });
      const { text } = await agent.result('update_product', { id, version: 1, note: '短い' });
      expect(text).not.toContain('めめめ');
      const record = await openRecord(account, id);
      expect([under, record.note, record.trades?.length]).toEqual([under, '短い', 30]);
      expect(sealedBytes(record)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    }
  });

  it('大きすぎて断る返事にも、前の内容は出ない', async () => {
    const { agent, account, library } = await ready();
    const fields = { ...STOCK, agent: mark(true) };
    const size = sealedBytes(newProduct({ ...fields, later: '' }));
    const later = 'z'.repeat(MAX_LIVE_RECORD_BYTES - size);
    const id = await addProduct(library, account, { ...fields, later });
    const note = 'う'.repeat(1900);
    const { text } = await agent.result('update_product', { id, version: 1, note });
    expect(text).toContain('内容が多すぎます');
    expect(text).not.toContain('まえのひみつ');
    // 断ったら、記録は変わらない
    expect((await openRecord(account, id)).agent).toEqual(mark(true));
    const stale = await agent.result('update_product', { id, version: 9, name: '別' });
    expect(stale.text).not.toContain('まえのひみつ');
  });
});
