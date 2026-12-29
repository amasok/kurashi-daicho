// 資産の記録が、数の上限まで埋まっても 31 KiB に収まること (docs/assets.md の「大きさ」)。値は架空のもの
import { expect, it } from 'vitest';
import { addedByAgent } from './agent-mark.ts';
import { addMonths } from './calendar-date.ts';
import {
  MAX_LIVE_RECORD_BYTES,
  MAX_LOTS,
  MAX_PROFILE_LENGTH,
  MAX_QUOTES,
  parseProduct,
  type Product,
} from './product.ts';
import { sealedBytes } from './record-input.ts';
import { careIdOf, date, file, id } from './test-support.ts';

const listOf = <T>(length: number, make: (index: number) => T): T[] =>
  Array.from({ length }, (_, index) => make(index));
const on = date('2026-12-28');

const full: Product = {
  ...{ format: 1, kind: 'asset', name: '長'.repeat(20), nickname: '長'.repeat(10) },
  ...{ note: '長'.repeat(300), warranties: [], editedAt: 1_790_000_000_000 },
  picture: { documentId: id(1), thumbnail: 'A'.repeat(5462) },
  documents: listOf(10, (index) => ({
    ...{ id: id(index), type: 'other', name: '長'.repeat(8) },
    files: [{ ...file, id: id(index), size: 1_234_567 }],
  })),
  links: listOf(4, (index) => ({
    ...{ id: id(index), type: 'other', name: '長'.repeat(10) },
    url: `https://example.com/${'a'.repeat(80)}`,
  })),
  asset: {
    ...{ type: 'gold', code: '0000', sector: '長'.repeat(10), region: '長'.repeat(10) },
    ...{ purity: '99.99%', profile: { text: '長'.repeat(MAX_PROFILE_LENGTH), on } },
  },
  lots: listOf(MAX_LOTS, (index) => ({
    ...{ id: careIdOf(index), holder: '長'.repeat(6), account: '長'.repeat(10) },
    ...{ quantity: 1000, weight: 1000, cost: 12_345.6789, boughtOn: on, shop: '長'.repeat(10) },
    split: {
      ...{ on, shop: '長'.repeat(10), fee: 165_000 },
      ...{ weight: 1000, quantity: 1000, into: 1000 },
    },
  })),
  quotes: listOf(MAX_QUOTES, (index) => ({
    ...{ on: addMonths(on, -index), price: 123_456.7891, checkedAt: 1_790_000_000_000 },
  })),
};

it('持ち分がすべて精錬分割したもので、値段がいっぱいで、どれも確かめていなくても収まる', () => {
  const marked = addedByAgent(full, 'お手伝い', 1_790_000_000_000);
  expect(parseProduct(JSON.stringify(marked)).status).toBe('editable');
  expect(sealedBytes(marked)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
});

it('名前・口座・店が、どれも上限の 40 文字でも、写真と書類がなければ収まる', () => {
  const long = '長'.repeat(40);
  const lots = (full.lots ?? []).map((lot) => ({
    ...{ ...lot, holder: long, account: long, shop: long },
    ...(lot.split && { split: { ...lot.split, shop: long } }),
  }));
  const { picture, ...plain } = full;
  expect(picture).toBeDefined();
  const size = sealedBytes({ ...plain, lots, documents: [] });
  expect(size).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
});
