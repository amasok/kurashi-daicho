// 書類の足し引きと、製品の写真。製品は架空のもの
import { describe, expect, it } from 'vitest';
import {
  addDocument,
  dropDocument,
  recentlyDeleted,
  removeDocument,
  replaceFiles,
  restoreDocument,
} from './documents.ts';
import { documentsInUse, pictureOf } from './picture.ts';
import { mergeProducts } from './merge.ts';
import {
  DELETED_LIFETIME,
  filesInUse,
  MAX_THUMBNAIL_BYTES,
  parseProduct,
  type Product,
  type ProductDocument,
} from './product.ts';
import { document, file, id, product } from './test-support.ts';

const NOW = 5000;
const photo = (number: number): ProductDocument => ({
  id: id(100 + number),
  type: 'other',
  name: '製品の写真',
  files: [{ ...file, id: id(200 + number), type: 'jpeg', pages: 1 }],
});
const pictured = (from: Product = product, number = 1): Product =>
  addDocument(from, photo(number), NOW, `thumb${String(number)}`);
const parsed = (value: object) => parseProduct(JSON.stringify(value)).status;

describe('製品の写真の形', () => {
  it('小さな絵と書類の ID を読み、ほかの形は断る', () => {
    expect(parsed(pictured())).toBe('editable');
    const picture = { documentId: id(101), thumbnail: 'AAAA' };
    const limit = Math.ceil((MAX_THUMBNAIL_BYTES * 4) / 3);
    expect(parsed({ ...product, picture: { ...picture, thumbnail: 'A'.repeat(limit) } })).toBe(
      'editable',
    );
    for (const broken of [
      null,
      'AAAA',
      {},
      { ...picture, documentId: '../../etc' },
      { ...picture, thumbnail: '' },
      { ...picture, thumbnail: '<svg onload=alert(1)>' },
      { ...picture, thumbnail: 'A'.repeat(limit + 1) },
    ]) {
      expect(parsed({ ...product, picture: broken })).toBe('invalid');
    }
  });

  it('指す書類がないか、消してあれば、写真はないものとする', () => {
    expect(pictureOf(pictured())?.thumbnail).toBe('thumb1');
    const dangling = { ...product, picture: { documentId: id(999), thumbnail: 'AAAA' } };
    expect(parsed(dangling)).toBe('editable');
    expect(pictureOf(dangling)).toBeUndefined();
  });
});

describe('書類の足し引き', () => {
  it('写真を替えると、前の写真は消した書類になる', () => {
    const replaced = pictured(pictured(), 2);
    expect(pictureOf(replaced)?.documentId).toBe(id(102));
    expect(documentsInUse(replaced).map((found) => found.id)).toEqual([document.id, id(102)]);
    expect(recentlyDeleted(replaced, NOW).map((found) => found.id)).toEqual([id(101)]);
    expect(filesInUse(replaced).map((found) => found.id)).toEqual([file.id, id(202)]);
  });

  it('写真の書類を消すと、小さな絵も消える。ほかの書類なら残る', () => {
    expect(removeDocument(pictured(), id(101), NOW)).not.toHaveProperty('picture');
    expect(dropDocument(pictured(), id(101), NOW)).not.toHaveProperty('picture');
    expect(removeDocument(pictured(), document.id, NOW)).toHaveProperty('picture');
  });

  it('消した書類は戻せる。30 日たったものは、次に書類を変えたときに並びからなくす', () => {
    const removed = removeDocument(product, document.id, NOW);
    expect(removed.documents[0]?.deletedAt).toBe(NOW);
    expect(restoreDocument(removed, document.id, NOW + 1)).toEqual({
      ...product,
      editedAt: NOW + 1,
    });
    const late = NOW + DELETED_LIFETIME;
    expect(recentlyDeleted(removed, late - 1)).toHaveLength(1);
    expect(recentlyDeleted(removed, late)).toHaveLength(0);
    expect(addDocument(removed, photo(1), late).documents.map((found) => found.id)).toEqual([
      id(101),
    ]);
  });

  it('ファイルを替える。手元にないファイルは外し、ファイルのなくなった書類も外す', () => {
    const [first, second] = [file, { ...file, id: id(32) }];
    const paged = { ...pictured(), documents: [{ ...document, files: [first, second] }, photo(1)] };
    const fresh = { ...file, id: id(33) };
    const replaced = replaceFiles(
      paged,
      new Map([
        [first.id, fresh],
        [second.id, null],
        [id(201), null],
      ]),
    );
    expect(replaced.documents).toEqual([{ ...document, files: [fresh] }]);
    expect(replaced).not.toHaveProperty('picture');
  });
});

describe('写真の重なり', () => {
  it('写真は 1 つの項目としてまとめる。両方が替えたら選んでもらい、どちらの書類も残す', () => {
    const base = pictured();
    const [mine, theirs] = [pictured(base, 2), pictured(base, 3)];
    expect(mergeProducts({ base, mine, theirs: base })).toEqual({
      status: 'merged',
      product: mine,
    });
    const result = mergeProducts({ base, mine, theirs });
    expect(result).toMatchObject({
      status: 'conflicted',
      conflicts: [{ key: 'picture', item: 'picture' }],
    });
    const chosen = mergeProducts({ base, mine, theirs }, { picture: 'mine' });
    if (chosen.status !== 'merged') throw new Error('まとまらない');
    expect(pictureOf(chosen.product)?.documentId).toBe(id(102));
    expect(documentsInUse(chosen.product)).toHaveLength(3);
  });

  it('まとめた結果に写真の書類がなければ、小さな絵も残さない', () => {
    const base = pictured();
    const theirs = { ...base, documents: [document], name: '直した名前' };
    const result = mergeProducts({ base, mine: { ...base, note: 'メモ' }, theirs });
    expect(result).toMatchObject({ status: 'merged', product: { note: 'メモ' } });
    if (result.status === 'merged') expect(result.product).not.toHaveProperty('picture');
  });
});
