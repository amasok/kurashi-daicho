// 株主優待を足す・直す・見る (docs/assets.md の「株主優待」)。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addShared, setUpShared } from './support/agent-shared.ts';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

interface Detail {
  readonly version: number;
  readonly benefits?: { readonly id: string; readonly [key: string]: unknown }[];
  readonly [key: string]: unknown;
}

/** 渡すときの形。ID は付けない */
const NEW = {
  ...{ name: '買い物券', kind: 'amount', months: [3, 9], note: '店で使う' },
  steps: [
    { quantity: 100, value: 1000 },
    { quantity: 500, value: 3000 },
  ],
};
const VOUCHER = { id: '000000000071', ...NEW };
const DISCOUNT = {
  ...{ id: '000000000072', name: '割引券', kind: 'percent', months: [3], spend: 50_000 },
  ...{ steps: [{ quantity: 100, value: 10 }], cap: 3000 },
};
const STOCK = {
  kind: 'asset',
  name: 'ほしぞら食品',
  asset: { type: 'stock-jp', code: '0000' },
  lots: [
    { id: '000000000001', holder: 'はると', quantity: 100, cost: 1000 },
    { id: '000000000002', holder: 'みお', quantity: 100 },
  ],
  quotes: [{ on: '2026-12-24', price: 2000, checkedAt: 1 }],
  dividends: [{ id: '000000000003', amount: 30, month: 6, checkedAt: 1 }],
  benefits: [VOUCHER, DISCOUNT],
};

async function start(fields: object = STOCK, overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { server, browser, account, library, agent } = made;
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const id = await addProduct(library, account, fields);
  const detail = () => agent.read<Detail>('get_product', { id });
  const edit = async (input: object, by = deleter) =>
    (await by.result('update_product', { id, version: (await detail()).version, ...input })).text;
  return { ...made, deleter, id, detail, edit, saved: () => openRecord(account, id) };
}
const DONE = '"updated":true';

describe('見る', () => {
  it('1 年分の目安と、配当と合わせた利回りを、配当だけの合計と分けて返す', async () => {
    const { detail } = await start();
    expect(await detail()).toMatchObject({
      benefits: [
        { ...VOUCHER, state: 'counted', yearly: 4000 },
        { ...DISCOUNT, state: 'counted', yearly: 3000 },
      ],
      // 買値のないみおの分は、配当も優待も外す。(3,000 + 2,000 + 1,500) ÷ 100,000
      benefitTotal: {
        ...{ yearly: 7000, unpriced: 0 },
        ...{ percentOnCostWithDividends: 6.5, percentOnValueWithDividends: 3.25 },
      },
      dividendTotal: { gross: 6000, percentOnCost: 3 },
    });
  });

  it('額のない優待は 0 円とせず、数を返す', async () => {
    const vague = { ...VOUCHER, steps: [{ quantity: 100 }] };
    const { detail } = await start({ ...STOCK, benefits: [vague] });
    const { benefits, benefitTotal } = await detail();
    expect(benefits).toEqual([{ ...vague, state: 'unpriced' }]);
    expect(benefitTotal).toMatchObject({ yearly: 0, unpriced: 1 });
  });

  it('優待のない銘柄には、何も足さない', async () => {
    const { detail } = await start({ ...STOCK, benefits: undefined });
    expect(Object.keys(await detail()).filter((name) => name.startsWith('benefit'))).toEqual([]);
  });

  it('上限を超えた記録でも、返す数を限り、計算しない', async () => {
    const benefits = Array.from({ length: 60 }, (_, index) => ({
      ...VOUCHER,
      id: String(index + 100).padStart(12, '0'),
      steps: Array.from({ length: 3 }, (_step, at) => ({ quantity: at + 1, value: 1 })),
      note: undefined,
    }));
    const { detail } = await start({ ...STOCK, benefits });
    const found = await detail();
    expect(found.benefits).toHaveLength(12);
    expect(found).toMatchObject({ benefitsOmitted: 48 });
    expect(found.benefitTotal).toBeUndefined();
  });
});

describe('足す', () => {
  const add = (more: object = {}) => ({
    ...{ kind: 'asset', name: 'みどり雑貨', asset: { type: 'stock-jp' } },
    ...{ benefits: [NEW] },
    ...more,
  });

  it('銘柄と一緒に足せて、「確かめていない」印が付く', async () => {
    const { agent, account } = await setUp();
    const { product } = await agent.read<{ product: { id: string } }>('add_product', add());
    const saved = await openRecord(account, product.id);
    expect(saved.benefits).toEqual([{ ...NEW, id: expect.any(String) as string }]);
    const [{ id: added } = { id: '' }] = saved.benefits ?? [];
    expect(saved.agent?.unchecked).toContain(`benefit:${added}`);
  });

  it('株でないもの、合わない値、番号に見えるものは断り、渡された値を返さない', async () => {
    const { agent } = await setUp();
    const refused: [object, string][] = [
      [{ asset: { type: 'fund' } }, '株 (stock-jp・stock-foreign) だけ'],
      [{ kind: 'product', asset: undefined }, 'benefits は asset'],
      [{ benefits: [{ ...NEW, spend: 100 }] }, 'spend は'],
      [{ benefits: [{ ...NEW, kind: 'percent' }] }, '100 までの %'],
      [{ benefits: [{ ...NEW, name: '会員 1234-5678' }] }, '口座番号や会員番号'],
      [{ benefits: [{ ...NEW, note: '番号は 9876543' }] }, '口座番号や会員番号'],
      [{ benefits: [{ ...NEW, steps: [] }] }, 'steps は'],
      [{ benefits: [{ ...NEW, steps: [{ quantity: 100, value: 0 }] }] }, 'value は'],
      [{ benefits: [{ ...NEW, months: [13] }] }, 'months は'],
      [{ benefits: Array.from({ length: 9 }, () => NEW) }, '8 個まで'],
    ];
    for (const [more, message] of refused) {
      const { text } = await agent.result('add_product', add(more));
      expect([more, text]).toEqual([more, expect.stringContaining(message)]);
      expect(text).not.toMatch(/1234-5678|9876543/);
    }
  });

  it('同じものを送り直しても増えない。同じ名前の別のものは、確かめたときだけ足す', async () => {
    const { agent, edit, saved, detail } = await start();
    expect(await edit({ benefits: [NEW] }, agent)).toContain('"updated":false');
    const other = { ...NEW, months: [12] };
    expect(await edit({ benefits: [other] }, agent)).toContain('同じ名前の株主優待');
    const change = { benefits: [other], notDuplicateOf: [VOUCHER.id] };
    expect(await edit(change, agent)).toContain(DONE);
    expect((await saved()).benefits).toHaveLength(3);
    expect((await detail()).benefits).toHaveLength(3);
  });
});

describe('直す・消す', () => {
  it('渡した項目だけが変わり、印が付く', async () => {
    const { agent, edit, saved } = await start();
    expect(await edit({ benefits: [{ id: DISCOUNT.id, spend: 80_000 }] }, agent)).toContain(DONE);
    const after = await saved();
    expect(after.benefits).toEqual([VOUCHER, { ...DISCOUNT, spend: 80_000 }]);
    expect(after.agent?.unchecked).toEqual([`benefit:${DISCOUNT.id}`]);
    expect(await edit({ benefits: [{ id: '000000000999', unused: true }] }, agent)).toContain(
      'この製品にない id',
    );
  });

  it('消す・空にする・減らすことには「削除」が要る', async () => {
    const { agent, edit, saved } = await start();
    const only = (part: object, id = VOUCHER.id) => ({ benefits: [{ id, ...part }] });
    const changes = [
      only({ note: null }),
      only({ steps: [{ quantity: 100, value: 1000 }] }),
      only({ steps: [{ quantity: 100 }] }),
      only({ steps: [{ quantity: 100 }, { quantity: 500, value: 3000 }] }),
      only({ months: [3] }),
      only({ months: [] }),
      only({ cap: null }, DISCOUNT.id),
      only({ kind: 'yearly', steps: [{ quantity: 100, value: 3000 }] }, DISCOUNT.id),
      { removeBenefitIds: [VOUCHER.id] },
    ];
    for (const change of changes) {
      expect([change, await edit(change, agent)]).toEqual([
        change,
        expect.stringContaining('「削除」'),
      ]);
    }
    expect((await saved()).benefits).toEqual(STOCK.benefits);
    for (const change of changes.filter((change) => !JSON.stringify(change).includes('yearly'))) {
      expect([change, await edit(change)]).toEqual([change, expect.stringContaining(DONE)]);
    }
    const { cap, ...left } = DISCOUNT;
    expect(cap).toBe(3000);
    expect((await saved()).benefits).toEqual([left]);
    // もうないものは、送り直しなので断らない
    expect(await edit({ removeBenefitIds: [VOUCHER.id] })).toContain('"updated":false');
  });

  it('数の減らない入れ替えは、直すこととして「削除」なしでできる', async () => {
    const { agent, edit, saved } = await start();
    const steps = [NEW.steps[0], { quantity: 600, value: 3000 }];
    const change = { benefits: [{ id: VOUCHER.id, months: [3, 10], steps }] };
    expect(await edit(change, agent)).toContain(DONE);
    expect((await saved()).benefits?.[0]).toMatchObject({ months: [3, 10], steps });
  });

  it('種類だけを替えると、値の意味が変わるので断る', async () => {
    const { edit } = await start();
    const change = { benefits: [{ id: VOUCHER.id, kind: 'yearly' }] };
    expect(await edit(change)).toContain('kind を替えるなら steps も');
  });

  it('売買の記録と一緒には、書かない', async () => {
    const { edit } = await start();
    const both = { benefits: [NEW], removeTradeIds: ['000000000001'] };
    expect(await edit(both)).toContain('分けて呼んでください');
  });
});

describe('費用と、共有の保管庫', () => {
  it('1 件を直すのに書く行は、配当を直すときと同じ', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { edit } = await start(STOCK, { DB });
    const measure = async (change: object) => {
      const before = written();
      expect(await edit(change)).toContain(DONE);
      return written() - before;
    };
    // はじめの 1 回で、日ごとの行を作っておく
    await measure({ nickname: 'ほし' });
    const paid = await measure({ dividends: [{ amount: 31, month: 6 }] });
    expect(await measure({ benefits: [{ id: VOUCHER.id, unused: true }] })).toBe(paid);
  });

  it('共有の相手の優待も、同じに読める', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, STOCK);
    expect(await agent.read<Detail>('get_product', { vault, id })).toMatchObject({
      benefitTotal: { yearly: 7000 },
    });
  });
});
