// 公開済みの v0.1.0 が、設置場所の入った製品と、解約済みの契約を扱えること
import { expect, it } from 'vitest';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { date, product } from './test-support.ts';

const contract: Product = { ...product, kind: 'contract' };
const ended: Product = {
  ...contract,
  disposedOn: date('2026-03-14'),
  disposal: { note: '架空の回線へ乗り換え' },
};
const placed: Product = { ...product, place: '2 階の寝室' };

function previous(from: Product) {
  const read = parsePrevious(JSON.stringify(from));
  if (read.status !== 'editable') throw new Error('v0.1.0 で読めない');
  return read.product;
}

it('v0.1.0 で直しても、設置場所が残る', () => {
  const edited = { ...previous(placed), name: '新しい名前', note: '足した', editedAt: 2000 };
  expect(parsePrevious(JSON.stringify(edited)).status).toBe('editable');
  expect(parseProduct(JSON.stringify(edited))).toEqual({
    status: 'editable',
    product: { ...placed, name: '新しい名前', note: '足した', editedAt: 2000 },
  });
});

it('v0.1.0 の直しと、いまの画面で入れた設置場所が、どちらも残る', () => {
  const theirs = parseProduct(
    JSON.stringify({ ...previous(product), name: '相手', editedAt: 3000 }),
  );
  if (theirs.status !== 'editable') throw new Error(theirs.status);
  expect(mergeProducts({ base: product, mine: placed, theirs: theirs.product })).toEqual({
    status: 'merged',
    product: { ...placed, name: '相手', editedAt: 3000 },
  });
});

it('v0.1.0 で直しても、解約した日とメモが残る', () => {
  const edited = { ...previous(ended), nickname: '前の回線', editedAt: 2000 };
  expect(parsePrevious(JSON.stringify(edited)).status).toBe('editable');
  expect(parseProduct(JSON.stringify(edited))).toEqual({
    status: 'editable',
    product: { ...ended, nickname: '前の回線', editedAt: 2000 },
  });
});

it('v0.1.0 の直しと、いまの画面で付けた解約が、どちらも残る', () => {
  const theirs = { ...previous(contract), name: '相手', editedAt: 3000 };
  expect(mergeProducts({ base: contract, mine: ended, theirs })).toEqual({
    status: 'merged',
    product: { ...ended, name: '相手', editedAt: 3000 },
  });
});
