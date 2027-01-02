// 連絡先の行き先と、入力の往復を、でたらめな値で壊しにいく。店・番号・URL は架空のもの
import { isLinkUrl, type Product } from '@torisetsu/domain/library';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { contactHref } from '../src/contexts/library/application/contact.ts';
import {
  applyInput,
  blankWarranty,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import { input } from './support/library.ts';

/** 返してよいのは、国内の番号の `tel:` か、見えている文字と同じ https の URL だけ */
function expectHonest(text: string) {
  const href = contactHref(text);
  if (href === undefined) return;
  const seen = text.trim();
  if (href.startsWith('tel:')) {
    expect(href).toMatch(/^tel:0\d{9,10}$/);
    expect(href).not.toMatch(/^tel:0(0|10)/);
    expect(seen).toMatch(/^[0-9-]+$/);
    expect(href).toBe(`tel:${seen.replaceAll('-', '')}`);
    return;
  }
  expect(href.startsWith('https://')).toBe(true);
  expect([seen, `${seen}/`]).toContain(href);
  expect(isLinkUrl(href)).toBe(true);
  const url = new URL(href);
  expect([url.href, url.username, url.password]).toEqual([href, '', '']);
}

const piecesOf = (...pieces: string[]) =>
  fc.array(fc.constantFrom(...pieces), { maxLength: 16 }).map((found) => found.join(''));

const URL_LIKE = piecesOf(
  ...['https', 'http', 'HTTPS', 'javascript', 'data', 'tel', ':', '/', '//', '\\', '@', '.', '..'],
  ...['?', '#', '%', '%2e', '%2F', '%00', '[', ']', '::', '0x7f', '127', '1', '443', '80', 'a'],
  ...['A', 'example', 'com', 'xn--', 'а', '。', '．', '／', '：', '\u00ad', '\u200b', '\u202e'],
  ...['\u2066', '\ufeff', '\t', '\n', '\r', ' ', '\u3000', '\0', '"', "'", '<', '>', '`', '|'],
);

const PHONE_LIKE = piecesOf(
  ...['0', '0', '0', '1', '3', '5', '9', '00', '010', '-', '-', '+', '81', '(', ')', ' ', ','],
  ...[';', '#', '*', 'p', 'w', '０', '١', 'ー', '－', '‐', '\u2212', '\n', '\u202e', '\u200b'],
);

describe('contactHref', () => {
  it('どんな文字列でも、偽りのない行き先か、押せないか', async () => {
    const any = fc.oneof(
      fc.string({ unit: 'binary', maxLength: 200 }),
      URL_LIKE,
      URL_LIKE.map((rest) => `https://${rest}`),
      fc.webUrl({ withQueryParameters: true, withFragments: true }),
      PHONE_LIKE,
      PHONE_LIKE.map((rest) => `0${rest}`),
      fc.stringMatching(/^ ?0\d{0,5}-?\d{0,5}-?\d{0,5} ?$/),
    );
    await fc.assert(
      fc.property(any, (text) => {
        expectHonest(text);
      }),
      { numRuns: 5000 },
    );
  });
});

describe('入力の往復', () => {
  const written = (max: number) =>
    fc
      .string({ unit: 'grapheme', minLength: 1, maxLength: max })
      .filter((text) => text === text.trim() && text !== '');

  it('開いてそのまま保存して、欄と知らない項目が変わらない', async () => {
    const record = fc.record({
      kind: fc.constantFrom('product' as const, 'car' as const),
      shop: written(20),
      orderNumber: written(20),
      covers: written(40),
      contact: written(40),
    });
    await fc.assert(
      fc.property(record, ({ kind, shop, orderNumber, covers, contact }) => {
        const warranty = { ...blankWarranty('maker'), term: 12 as const, covers, contact };
        const made = applyInput(
          null,
          input({ kind, shop, orderNumber, warranties: [warranty] }),
          5,
        );
        expect(made).not.toBeNull();
        if (!made) return;
        const newer = {
          ...made,
          futureField: { a: [1] },
          warranties: made.warranties.map((each) => ({ ...each, futureTerm: '残す' })),
        } as unknown as Product;
        const saved = applyInput(newer, toInput(newer), 6);
        expect(saved).toEqual({ ...newer, editedAt: 6 });
      }),
    );
  });
});
