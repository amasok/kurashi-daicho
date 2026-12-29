// エージェントからの株主優待を壊しにいく (docs/assets.md の「株主優待」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp } from './support/mcp.ts';

interface Detail {
  readonly version: number;
  readonly [key: string]: unknown;
}

const NEW = {
  ...{ name: '買い物券', kind: 'amount', months: [3, 9] },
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
  asset: { type: 'stock-jp' },
  lots: [{ id: '000000000001', quantity: 100, cost: 1000 }],
  benefits: [VOUCHER, DISCOUNT],
};
const DONE = '"updated":true';

async function start(fields: object = STOCK) {
  const { server, browser, account, library, agent } = await setUp();
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const id = await addProduct(library, account, fields);
  const detail = () => agent.read<Detail>('get_product', { id });
  const edit = async (input: object, by = agent) =>
    (await by.result('update_product', { id, version: (await detail()).version, ...input })).text;
  return { agent, deleter, detail, edit, saved: () => openRecord(account, id) };
}

describe('「削除」の許可がないトークン', () => {
  it('段階の値を外す、kind を替えて前提を捨てる、同じ id を 2 回、は書けない', async () => {
    const { edit, saved } = await start();
    const changes = [
      {
        benefits: [{ id: VOUCHER.id, steps: [{ quantity: 100, value: 1000 }, { quantity: 500 }] }],
      },
      { benefits: [{ id: DISCOUNT.id, kind: 'amount', steps: [{ quantity: 100, value: 1 }] }] },
      {
        benefits: [
          { id: VOUCHER.id, unused: true },
          { id: VOUCHER.id, steps: [{ quantity: 100 }] },
        ],
      },
      { benefits: [{ id: VOUCHER.id, unused: true }], removeBenefitIds: [VOUCHER.id] },
      {
        benefits: [NEW],
        removeBenefitIds: [VOUCHER.id],
        notDuplicateOf: [VOUCHER.id],
      },
      { benefits: [{ id: DISCOUNT.id, spend: null }] },
      { benefits: [{ id: VOUCHER.id, name: '' }] },
      { benefits: [{ id: DISCOUNT.id, note: '' }] },
      { benefits: null },
      { benefits: [{ id: VOUCHER.id, steps: [] }] },
    ];
    for (const change of changes) {
      expect([change, await edit(change)]).toEqual([change, expect.not.stringContaining(DONE)]);
    }
    expect((await saved()).benefits).toEqual(STOCK.benefits);
  });

  it('使う前提だけを持つ優待を、金額の種類に替えて、前提を捨てられない', async () => {
    const yearly = {
      ...{ id: '000000000073', name: '年の割引', kind: 'yearly', months: [3], spend: 9000 },
      steps: [{ quantity: 100, value: 3000 }],
    };
    const { edit, saved } = await start({ ...STOCK, benefits: [yearly] });
    const steps = [{ quantity: 100, value: 3000 }];
    expect(await edit({ benefits: [{ id: yearly.id, kind: 'amount', steps }] })).toContain(
      '「削除」',
    );
    expect((await saved()).benefits).toEqual([yearly]);
  });

  it('同じ id を直して消すのは、「削除」があっても、1 度の呼び出しでは断る', async () => {
    const { edit, deleter, saved } = await start();
    const change = {
      benefits: [{ id: VOUCHER.id, unused: true }],
      removeBenefitIds: [VOUCHER.id],
    };
    expect(await edit(change, deleter)).toContain('1 度の呼び出し');
    expect((await saved()).benefits).toEqual(STOCK.benefits);
  });

  it('株でなくなった記録に残る優待は、返さず、消すには「削除」が要る', async () => {
    const { detail, edit, deleter, saved } = await start({ ...STOCK, asset: { type: 'fund' } });
    expect(await detail()).not.toHaveProperty('benefits');
    expect(await edit({ benefits: [{ id: VOUCHER.id, unused: true }] })).not.toContain(DONE);
    expect(await edit({ removeBenefitIds: [VOUCHER.id] })).toContain('「削除」');
    expect(await edit({ removeBenefitIds: [VOUCHER.id] }, deleter)).toContain(DONE);
    expect((await saved()).benefits).toEqual([DISCOUNT]);
  });
});

describe('送り直し', () => {
  it('月と段階の並びを変えて送り直しても、増えない', async () => {
    const { edit, saved } = await start({ ...STOCK, benefits: undefined });
    expect(await edit({ benefits: [NEW] })).toContain(DONE);
    const shuffled = {
      ...NEW,
      months: [9, 3],
      steps: [...NEW.steps].reverse(),
      name: ' 買い物券 ',
    };
    expect(await edit({ benefits: [shuffled] })).toContain('"updated":false');
    expect((await saved()).benefits).toHaveLength(1);
    const [{ id } = { id: '' }] = (await saved()).benefits ?? [];
    expect(await edit({ benefits: [{ id, spend: null }] })).toContain('「削除」');
  });

  it('表記ゆれの同じ名前は、別のものと確かめるまで足さない', async () => {
    const { edit, saved } = await start({
      ...STOCK,
      benefits: [{ ...VOUCHER, name: 'ポイント' }],
    });
    const other = { ...NEW, name: 'ﾎﾟｲﾝﾄ', months: [12] };
    expect(await edit({ benefits: [other] })).toContain('同じ名前の株主優待');
    expect((await saved()).benefits).toHaveLength(1);
  });
});

describe('番号の断り', () => {
  it.each([
    '番号１２３４５６',
    '1234 5678',
    '12-34-56',
    '１２３４－５６７８',
    '123_456',
    '123（456）',
    '12ー34ー56',
  ])('名前とメモの %s は、足すときも直すときも断る', async (text) => {
    const { edit, saved, agent } = await start();
    for (const change of [
      { benefits: [{ ...NEW, name: text }] },
      { benefits: [{ id: VOUCHER.id, note: text }] },
      { benefits: [{ id: VOUCHER.id, name: text }] },
    ]) {
      expect(await edit(change)).toContain('口座番号や会員番号');
    }
    const added = await agent.result('add_product', {
      ...{ kind: 'asset', name: 'みどり雑貨', asset: { type: 'stock-jp' } },
      benefits: [{ ...NEW, note: text }],
    });
    expect(added.text).toContain('口座番号や会員番号');
    expect((await saved()).benefits).toEqual(STOCK.benefits);
  });
});

describe('詰め込んだ記録', () => {
  it('段階や月が多すぎるものは、返す数を限り、合計を出さない', async () => {
    const benefits = [
      {
        ...VOUCHER,
        months: Array.from({ length: 2000 }, () => 3),
        steps: Array.from({ length: 400 }, (_, at) => ({ quantity: at + 1, value: 1 })),
      },
    ];
    const { detail } = await start({ ...STOCK, benefits });
    const found = await detail();
    const [first] = found.benefits as { steps: unknown[]; months: unknown[] }[];
    expect([first?.steps.length, first?.months.length]).toEqual([12, 12]);
    expect(found.benefitTotal).toBeUndefined();
  });
});
