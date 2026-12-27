// 説明書を取ってきた端末の変更と、ほかの変更の、すべての組み合わせ。製品も取得元も架空のもの
import { describe, expect, it } from 'vitest';
import { addedByAgent, markChecked, uncheckedItems } from './agent-mark.ts';
import { addDocument, hasManual, settled } from './documents.ts';
import { manualSource } from './items.ts';
import { addLink } from './links.ts';
import { withFailedManual } from './manual.ts';
import { mergeProducts } from './merge.ts';
import type { Product } from './product.ts';

const DOCUMENT = '00000000-0000-4000-8000-0000000000d1';
const URL = 'https://manuals.example.com/kt-1.pdf';
const found: Product = addedByAgent(
  {
    format: 1,
    name: '架空のケトル',
    warranties: [],
    documents: [],
    manual: { status: 'found', url: URL, documentId: DOCUMENT },
    editedAt: 1,
  },
  '架空のお手伝いさん',
  1,
);

const fetched = (file: string) => (product: Product) => ({
  ...addDocument(
    product,
    {
      id: DOCUMENT,
      type: 'manual',
      name: '説明書',
      sourceUrl: URL,
      files: [{ id: file, type: 'pdf', key: 'k', size: 1, pages: 1 }],
    },
    2,
  ),
  editedAt: product.editedAt,
});

/** この端末がしうること */
const MINE = {
  fetched: fetched('mine'),
  failed: (product: Product) => withFailedManual(product, 'not_pdf'),
} satisfies Record<string, (product: Product) => Product>;

/** サーバーにある、ほかの変更 */
const THEIRS = {
  nothing: (product: Product) => product,
  fetched: fetched('theirs'),
  failed: (product: Product) => withFailedManual(product, 'broken'),
  checked: markChecked,
  renamed: (product: Product) => ({ ...product, name: '台所のケトル', editedAt: 3 }),
  deleted: (product: Product) => ({ ...product, deletedAt: 3 }),
  userDocument: (product: Product) =>
    addDocument(product, { id: 'user', type: 'manual', name: '撮った説明書', files: [] }, 3),
  userLink: (product: Product) =>
    addLink(product, { id: 'link', type: 'manual', name: '説明書', url: URL }, 3),
  replaced: (product: Product) => ({
    ...product,
    manual: {
      status: 'found',
      url: 'https://manuals.example.com/v2.pdf',
      documentId: '00000000-0000-4000-8000-0000000000d2',
    },
    editedAt: 3,
  }),
  removedAfterFetch: (product: Product) => {
    const done = fetched('theirs')(product);
    return settled({
      ...done,
      documents: done.documents.map((document) => ({ ...document, deletedAt: 3 })),
      editedAt: 3,
    });
  },
} satisfies Record<string, (product: Product) => Product>;

describe.each(Object.entries(MINE))('この端末が %s', (mineName, mine) => {
  it.each(Object.entries(THEIRS))('ほかが %s: 聞かずにまとまる', (theirName, theirs) => {
    const other = theirs(found);
    const result = mergeProducts({ base: found, mine: mine(found), theirs: other });
    if (result.status !== 'merged') throw new Error(JSON.stringify(result));
    const { product } = result;
    const ids = product.documents.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    // 人とほかの端末の変更は消えない
    expect(product.name).toBe(other.name);
    expect(product.deletedAt).toBe(other.deletedAt);
    for (const document of other.documents) expect(product.documents).toContainEqual(document);
    expect(product.links).toEqual(other.links);
    // 説明書があるのに、待っていることにしない
    if (hasManual(product)) expect(product).not.toHaveProperty('manual');
    if (uncheckedItems(product).includes('manual')) expect(manualSource(product)).toBeDefined();
    if (theirName === 'checked') expect(uncheckedItems(product)).not.toContain('manual');
    // 取ってきた分は、まだ待っているときだけ残る
    const kept = product.documents.some(({ files }) => files.some(({ id }) => id === 'mine'));
    const stillWaiting = ['nothing', 'failed', 'checked', 'renamed'].includes(theirName);
    expect(kept).toBe(mineName === 'fetched' && stillWaiting);
  });
});
