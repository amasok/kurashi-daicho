import { expect, it } from 'vitest';
import { disposalOf } from './disposal.ts';
import { accepts, type Kind, KINDS, kindOf } from './kinds.ts';
import { date } from './test-support.ts';

it('種類がないか、知らない種類なら、製品として扱う', () => {
  expect(kindOf({})).toBe('product');
  for (const kind of ['pet', 'constructor', '__proto__', 'Person']) {
    expect(kindOf({ kind })).toBe('product');
  }
  expect(kindOf({ kind: 'person' })).toBe('person');
});

it('「人」に入れられるのは、呼び名だけ', () => {
  expect(KINDS.person.fields).toEqual(['nickname']);
  for (const field of ['note', 'documents', 'links', 'payments', 'warranties'] as const) {
    expect(accepts('person', field)).toBe(false);
  }
});

it('書類を置く所は、書類を入れられる種類にだけある', () => {
  for (const kind of Object.keys(KINDS) as Kind[]) {
    expect('documents' in KINDS[kind]).toBe(accepts(kind, 'documents'));
  }
  expect(accepts('contract', 'cancellation')).toBe(true);
  expect(accepts('contract', 'disposal')).toBe(true);
  expect(accepts('person', 'disposal')).toBe(false);
  expect(accepts('car', 'siteUrl')).toBe(true);
  expect(accepts('home', 'siteUrl')).toBe(false);
});

it('手放した日がなければ、手放した記録もないものとする', () => {
  const disposal = { how: 'sold' };
  expect(disposalOf({ disposal })).toBeUndefined();
  expect(disposalOf({ disposal, disposedOn: date('2026-12-01') })).toBe(disposal);
});

it('メンテは車と家、車両情報は車だけに入れられる', () => {
  const kindsWith = (field: 'care' | 'vehicle') =>
    (Object.keys(KINDS) as Kind[]).filter((kind) => accepts(kind, field));
  expect(kindsWith('care')).toEqual(['car', 'home']);
  expect(kindsWith('vehicle')).toEqual(['car']);
});

it('設置場所は、製品だけに入れられる', () => {
  expect((Object.keys(KINDS) as Kind[]).filter((kind) => accepts(kind, 'place'))).toEqual([
    'product',
  ]);
});
