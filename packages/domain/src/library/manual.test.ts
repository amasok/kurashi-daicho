// 説明書を取ってくる (docs/stage-4.md の 4-5)。URL は架空のもの
import { describe, expect, it } from 'vitest';
import {
  addedByAgent,
  editedByAgent,
  markChecked,
  markItemChecked,
  uncheckedItems,
} from './agent-mark.ts';
import { addDocument, hasManual, removeDocument } from './documents.ts';
import { itemValue } from './items.ts';
import { addLink } from './links.ts';
import { manualToFetch, withFailedManual, withFoundManual, withManualRetried } from './manual.ts';
import { MAX_MANUAL_URL_LENGTH, readManualUrl } from './manual-url.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product, type ProductDocument } from './product.ts';
import { document, id, product, without } from './test-support.ts';

const URL = 'https://example.com/manual.pdf';
const plain: Product = { ...product, documents: [] };
const waiting = addedByAgent(
  withFoundManual(plain, { url: URL, documentId: id(50) }),
  '架空のエージェント',
  1000,
);
const fetched: ProductDocument = { ...document, id: id(50), sourceUrl: URL };
/** 端末が取ってきた後の記録 */
const filled = (from: Product, part: Partial<ProductDocument> = {}): Product => ({
  ...addDocument(from, { ...fetched, ...part }, 0),
  editedAt: from.editedAt,
});
const own: ProductDocument = { ...document, id: id(60) };
const merged = (base: Product, mine: Product, theirs: Product) => {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
};

describe('サーバーが取りに行ってよい URL', () => {
  it.each([
    [URL, URL],
    [' HTTPS://Example.COM:443/a b.pdf ', 'https://example.com/a%20b.pdf'],
    ['https://example.com./a.pdf', 'https://example.com./a.pdf'],
    ['https://1.example.com/', 'https://1.example.com/'],
    ['https://notlocalhost.example/', 'https://notlocalhost.example/'],
    ['https://torisetsu.example.com/', 'https://torisetsu.example.com/'],
  ])('%s は使える', (text, url) => {
    expect(readManualUrl(text, ['app.example'])).toBe(url);
  });

  it.each([
    'http://example.com/a.pdf',
    'https://example.com:8443/a.pdf',
    'https://example.com:80/',
    'https://user@example.com/',
    'https://user:pass@example.com/',
    'file:///etc/passwd',
    'https://127.0.0.1/',
    'https://127.0.0.1./',
    'https://8.8.8.8/',
    'https://169.254.169.254/latest/',
    'https://2130706433/',
    'https://0x7f000001/',
    'https://0x7f.1/',
    'https://0177.0.0.1/',
    'https://127.1/',
    'https://１２７.0.0.1/',
    'https://127。0。0。1/',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://[fd00::1]/',
    'https://localhost/',
    'https://LOCALHOST./',
    'https://localhost../',
    'https://a.localhost/',
    'https://router/',
    'https://router./',
    'https://nas.local/',
    'https://nas.local./',
    'https://metadata.google.internal/',
    'https://router.home.arpa/',
    'https://app.example/',
    'https://app.example./',
    'https://torisetsu.app.example/',
    'https://TORISETSU.app.example./',
    `https://example.com/${'a'.repeat(MAX_MANUAL_URL_LENGTH)}`,
    // 決まった形にすると長くなる
    `https://example.com/${'あ'.repeat(300)}`,
    '',
  ])('%s は使えない', (text) => {
    expect(readManualUrl(text, ['app.example'])).toBeUndefined();
  });
});

describe('説明書の状態の移り変わり', () => {
  it('取りに行くのは、URL と書類の ID がある found だけ', () => {
    expect(manualToFetch(waiting)).toEqual({ url: URL, documentId: id(50) });
    for (const manual of [
      undefined,
      { status: 'not-found' },
      { status: 'found' },
      { status: 'found', url: URL },
      { status: 'failed', url: URL, documentId: id(50) },
    ]) {
      expect(manualToFetch(manual ? { manual } : {})).toBeUndefined();
    }
  });

  it('失敗しても URL を残し、直した日時は変えない。もう一度なら、同じ書類の ID で待つ', () => {
    const failed = withFailedManual(waiting, 'not_pdf');
    expect(failed.manual).toEqual({
      ...waiting.manual,
      status: 'failed',
      reason: 'not_pdf',
    });
    expect(failed.editedAt).toBe(waiting.editedAt);
    expect(withManualRetried(failed, 5000)).toEqual({ ...waiting, editedAt: 5000 });
    expect(withManualRetried(waiting, 5000)).toBe(waiting);
    const lost = { ...waiting, manual: { status: 'failed' } };
    expect(withManualRetried(lost, 5000)).toBe(lost);
  });

  it('前の版で読んでも、状態と取得元は消えない。format は 1 のまま', () => {
    for (const saved of [waiting, withFailedManual(waiting, 'broken'), filled(waiting)]) {
      const parsed = parseProduct(JSON.stringify(saved));
      expect(parsed).toMatchObject({ status: 'editable', product: { format: 1 } });
      expect('product' in parsed && parsed.product).toEqual(saved);
    }
  });

  it.each([
    { manual: { status: 'found', url: 'http://example.com/' } },
    { manual: { status: 'found', url: 'javascript:alert(1)' } },
    { manual: { status: 'found', documentId: 'x' } },
    { manual: { status: 'failed', reason: 1 } },
    { documents: [{ ...document, sourceUrl: 'javascript:alert(1)' }] },
  ])('形の合わないものは読まない: %j', (change) => {
    expect(parseProduct(JSON.stringify({ ...product, ...change })).status).toBe('invalid');
  });
});

describe('取得元の印', () => {
  it('取ってくる前も後も残り、確かめるまで消えない', () => {
    expect(uncheckedItems(waiting)).toContain('manual');
    expect(itemValue(waiting, 'manual')).toEqual({ known: true, value: URL });
    const done = filled(waiting);
    expect(done).not.toHaveProperty('manual');
    expect(uncheckedItems(done)).toContain('manual');
    expect(itemValue(done, 'manual')).toEqual({ known: true, value: URL });
    expect(uncheckedItems(markItemChecked(done, 'manual'))).not.toContain('manual');
  });

  it('その説明書を消すか、別の説明書が付いたら、確かめるものから外れる', () => {
    for (const after of [
      removeDocument(filled(waiting), id(50), 2000),
      addDocument(waiting, own, 2000),
      addLink(waiting, { id: id(41), type: 'manual', name: '説明書', url: URL }, 2000),
    ]) {
      expect(uncheckedItems(after)).not.toContain('manual');
      expect(uncheckedItems(after)).toContain('name');
    }
  });

  it('エージェントが後から URL を渡しても、印が付く', () => {
    const edited = editedByAgent(
      plain,
      withFoundManual(plain, { url: URL, documentId: id(50) }),
      '架空のエージェント',
      2000,
    );
    expect(uncheckedItems(edited)).toEqual(['manual']);
  });
});

describe('取ってきた分と、ほかの変更との重なり', () => {
  it('2 台が取ってきたら、先に書いたほうだけを残す', () => {
    const theirs = filled(waiting, { files: [{ ...document.files[0], id: id(71) } as never] });
    expect(merged(waiting, filled(waiting), theirs)).toEqual(theirs);
  });

  it('人が先に説明書を足していたら、取ってきた分を捨てる。ほかに直した所は残す', () => {
    const theirs = addDocument(waiting, own, 3000);
    const result = merged(waiting, { ...filled(waiting), note: 'メモ' }, theirs);
    expect(result.documents).toEqual([own]);
    expect(result.note).toBe('メモ');
    expect(result).not.toHaveProperty('manual');
  });

  it('エージェントが別の URL に替えていたら、新しいほうを待つ', () => {
    const theirs = withFoundManual(waiting, {
      url: 'https://example.com/new.pdf',
      documentId: id(51),
    });
    const result = merged(waiting, filled(waiting), theirs);
    expect(hasManual(result)).toBe(false);
    expect(result.manual).toEqual(theirs.manual);
  });

  it('ほかの所だけが変わっていたら、取ってきた分を残す', () => {
    const theirs = markChecked({ ...waiting, note: 'メモ', editedAt: 3000 });
    const result = merged(waiting, filled(waiting), theirs);
    expect(result.documents).toEqual([fetched]);
    expect(result).toMatchObject({ note: 'メモ' });
    expect(result).not.toHaveProperty('manual');
    expect(uncheckedItems(result)).toEqual([]);
  });

  it('取ってきたか、取ってこられなかっただけなら、消した製品を戻すかを聞かない', () => {
    const deleted = { ...waiting, deletedAt: 3000 };
    for (const other of [filled(waiting), withFailedManual(waiting, 'broken')]) {
      const theirs = mergeProducts({ base: waiting, mine: other, theirs: deleted });
      expect(theirs).toMatchObject({ status: 'merged', product: { deletedAt: 3000 } });
      if (theirs.status === 'merged') expect(theirs.product.documents).toEqual([]);
      const mine = mergeProducts({ base: waiting, mine: deleted, theirs: other });
      expect(mine).toMatchObject({ status: 'merged', product: { deletedAt: 3000 } });
    }
    // 人が直していれば、今までどおり聞く
    expect(
      mergeProducts({ base: waiting, mine: { ...filled(waiting), note: 'メモ' }, theirs: deleted })
        .status,
    ).not.toBe('merged');
  });

  it('元の記録にない項目は触らない', () => {
    const base = without(waiting, 'manual');
    expect(merged(base, addDocument(base, own, 2), base).documents).toEqual([own]);
  });
});
