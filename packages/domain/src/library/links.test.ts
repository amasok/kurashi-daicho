// よそに置いた書類へのリンク。URL は架空のもの
import { describe, expect, it } from 'vitest';
import { hasManual, removeDocument } from './documents.ts';
import { linkHost, MAX_URL_LENGTH, readLinkUrl } from './link-url.ts';
import { addLink, checkLink, linksOf, removeLink, replaceLink } from './links.ts';
import { mergeProducts, type Side } from './merge.ts';
import { MAX_LINKS, parseProduct, type Product, type ProductLink } from './product.ts';
import { document, id, product } from './test-support.ts';

const NOW = 5000;
const link = (number = 1, part: Partial<ProductLink> = {}): ProductLink => ({
  id: id(400 + number),
  type: 'manual',
  name: '説明書',
  url: `https://drive.example.com/file/${String(number)}`,
  ...part,
});
const linked = (...links: ProductLink[]): Product => ({ ...product, links });
const parsed = (links: unknown) => parseProduct(JSON.stringify({ ...product, links })).status;
const long = (length: number) => 'https://example.com/'.padEnd(length, 'a');

/** https のリンクとして、記録に入れてはいけないもの */
const HOSTILE = [
  'javascript:alert(1)',
  'JavaScript:alert(1)//https://example.com/',
  ' javascript:alert(1)',
  'java\nscript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'blob:https://example.com/00000000',
  'vbscript:x',
  'file:///etc/passwd',
  'http://example.com/',
  '//example.com/',
  '/settings',
  'https:',
  'https://',
  'https://user@example.com/',
  'https://user:pass@example.com/',
  'https://example.com:pass@evil.example/',
  '',
];

describe('リンクの URL', () => {
  it('貼った文字を、https の決まった形にそろえる', () => {
    for (const [pasted, url, host] of [
      ['https://example.com', 'https://example.com/', 'example.com'],
      ['  HTTPS://Example.COM/A?b=c#d \n', 'https://example.com/A?b=c#d', 'example.com'],
      ['https://example.com:8443/', 'https://example.com:8443/', 'example.com:8443'],
      ['https://[::1]/', 'https://[::1]/', '[::1]'],
      ['https://example.com/説明書', undefined, 'example.com'],
      ['https://例え.example/', undefined, 'xn--r8jz45g.example'],
      ['https://example.com\\@evil.example/', 'https://example.com/@evil.example/', 'example.com'],
      ['https://example.com/?q="<a>"', 'https://example.com/?q=%22%3Ca%3E%22', 'example.com'],
    ] as const) {
      const { url: read = '' } = readLinkUrl(pasted);
      if (url !== undefined) expect(read).toBe(url);
      expect(linkHost(read)).toBe(host);
      expect(parsed([link(1, { url: read })])).toBe('editable');
      expect(readLinkUrl(read)).toEqual({ url: read });
    }
  });

  it('押したときの行き先と同じドメインを見せ、開けない URL にはドメインを出さない', () => {
    expect(linkHost('https://0x7f.1/')).toBe('127.0.0.1');
    for (const url of ['https://example.com:99999/', 'https://1.2.3.4.5/', 'javascript:1']) {
      expect(linkHost(url), url).toBeUndefined();
    }
  });

  it('受け付けない理由を返す', () => {
    expect(readLinkUrl('example.com')).toEqual({ problem: 'not-https' });
    expect(readLinkUrl('http://example.com/')).toEqual({ problem: 'not-https' });
    expect(readLinkUrl('https://a:b@example.com/')).toEqual({ problem: 'credentials' });
    expect(readLinkUrl('https://')).toEqual({ problem: 'broken' });
    expect(readLinkUrl(long(MAX_URL_LENGTH))).toEqual({ url: long(MAX_URL_LENGTH) });
    expect(readLinkUrl(long(MAX_URL_LENGTH + 1))).toEqual({ problem: 'too-long' });
    // そろえると長くなる
    expect(readLinkUrl(`https://example.com/${'あ'.repeat(1000)}`)).toEqual({
      problem: 'too-long',
    });
  });

  it('https でないものと、利用者名の入ったものは、足せず、記録としても読まない', () => {
    for (const url of HOSTILE) {
      expect(readLinkUrl(url).url, url).toBeUndefined();
      expect(checkLink({ type: 'manual', name: '説明書', url }), url).toBeUndefined();
      expect(parsed([link(1, { url })]), url).toBe('invalid');
      expect(linksOf(linked(link(1, { url }))), url).toEqual([]);
    }
    for (const url of [
      'https://example.com/\u202egpj',
      'https://example.com/ a',
      'https://EXAMPLE.com/',
      'https://例え.example/',
      'https://example.com\\@evil.example/',
      long(MAX_URL_LENGTH + 1),
    ]) {
      expect(parsed([link(1, { url })]), url).toBe('invalid');
    }
  });
});

describe('リンクの形', () => {
  it('なくても、いくつあっても読める。形が違えば断る', () => {
    expect(parsed(undefined)).toBe('editable');
    expect(parsed([])).toBe('editable');
    // 2 台で足した分をまとめると、上限を超えることがある
    expect(parsed(Array.from({ length: MAX_LINKS * 2 }, (_, index) => link(index)))).toBe(
      'editable',
    );
    for (const broken of [
      null,
      {},
      [null],
      [link(), link()],
      [{ ...link(), id: 'x' }],
      [{ ...link(), type: 'photo' }],
      [{ ...link(), name: ' ' }],
      [{ ...link(), name: 'あ'.repeat(101) }],
      [{ ...link(), url: undefined }],
      [{ ...link(), url: ['https://example.com/'] }],
    ]) {
      expect(parsed(broken), JSON.stringify(broken)).toBe('invalid');
    }
  });

  it('足す・直す・外す。知らない項目は残し、なくなれば項目ごと消す', () => {
    const one = addLink(product, { ...link(), later: 1 } as ProductLink, NOW);
    expect(one).toMatchObject({ editedAt: NOW, links: [link()] });
    const edited = replaceLink(one, link(1, { name: '別の名前' }), NOW + 1);
    expect(edited.links).toEqual([{ ...link(1, { name: '別の名前' }), later: 1 }]);
    expect(removeLink(edited, link(2).id, NOW).links).toHaveLength(1);
    const none = removeLink(edited, link().id, NOW);
    expect(none).toEqual({ ...product, editedAt: NOW });
    expect(none).not.toHaveProperty('links');
  });

  it('説明書は、書類でもリンクでもよい。消した書類と、ほかの種類は数えない', () => {
    expect(hasManual(product)).toBe(true);
    const removed = removeDocument(product, document.id, NOW);
    expect(hasManual(removed)).toBe(false);
    expect(hasManual({ ...removed, links: [link()] })).toBe(true);
    expect(hasManual({ ...removed, links: [link(1, { type: 'receipt' })] })).toBe(false);
  });
});

describe('リンクの重なり', () => {
  const merge = (
    base: Product | null,
    mine: Product,
    theirs: Product,
    choices: Record<string, Side> = {},
  ) => mergeProducts({ base, mine, theirs }, choices);
  const merged = (result: ReturnType<typeof merge>) => {
    if (result.status !== 'merged') throw new Error(result.status);
    return result.product;
  };

  it('2 台で別のリンクを足したら、どちらも残す', () => {
    const result = merge(product, linked(link(1)), linked(link(2)));
    expect(merged(result).links).toEqual([link(2), link(1)]);
  });

  it('片方が外し、もう片方が直していたら、直したほうを残す。直していなければ外す', () => {
    const base = linked(link(1), link(2));
    const edited = linked(link(1, { name: '直した' }), link(2));
    expect(merged(merge(base, linked(link(2)), edited)).links).toEqual(edited.links);
    expect(merged(merge(base, edited, linked(link(2)))).links).toHaveLength(2);
    expect(merged(merge(base, linked(link(2)), base)).links).toEqual([link(2)]);
    expect(merged(merge(base, product, base))).not.toHaveProperty('links');
  });

  it('両方が別の値に直したら、選んでもらう', () => {
    const [mine, theirs] = [link(1, { name: '自分' }), link(1, { name: '相手' })];
    const key = `link:${link().id}`;
    expect(merge(linked(link()), linked(mine), linked(theirs))).toEqual({
      status: 'conflicted',
      conflicts: [{ key, item: 'link', mine, theirs }],
    });
    const chosen = merge(linked(link()), linked(mine), linked(theirs), { [key]: 'mine' });
    expect(merged(chosen).links).toEqual([mine]);
  });

  it('元が分からなければ、片方にしかないものも選んでもらう', () => {
    expect(merge(null, linked(link()), product)).toMatchObject({
      status: 'conflicted',
      conflicts: [{ item: 'link', mine: link(), theirs: undefined }],
    });
  });

  it('リンクの中の知らない項目が違えば、選ばせずに更新を促す', () => {
    const later = (value: number) => linked({ ...link(), later: value } as ProductLink);
    expect(merge(linked(link()), later(1), later(2)).status).toBe('update-required');
  });

  it('空の並びとないものの違いだけでは、相手を書き換えない', () => {
    expect(merged(merge(product, product, linked()))).toEqual(linked());
    expect(merged(merge(linked(), linked(), product))).toEqual(product);
  });
});
