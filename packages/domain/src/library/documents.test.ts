// 書類の足し引きと、製品の写真。製品は架空のもの
import { describe, expect, it } from 'vitest';
import {
  addDocument,
  deletedDocuments,
  dropDocument,
  expiredDocuments,
  removeDocument,
  replaceFiles,
  restoreDocument,
  withoutExpired,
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
    expect(deletedDocuments(replaced).map((found) => found.id)).toEqual([id(101)]);
    expect(filesInUse(replaced).map((found) => found.id)).toEqual([file.id, id(202)]);
  });

  it('写真の書類を消すと、小さな絵も消える。ほかの書類なら残る', () => {
    expect(removeDocument(pictured(), id(101), NOW)).not.toHaveProperty('picture');
    expect(dropDocument(pictured(), id(101), NOW)).not.toHaveProperty('picture');
    expect(removeDocument(pictured(), document.id, NOW)).toHaveProperty('picture');
  });

  it('消した書類は戻せる', () => {
    const removed = removeDocument(product, document.id, NOW);
    expect(removed.documents[0]?.deletedAt).toBe(NOW);
    expect(restoreDocument(removed, document.id, NOW + 1)).toEqual({
      ...product,
      editedAt: NOW + 1,
    });
  });

  it('端末の時計がどれだけ進んでいても、ほかの書類の足し引きで、消した書類を外さない', () => {
    const removed = removeDocument(pictured(), document.id, NOW);
    const late = NOW + DELETED_LIFETIME * 10;
    for (const changed of [
      addDocument(removed, photo(2), late),
      removeDocument(removed, id(101), late),
      restoreDocument(removed, id(101), late),
      dropDocument(removed, id(101), late),
    ]) {
      expect(changed.documents).toContainEqual({ ...document, deletedAt: NOW });
    }
  });

  it('サーバーの時計で 30 日と 1 日、版が変わっていなければ、もう戻せない', () => {
    const limit = DELETED_LIFETIME + 24 * 60 * 60_000;
    // 端末の時計は遅れていても進んでいてもよい
    for (const deletedAt of [0, NOW, NOW + limit * 5]) {
      const removed = removeDocument(pictured(), document.id, deletedAt);
      const received = { product: removed, changedAt: NOW };
      expect(expiredDocuments({ ...received, checkedAt: NOW + limit - 1 })).toEqual([]);
      const expired = expiredDocuments({ ...received, checkedAt: NOW + limit });
      expect(expired.map((found) => found.id)).toEqual([document.id]);
      expect(withoutExpired(removed, expired).documents).toEqual([photo(1)]);
      // その後に戻したか、消し直したものは残す
      for (const later of [
        restoreDocument(removed, document.id, NOW),
        removeDocument(removed, document.id, deletedAt + 1),
      ]) {
        expect(withoutExpired(later, expired)).toBe(later);
      }
    }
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

describe('期限の過ぎた書類の重なり', () => {
  const base = removeDocument(pictured(), document.id, NOW);
  const mine = withoutExpired({ ...base, note: 'メモ' }, deletedDocuments(base));
  const idsOf = (theirs: Product) => {
    const merged = mergeProducts({ base, mine, theirs });
    if (merged.status !== 'merged') throw new Error('まとまらない');
    return merged.product.documents.map((found) => found.id);
  };

  it('片方が外し、もう片方がほかの項目だけを直していれば、外れたまま', () => {
    expect(idsOf({ ...base, name: '直した名前' })).toEqual([id(101)]);
  });

  it('片方が外しても、もう片方が戻していれば、残る', () => {
    expect(idsOf(restoreDocument(base, document.id, NOW + 1))).toEqual([document.id, id(101)]);
  });

  it('どちらも外していなければ、日時がどれだけ古くても残る', () => {
    const [left, right] = [
      { ...base, note: 'メモ' },
      { ...base, name: '直した名前' },
    ];
    const merged = mergeProducts({ base, mine: left, theirs: right });
    expect(merged).toMatchObject({ status: 'merged', product: { documents: base.documents } });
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
