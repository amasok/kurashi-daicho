// エージェントが、保証に名前を付け、書類を結び付ける。機材・メーカー・型番は架空のもの
import type { Product } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Agent,
  connect,
  newProduct,
  openRecord,
  sealProduct,
  setUp as setUpAdder,
} from './support/mcp.ts';
import { PDF_URL, pdfOf, serve, serveSites } from './support/site.ts';

interface Item {
  readonly id: string;
  readonly name?: string;
  readonly warrantyId?: string;
}
interface Result {
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly product?: {
    readonly id: string;
    readonly version: number;
    readonly warranties: readonly Item[];
    readonly links: readonly Item[];
    readonly documents: readonly Item[];
  };
}

beforeEach(() => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
});

const W1 = '00000000-0000-4000-8000-0000000000a1';
const W2 = '00000000-0000-4000-8000-0000000000a2';
const L1 = '00000000-0000-4000-8000-0000000000b1';
const L2 = '00000000-0000-4000-8000-0000000000b2';
/** 名前のない保証が 2 つと、どの保証のものか決めていないリンクが 2 つある */
const SOLAR = {
  name: '架空の太陽光発電',
  warranties: [
    { id: W1, type: 'maker', startsOn: '2026-04-01', months: 180, notice: [7] },
    { id: W2, type: 'maker', endsOn: '2036-03-31', later: 1 },
  ],
  links: [
    { id: L1, type: 'warranty', name: '保証書', url: 'https://example.com/1', later: 1 },
    { id: L2, type: 'warranty', name: '保証書', url: 'https://example.com/2' },
  ],
};

async function setUp() {
  const made = await setUpAdder();
  const { server, browser, account, library } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const register = async (fields: object = SOLAR) => {
    const id = crypto.randomUUID();
    const record = await sealProduct(account, id, newProduct(fields));
    await library.write(id, 0, { record, fileIds: [] });
    return id;
  };
  return { ...made, editor: made.agent, remover, register };
}
const update = (agent: Agent, input: object) => agent.read<Result>('update_product', input);
const add = (agent: Agent, input: object) => agent.read<Result>('add_product', input);
/** 断られた理由 */
const refused = async (agent: Agent, tool: string, input: object): Promise<string> => {
  const { text, isError } = await agent.result(tool, input);
  expect(isError).toBe(true);
  return text;
};
const linksOf = (record: Product) => record.links?.map(({ warrantyId }) => warrantyId);

describe('足す', () => {
  it('保証に名前を付け、同じ呼び出しのリンクを、名前で結び付ける', async () => {
    const { account, agent } = await setUp();
    const devices = ['パネル', 'パワーコンディショナー', '蓄電池', '架台'];
    const { added, product } = await add(agent, {
      name: '架空の太陽光発電',
      warranties: devices.map((name) => ({
        type: 'maker',
        name,
        maker: '架空ソーラー',
        months: 12,
      })),
      links: devices.map((name, index) => ({
        ...{ type: 'warranty', name: '保証書', warranty: name },
        url: `https://example.com/${String(index)}`,
      })),
    });
    expect(added).toBe(true);
    expect(product?.warranties).toMatchObject(
      devices.map((name) => ({ name, maker: '架空ソーラー' })),
    );
    const ids = product?.warranties.map(({ id }) => id);
    expect(new Set(ids).size).toBe(4);
    expect(product?.links.map(({ warrantyId }) => warrantyId)).toEqual(ids);
    expect(linksOf(await openRecord(account, product?.id ?? ''))).toEqual(ids);
  });

  it.each([
    ['ない名前', [{ type: 'maker', name: 'パネル', months: 12 }]],
    ['同じ名前が 2 つ', Array(2).fill({ type: 'maker', name: '蓄電池', months: 12 })],
  ])('1 つに決まらなければ、足さない: %s', async (_name, warranties) => {
    const { agent } = await setUp();
    const message = await refused(agent, 'add_product', {
      ...{ name: '架空の太陽光発電', warranties },
      links: [
        { type: 'warranty', name: '保証書', url: 'https://example.com/', warranty: '蓄電池' },
      ],
    });
    expect(message).toContain('warranty');
    expect(message).not.toContain('蓄電池');
  });

  it('説明書の PDF も結び付け、同じ URL のまま、結び付ける保証を変えられる', async () => {
    const { account, agent } = await setUp();
    serveSites({ [PDF_URL]: serve(pdfOf(2000)) });
    const { product } = await add(agent, {
      name: '架空の太陽光発電',
      warranties: [
        { type: 'maker', name: 'パネル', months: 12 },
        { type: 'maker', name: '蓄電池', months: 12 },
      ],
      ...{ manualUrl: PDF_URL, manualWarranty: 'パネル' },
    });
    const id = product?.id ?? '';
    const [panel, battery] = product?.warranties ?? [];
    expect((await openRecord(account, id)).manual).toMatchObject({ warrantyId: panel?.id });
    const changed = await update(agent, {
      ...{ id, version: 1, manualUrl: PDF_URL, manualWarranty: battery?.id },
    });
    expect(changed.updated).toBe(true);
    expect((await openRecord(account, id)).manual).toMatchObject({ warrantyId: battery?.id });
  });

  it('manualUrl のない manualWarranty は、黙って捨てずに断る', async () => {
    const { agent } = await setUp();
    const input = {
      ...{ name: '架空の太陽光発電', manualWarranty: 'パネル' },
      warranties: [{ type: 'maker', name: 'パネル', months: 12 }],
    };
    expect(await refused(agent, 'add_product', input)).toContain('manualUrl と一緒に');
  });
});

describe('直す', () => {
  it.each(['found', 'failed'])(
    '待っている説明書の URL だけを渡しても、結び付きは外れない: %s',
    async (status) => {
      const { account, editor, register } = await setUp();
      const id = await register({
        ...SOLAR,
        links: [],
        manual: {
          ...{ status, url: 'https://manuals.example.com/old.pdf', documentId: L1 },
          ...{ warrantyId: W1, ...(status === 'failed' && { reason: 'broken' }) },
        },
      });
      serveSites({ [PDF_URL]: serve(pdfOf(2000)) });
      expect((await update(editor, { id, version: 1, manualUrl: PDF_URL })).updated).toBe(true);
      expect((await openRecord(account, id)).manual).toMatchObject({
        ...{ status: 'found', url: PDF_URL, warrantyId: W1 },
      });
    },
  );

  it('いまある保証の id に name だけを渡し、いまあるリンクの id に保証だけを渡して、結び付ける', async () => {
    const { account, editor, register } = await setUp();
    const id = await register();
    const { updated, product } = await update(editor, {
      ...{ id, version: 1 },
      warranties: [
        { id: W1, name: 'パネル' },
        { id: W2, name: '蓄電池', model: 'BT-1' },
      ],
      links: [
        { id: L1, warranty: 'パネル' },
        { id: L2, warranty: W2 },
        { type: 'receipt', name: '控え', url: 'https://example.com/3', warranty: '蓄電池' },
      ],
    });
    expect(updated).toBe(true);
    const record = await openRecord(account, id);
    // 期限・知らせる日・知らない項目は、そのまま
    expect(record.warranties).toEqual([
      { ...SOLAR.warranties[0], name: 'パネル' },
      { ...SOLAR.warranties[1], name: '蓄電池', model: 'BT-1' },
    ]);
    expect(record.links?.slice(0, 2)).toEqual([
      { ...SOLAR.links[0], warrantyId: W1 },
      { ...SOLAR.links[1], warrantyId: W2 },
    ]);
    expect(linksOf(record)).toEqual([W1, W2, W2]);
    expect(product?.links.map(({ warrantyId }) => warrantyId)).toEqual([W1, W2, W2]);
    expect(await editor.read('get_product', { id })).toEqual({
      ...product,
      ...{ relatedContracts: [], relatedSupplies: [], relatedComplete: true },
    });
  });

  it('結び付きと名前を消すには、「削除」の許可が要る', async () => {
    const { account, editor, remover, register } = await setUp();
    const id = await register({
      ...SOLAR,
      warranties: [{ ...SOLAR.warranties[0], name: 'パネル' }],
      links: [{ ...SOLAR.links[0], warrantyId: W1 }],
    });
    const before = await openRecord(account, id);
    for (const part of [
      { links: [{ id: L1, warranty: null }] },
      { warranties: [{ id: W1, name: null }] },
    ]) {
      expect(await refused(editor, 'update_product', { id, version: 1, ...part })).toContain(
        '「削除」の許可',
      );
    }
    expect(await openRecord(account, id)).toEqual(before);
    const both = { links: [{ id: L1, warranty: null }], warranties: [{ id: W1, name: null }] };
    expect((await update(remover, { id, version: 1, ...both })).updated).toBe(true);
    const record = await openRecord(account, id);
    expect(record.warranties).toEqual([SOLAR.warranties[0]]);
    expect(record.links).toEqual([SOLAR.links[0]]);
  });

  it('消えた保証への結び付きは返さない。ない保証には結び付けず、書かない', async () => {
    const { account, editor, register } = await setUp();
    const id = await register({ ...SOLAR, links: [{ ...SOLAR.links[0], warrantyId: L2 }] });
    const read = await editor.read<Result['product'] & object>('get_product', { id });
    expect(read.links[0]).not.toHaveProperty('warrantyId');
    const before = await openRecord(account, id);
    await refused(editor, 'update_product', {
      ...{ id, version: 1, name: '変えない' },
      links: [{ id: L1, warranty: L2 }],
    });
    expect(await openRecord(account, id)).toEqual(before);
  });

  it('20 個を超えては足さない', async () => {
    const { editor, register } = await setUp();
    const id = await register();
    const ten = (months: number) => ({ warranties: Array(10).fill({ type: 'maker', months }) });
    expect((await update(editor, { id, version: 1, ...ten(1) })).updated).toBe(true);
    const over = await refused(editor, 'update_product', { id, version: 2, ...ten(2) });
    expect(over).toContain('20 個');
  });
});
