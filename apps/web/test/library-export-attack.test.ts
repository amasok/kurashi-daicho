// 書き出しを壊しにいく。分割、失敗してから続ける、悪い名前、表の式、知らない項目。記録は架空のもの
import type { Bytes } from '@torisetsu/crypto';
import { parseProduct, type Product, type ProductFile } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  type Exporting,
  exportProducts,
  type ReadFile,
  type VaultExport,
} from '../src/contexts/library/application/export.ts';
import { exportedBy, personalOnly, text } from './support/library.ts';
import { unzip } from './support/zip.ts';

const AT = Date.parse('2026-12-27T09:00:00.000Z');
const BYTES: Bytes = new Uint8Array([1, 2, 3]);
const read: ReadFile = () => Promise.resolve(BYTES);
const file = (id: string): ProductFile => ({
  ...{ id, key: `secret-key-${id}`, type: 'jpeg', size: 3, pages: 1 },
});
const record = (name: string, more: object = {}, fileId?: string): Product =>
  ({
    ...{ format: 1, name, warranties: [], editedAt: 1 },
    documents: fileId
      ? [{ id: `d-${fileId}`, type: 'receipt', name: 'レシート', files: [file(fileId)] }]
      : [],
    ...more,
  }) as unknown as Product;

async function partOf(exporting: Exporting, signal = new AbortController().signal) {
  const { blob, result } = await exporting.next(signal);
  return { files: unzip(new Uint8Array(await blob.arrayBuffer())), result };
}

describe('分けた ZIP と、2 つの保管庫', () => {
  const vaults: VaultExport[] = [
    {
      name: '自分だけ',
      kind: 'personal',
      items: [
        { id: 'a', product: record('炊飯器', {}, 'f1'), revisions: ['r-a'] },
        { id: 'b', product: record('炊飯器', {}, 'f2'), revisions: ['r-b'] },
      ],
    },
    {
      name: '山の家',
      kind: 'shared',
      // ほかの保管庫と同じ記録の ID でも、取り違えない
      items: [{ id: 'a', product: record('炊飯器', {}, 'f3'), revisions: ['r-c'] }],
    },
  ];

  it('途中で失敗して続けても、重ならず抜けず、一覧は最後に 1 つだけ', async () => {
    let failing = true;
    const exporting = exportProducts(
      vaults,
      AT,
      (_, { id }) => {
        if (id === 'f2' && failing) throw new Error('読めなかった');
        return Promise.resolve(id === 'f1' ? null : BYTES);
      },
      3,
    );
    const signal = new AbortController().signal;
    // f1 は入らず、f2 で失敗する
    await expect(exporting.next(signal)).rejects.toThrow('読めなかった');
    failing = false;
    const parts = [await partOf(exporting)];
    while (!parts.at(-1)?.result) parts.push(await partOf(exporting));
    const paths = parts.flatMap(({ files }) => [...files.keys()]);
    expect(paths).toHaveLength(new Set(paths).size);
    expect([...paths].sort()).toEqual(
      [
        'export.json',
        '自分だけ/products.json',
        '自分だけ/products.csv',
        '山の家/products.json',
        '山の家/products.csv',
        '自分だけ/炊飯器 (2)/レシート.jpg',
        '山の家/炊飯器/レシート.jpg',
        '入らなかったもの.txt',
      ].sort(),
    );
    const result = parts.at(-1)?.result;
    expect(result).toMatchObject({ count: 3, lost: 1, limited: false });
    expect(result?.lostPaths).toEqual(['自分だけ/炊飯器/レシート.jpg']);
    // 同じ ID の、ほかの保管庫の分は、消してよいまま
    expect(result?.revisions).toEqual(['r-b', 'r-c']);
  });

  it('途中でやめたら、何も返さない', async () => {
    const stop = new AbortController();
    const exporting = exportProducts(vaults, AT, () => {
      stop.abort();
      return Promise.resolve(BYTES);
    });
    await expect(exporting.next(stop.signal)).rejects.toThrow();
  });
});

describe('記録の名前', () => {
  const HOSTILE = [
    ...['..', '../..', '.', '/', 'a/../../b', 'C:\\x', 'products.json', 'PRODUCTS.CSV'],
    ...['ｐｒｏｄｕｃｔｓ.ｊｓｏｎ', 'が', 'か\u3099', 'Ａ', 'a', 'a (2)', 'nul.txt', ' . '],
    `${'あ'.repeat(59)}😀😀`,
    '\u202e\u200b',
  ];

  it('保管庫のフォルダの外に出ず、大文字小文字や濁点の違いでも重ならない', async () => {
    const items = HOSTILE.map((name, index) => ({
      id: String(index),
      product: record(name, {}, `f${String(index)}`),
    }));
    const { files } = await exportedBy(exportProducts(personalOnly(items), AT, read));
    const paths = [...files.keys()].filter((path) => path !== 'export.json');
    expect(paths).toHaveLength(HOSTILE.length + 2);
    const keys = new Set(paths.map((path) => path.normalize('NFKC').toLowerCase()));
    expect(keys.size).toBe(paths.length);
    // ファイルと同じ名前のフォルダがあると、展開できない
    for (const key of keys) {
      const pieces = key.split('/');
      for (let depth = 1; depth < pieces.length; depth += 1) {
        expect(keys.has(pieces.slice(0, depth).join('/'))).toBe(false);
      }
    }
    for (const path of paths) {
      expect(path.startsWith('自分だけ/')).toBe(true);
      expect(path.isWellFormed()).toBe(true);
      expect(path).not.toContain('\ufffd');
      for (const piece of path.split('/')) expect(piece).not.toMatch(/^[\s.]*$|^[\s.]|[\s.]$/);
    }
  });

  it('サロゲートの半分がある名前は、記録として読まないので、フォルダの名前にならない', () => {
    const statusOf = (name: string) => parseProduct(JSON.stringify(record(name))).status;
    expect(statusOf('棚')).toBe('editable');
    for (const name of ['\ud800', 'a\udc00']) {
      expect(statusOf(name)).toBe('invalid');
    }
  });
});

/** 表を、欄に分ける */
function cellsOf(csv: string): string[] {
  const found = csv.replace(/^\ufeff/, '').match(/"(?:[^"]|"")*"|[^",\r\n]+/g) ?? [];
  return found.map((cell) => (cell.startsWith('"') ? cell.slice(1, -1) : cell));
}

describe('表に入る、信用できない値', () => {
  const ATTACKS = ['=1+1', '+1', '-1', '@SUM(A1)', '＝1', '\t=1', '\r=1', '\n=1'];

  it.each(ATTACKS)('%j で始まる値は、どの欄でも式にならない', async (attack) => {
    const product = record(attack, {
      ...{ kind: attack, nickname: attack, maker: attack, note: attack },
      disposedOn: '2026-11-03',
      disposal: { how: attack, amount: 0, to: attack },
    });
    const paying = record('契約', {
      kind: 'contract',
      deadlines: [{ id: 'x', name: attack, action: 'renew', dueOn: '2027-01-01' }],
      payments: [{ id: 'p', name: attack }],
      history: [{ id: 'h', on: '2026-01-01', paymentId: 'p', amount: 1, every: 1 }],
    });
    const items = [
      { id: 'r1', product },
      { id: 'r2', product: paying },
    ];
    const vaults: VaultExport[] = [{ name: attack, kind: 'shared', items }];
    const { csv } = await exportedBy(exportProducts(vaults, AT, read));
    const cells = cellsOf(csv);
    expect(cells.length).toBeGreaterThan(30);
    for (const cell of cells) expect(cell).not.toMatch(/^[=+\-@＝＋－＠\t\r\n]/);
  });

  it('知らない手放し方は値のまま入れ、手放していない記録の手放した欄は空にする', async () => {
    const items = [
      {
        id: 'r1',
        product: record('椅子', { disposedOn: '2026-11-03', disposal: { how: 'lent' } }),
      },
      { id: 'r2', product: record('机', { disposal: { amount: 777, to: '残った相手' } }) },
    ];
    const { csv, json } = await exportedBy(exportProducts(personalOnly(items), AT, read));
    expect(csv).toContain('"2026-11-03","lent"');
    expect(csv).not.toContain('777');
    expect(csv).not.toContain('残った相手');
    // JSON には、入っているまま残す
    expect(json).toContain('残った相手');
  });
});

it('深い所の知らない項目も残り、ファイルの鍵は、消した書類の分も出ない', async () => {
  const later = { nested: [1, { two: null }] };
  const product = record('換気扇', {
    documents: [
      { id: 'd1', type: 'manual', name: '説明書', later, files: [{ ...file('f1'), later }] },
      { id: 'd2', type: 'other', name: '消した', deletedAt: 1, files: [file('f2')] },
    ],
    warranties: [{ id: 'w', type: 'maker', months: 12, later }],
    cancellation: { web: true, later },
    disposedOn: '2026-11-03',
    disposal: { how: 'sold', later },
    history: [{ id: 'h', on: '2026-01-01', later }],
    links: [{ id: 'l', type: 'manual', name: '説明', url: 'https://example.com/m', later }],
    later,
  });
  const exporting = exportProducts(personalOnly([{ id: 'r1', product }]), AT, read);
  const { files, json } = await exportedBy(exporting);
  const [written] = (JSON.parse(json) as { products: Record<string, unknown>[] }).products;
  const { documents, ...rest } = product;
  expect(written).toMatchObject({ ...rest, id: 'r1' });
  expect(written?.documents).toMatchObject([{ later, files: [{ id: 'f1', later }] }]);
  expect(documents).toHaveLength(2);
  for (const bytes of files.values()) expect(text(bytes)).not.toContain('secret-key');
});
