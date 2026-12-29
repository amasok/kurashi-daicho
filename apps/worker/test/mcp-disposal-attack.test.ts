// エージェントの「手放した」「解約した」を、壊しにいく側のテスト (docs/stage-4.md の「引数」)。
// 名前は架空のもの。テストの今日は 2026-12-26
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp as setUpAgent } from './support/mcp.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const TODAY = '2026-12-26';
const CONTRACT = { kind: 'contract', name: '架空の回線' };
const ENDED = { ...CONTRACT, disposedOn: '2026-12-01', disposal: { note: '前のメモ', x: 1 } };

interface Written {
  readonly updated?: boolean;
  readonly product: { readonly version: number; readonly [key: string]: unknown };
}

/** `editor` は「追加」だけ、`remover` は「追加」と「削除」 */
async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account, library } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  return {
    ...made,
    ...{ editor: made.agent, remover },
    register: (fields: object) => addProduct(library, account, fields),
    record: (id: string) => openRecord(account, id),
    update: (agent: Agent, id: string, version: number, input: object) =>
      agent.result('update_product', { id, version, ...input }),
    change: (agent: Agent, id: string, version: number, input: object) =>
      agent.read<Written>('update_product', { id, version, ...input }),
  };
}
const stored = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);

describe('許可の抜け道', () => {
  it('「追加」だけでは、ほかの項目に混ぜても、版が古くても、日と記録を消せない', async () => {
    const { editor, register, update } = await setUp();
    const id = await register(ENDED);
    const before = await stored();
    for (const [version, more] of [
      [1, {}],
      [1, { name: '別の名前' }],
      [1, { disposedOn: null, note: 'a' }],
      [99, {}],
    ] as const) {
      const refused = await update(editor, id, version, { disposedOn: null, ...more });
      expect(refused.isError).toBe(true);
    }
    expect(await stored()).toBe(before);
  });

  it('日付を直しても、空や見えない字のメモを渡しても、前のメモは消えない', async () => {
    const { editor, register, record, update, change } = await setUp();
    const id = await register(ENDED);
    const before = await stored();
    for (const disposalNote of ['', ' \u3000', '\u200b\u2060', '\n\t', '\u202e', null]) {
      const refused = await update(editor, id, 1, { disposedOn: TODAY, disposalNote });
      expect([disposalNote, refused.isError]).toEqual([disposalNote, true]);
    }
    expect(await stored()).toBe(before);
    expect((await change(editor, id, 1, { disposedOn: TODAY })).updated).toBe(true);
    expect(await record(id)).toMatchObject({ disposedOn: TODAY, disposal: ENDED.disposal });
  });

  it('戻した後に、前の版で送り直しても、解約し直さない', async () => {
    const { editor, remover, register, record, change } = await setUp();
    const id = await register(CONTRACT);
    const input = { disposedOn: TODAY, disposalNote: 'メモ' };
    await change(editor, id, 1, input);
    await change(remover, id, 2, { disposedOn: null });
    expect((await change(editor, id, 1, input)).updated).toBe(false);
    expect(await record(id)).not.toHaveProperty('disposedOn');
  });
});

describe('種類と値', () => {
  it.each(['product', 'car', 'home', 'contract', 'supply'])(
    '%s は日付を付けられ、メモは契約だけ',
    async (kind) => {
      const { editor, register, record, update } = await setUp();
      const id = await register({ kind, name: '架空のもの' });
      const noted = await update(editor, id, 1, { disposedOn: TODAY, disposalNote: 'a' });
      expect(noted.isError).toBe(kind !== 'contract');
      if (kind !== 'contract') await update(editor, id, 1, { disposedOn: TODAY });
      expect(await record(id)).toMatchObject({ disposedOn: TODAY });
    },
  );

  it.each(['person', 'todo'])('%s には、日付もメモも付けられず、消せもしない', async (kind) => {
    const { remover, register, update } = await setUp();
    const id = await register({ kind, name: '架空の名前' });
    const before = await stored();
    for (const input of [
      { disposedOn: TODAY },
      { disposedOn: TODAY, disposalNote: 'a' },
      { disposedOn: null },
    ]) {
      const result = await update(remover, id, 1, input);
      expect(result.text).not.toContain('"updated":true');
    }
    expect(await stored()).toBe(before);
  });

  it('メモは 200 文字まで。改行・制御文字・向きを変える字は、空白になる', async () => {
    const { editor, register, record, update, change } = await setUp();
    const id = await register(CONTRACT);
    const over = await update(editor, id, 1, {
      ...{ disposedOn: TODAY },
      disposalNote: 'あ'.repeat(201),
    });
    expect(over.isError).toBe(true);
    await change(editor, id, 1, { disposedOn: TODAY, disposalNote: 'あ'.repeat(200) });
    expect((await record(id)).disposal?.note).toHaveLength(200);
    await change(editor, id, 2, {
      ...{ disposedOn: TODAY },
      disposalNote: ' 一\r\n二\u0007三\u202e四\u200b ',
    });
    const note = (await record(id)).disposal?.note ?? '';
    expect(note).not.toMatch(/[\p{Cc}\p{Bidi_Control}\u200b]/u);
    expect(note.replaceAll(' ', '')).toBe('一二三四');
  });

  it('暦にない日や形の違う日は断る。先の日付の境目は、日本の日付', async () => {
    const { server, editor, register, record, update, change } = await setUp();
    const id = await register(CONTRACT);
    const before = await stored();
    for (const disposedOn of ['2026-02-29', '2026-12-26T00:00:00Z', '', 20261226, '2026-12-27']) {
      const refused = await update(editor, id, 1, { disposedOn });
      expect([disposedOn, refused.isError]).toEqual([disposedOn, true]);
    }
    // 日本の 12 月 26 日の終わり
    server.time = Date.UTC(2026, 11, 26, 14, 59, 59);
    expect((await update(editor, id, 1, { disposedOn: '2026-12-27' })).isError).toBe(true);
    expect(await stored()).toBe(before);
    server.time = Date.UTC(2026, 11, 26, 15);
    expect((await change(editor, id, 1, { disposedOn: '2026-12-27' })).updated).toBe(true);
    expect(await record(id)).toMatchObject({ disposedOn: '2026-12-27' });
  });
});
