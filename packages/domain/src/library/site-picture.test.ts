// 公式サイトの URL と、そこから取ってくる写真 (docs/stage-4.md の「公式サイトの画像」)。どれも架空のもの
import { describe, expect, it } from 'vitest';
import { addedByAgent, uncheckedItems } from './agent-mark.ts';
import { addDocument, removeDocument, settled } from './documents.ts';
import { mergeProducts } from './merge.ts';
import { pictureOf } from './picture.ts';
import { parseProduct, type Product, type ProductDocument } from './product.ts';
import { matchesSearch, searchKeys } from './search.ts';
import {
  sitePictureToFetch,
  withFailedSitePicture,
  withSitePictureTried,
  withSitePictureWanted,
} from './site-picture.ts';
import { document, id, product, without } from './test-support.ts';

const URL = 'https://www.example.com/products/hz-100/';
const plain: Product = { ...product, siteUrl: URL };
const waiting = withSitePictureWanted(plain, id(50));
const photo = (number: number, part: Partial<ProductDocument> = {}): ProductDocument => ({
  id: id(number),
  type: 'other',
  name: '製品の写真',
  files: [{ ...document.files[0], id: id(number + 100), type: 'jpeg', pages: 1 } as never],
  ...part,
});
/** 端末が取ってきた後の記録 */
const filled = (from: Product, part: Partial<ProductDocument> = {}): Product => ({
  ...addDocument(from, photo(50, part), 0, 'ZmV0Y2hlZA'),
  editedAt: from.editedAt,
});
/** 人が写真を付けた */
const taken = (from: Product, number = 60): Product =>
  addDocument(from, photo(number), 3000, 'dGFrZW4');
const merged = (base: Product, mine: Product, theirs: Product) => {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
};

describe('公式サイトの項目', () => {
  it('format は 1 のままで読め、知らない項目も残る', () => {
    const saved = { ...waiting, sitePicture: { ...waiting.sitePicture, later: 1 }, later: [1] };
    const parsed = parseProduct(JSON.stringify(saved));
    expect(parsed).toEqual({ status: 'editable', product: saved });
    expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
  });

  it.each([
    { siteUrl: 'http://example.com/' },
    { siteUrl: 'javascript:alert(1)' },
    { siteUrl: 'https://user:pass@example.com/' },
    { siteUrl: `https://example.com/${'a'.repeat(2048)}` },
    { siteUrl: '' },
    { siteUrl: null },
    { sitePicture: { status: 'found', url: 'http://example.com/' } },
    { sitePicture: { status: 'found', documentId: 'x' } },
    { sitePicture: 'found' },
    { sitePicture: { status: 'found', tries: -1 } },
    { sitePicture: { status: 'found', tries: 0.5 } },
  ])('形の合わないものは読まない: %j', (change) => {
    expect(parseProduct(JSON.stringify({ ...product, ...change })).status).toBe('invalid');
  });

  it('別々の項目を直したら両方を残し、どちらも公式サイトを直したら聞く', () => {
    const other = 'https://www.example.org/';
    expect(merged(product, plain, { ...product, note: 'メモ' })).toMatchObject({
      siteUrl: URL,
      note: 'メモ',
    });
    const both = { base: product, mine: plain, theirs: { ...product, siteUrl: other } };
    expect(mergeProducts(both)).toEqual({
      status: 'conflicted',
      conflicts: [{ key: 'siteUrl', item: 'siteUrl', mine: URL, theirs: other }],
    });
    expect(mergeProducts(both, { siteUrl: 'mine' })).toMatchObject({ product: { siteUrl: URL } });
  });

  it('探せる。どの URL にもある https では見つからない', () => {
    expect(matchesSearch(searchKeys(plain), 'example.com')).toBe(true);
    expect(matchesSearch(searchKeys(plain), 'https')).toBe(false);
  });

  it('エージェントが入れると、確かめるものに入る', () => {
    expect(uncheckedItems(addedByAgent(waiting, '架空のエージェント', 1))).toContain('siteUrl');
  });
});

describe('画像を取りに行く状態', () => {
  it('写真がなく、サーバーが行ってよい所だけを待つ', () => {
    expect(sitePictureToFetch(waiting)).toEqual({ url: URL, documentId: id(50), tries: 0 });
    for (const from of [
      taken(plain),
      product,
      { ...product, siteUrl: 'https://example.com:8443/' },
      { ...product, siteUrl: 'https://192.0.2.1/' },
    ]) {
      expect(withSitePictureWanted(from, id(50))).toEqual(from);
    }
  });

  it('写真が付くか、公式サイトが変わったら、待つのをやめる。写真を消しても、また待たない', () => {
    for (const after of [
      filled(waiting),
      taken(waiting),
      removeDocument(taken(waiting), id(60), 4000),
      settled({ ...waiting, siteUrl: 'https://www.example.org/' }),
      settled(without(waiting, 'siteUrl')),
    ]) {
      expect(after).not.toHaveProperty('sitePicture');
    }
    expect(settled({ ...waiting, note: 'メモ' }).sitePicture).toEqual(waiting.sitePicture);
    // 古い画面が写真を付けて、状態だけが残っていても
    expect(
      sitePictureToFetch({ ...taken(waiting), sitePicture: waiting.sitePicture as never }),
    ).toBeUndefined();
  });

  it('試した回数を残しても、まだ待つ。直した日時は変えない', () => {
    const tried = withSitePictureTried(waiting, 2);
    expect(sitePictureToFetch(tried)).toEqual({ url: URL, documentId: id(50), tries: 2 });
    expect(tried.editedAt).toBe(waiting.editedAt);
    expect(parseProduct(JSON.stringify(tried)).status).toBe('editable');
  });

  it('失敗したら、もう待たない。直した日時は変えない', () => {
    const failed = withFailedSitePicture(waiting, 'no_image');
    expect(failed.sitePicture).toEqual({
      ...waiting.sitePicture,
      status: 'failed',
      reason: 'no_image',
    });
    expect(failed.editedAt).toBe(waiting.editedAt);
    expect(sitePictureToFetch(failed)).toBeUndefined();
  });
});

describe('取ってきた写真と、ほかの変更との重なり', () => {
  it('2 台が取ってきたら、先に書いたほうだけを残す', () => {
    const theirs = filled(waiting, { files: [{ ...document.files[0], id: id(71) } as never] });
    expect(merged(waiting, filled(waiting), theirs)).toEqual(theirs);
  });

  it('人の写真があれば、どちらが先でも、聞かずに人の写真を残す', () => {
    for (const [mine, theirs] of [
      [filled(waiting), taken(waiting)],
      [taken(waiting), filled(waiting)],
    ] as const) {
      const result = merged(waiting, mine, theirs);
      expect(pictureOf(result)).toEqual({ documentId: id(60), thumbnail: 'dGFrZW4' });
      expect(result.documents.map((found) => found.id)).toEqual([document.id, id(60)]);
      expect(result).not.toHaveProperty('sitePicture');
    }
  });

  it.each([
    ['写真がなかった', plain],
    ['前の写真を替えた', taken(plain, 40)],
  ])('元が待ち始める前でも、聞かずに人の写真を残す: %s', (_, before) => {
    // 公式サイトも写真もない記録から、片方は人が写真を付け、もう片方は公式サイトが届いて取ってきた
    const base = without(before, 'siteUrl');
    const person = taken(base);
    const fetched = filled(before, { sourceUrl: URL });
    for (const [mine, theirs] of [
      [person, fetched],
      [fetched, person],
    ] as const) {
      const result = merged(base, mine, theirs);
      expect(pictureOf(result)?.documentId).toBe(id(60));
      expect(result.documents.some((found) => found.id === id(50))).toBe(false);
      expect(result.siteUrl).toBe(URL);
      expect(result).not.toHaveProperty('sitePicture');
    }
  });

  it('元が待ち始める前で、どちらも人の写真なら、今までどおり聞く', () => {
    const both = { base: product, mine: taken(product), theirs: taken(product, 61) };
    expect(mergeProducts(both)).toMatchObject({
      status: 'conflicted',
      conflicts: [{ item: 'picture' }],
    });
  });

  it('人が写真を付けて消していても、公式サイトを替えていても、取ってきた分を捨てる', () => {
    for (const person of [
      removeDocument(taken(waiting), id(60), 4000),
      settled({ ...waiting, siteUrl: 'https://www.example.org/' }),
    ]) {
      for (const result of [
        merged(waiting, filled(waiting), person),
        merged(waiting, person, filled(waiting)),
      ]) {
        expect(pictureOf(result)).toBeUndefined();
        expect(result.documents.some((found) => found.id === id(50))).toBe(false);
        expect(result).not.toHaveProperty('sitePicture');
      }
    }
  });

  it('取ってきた写真を人が消した後に、ほかの端末の分が届いても、写真は戻らない', () => {
    const removed = removeDocument(filled(waiting), id(50), 4000);
    expect(pictureOf(merged(waiting, removed, filled(waiting)))).toBeUndefined();
  });

  it('ほかの所だけが変わっていたら残す。片方が失敗したか、試した回数を残していても、取れたほうを残す', () => {
    for (const other of [
      { ...waiting, note: 'メモ' },
      withFailedSitePicture(waiting, 'unreachable'),
      withSitePictureTried(waiting, 1),
    ]) {
      for (const result of [
        merged(waiting, filled(waiting), other),
        merged(waiting, other, filled(waiting)),
      ]) {
        expect(pictureOf(result)?.documentId).toBe(id(50));
        expect(result).not.toHaveProperty('sitePicture');
      }
    }
  });

  it('取ってきたか、失敗しただけなら、消した製品を戻すかを聞かない', () => {
    const deleted = { ...waiting, deletedAt: 3000 };
    for (const other of [filled(waiting), withFailedSitePicture(waiting, 'no_image')]) {
      for (const result of [merged(waiting, other, deleted), merged(waiting, deleted, other)]) {
        expect(result.deletedAt).toBe(3000);
        expect(pictureOf(result)).toBeUndefined();
      }
    }
  });
});
