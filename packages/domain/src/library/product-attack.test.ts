import { describe, expect, it } from 'vitest';
import { parseProduct } from './product.ts';
import { document, file, product, warranty } from './test-support.ts';

const read = (change: Record<string, unknown>) =>
  parseProduct(JSON.stringify({ ...product, ...change })).status;
const raw = (fragment: string) => JSON.stringify(product).replace(/^\{/, `{${fragment},`);

describe('細工した記録', () => {
  it('型を取り違えた値は、どの項目でも通さない', () => {
    const values: unknown[] = [null, true, 0.5, -1, '', '1', [], ['a'], {}, { toString: 1 }];
    for (const value of values) {
      for (const name of ['format', 'name', 'maker', 'purchasedOn', 'editedAt', 'deletedAt']) {
        const status = read({ [name]: value });
        // 文字列の '1' は、名前とメーカーなら正しい値
        if (!(value === '1' && (name === 'name' || name === 'maker'))) {
          expect(status, `${name} ${JSON.stringify(value)}`).toBe('invalid');
        }
      }
      for (const name of ['warranties', 'documents']) {
        if (!(Array.isArray(value) && value.length === 0))
          expect(read({ [name]: value }), name).toBe('invalid');
        expect(read({ [name]: [value] }), name).toBe('invalid');
      }
    }
  });

  it('無限大になる大きい数と、範囲の外の数は通さない', () => {
    for (const name of ['format', 'editedAt', 'deletedAt']) {
      for (const number of ['1e400', '-1e400', '1e300']) {
        expect(parseProduct(raw('"x":1').replace(/\}$/, `,"${name}":${number}}`)).status).toBe(
          'invalid',
        );
      }
    }
    expect(read({ warranties: [{ ...warranty, months: 2 ** 53 }] })).toBe('invalid');
    expect(read({ documents: [{ ...document, files: [{ ...file, size: 1e21 }] }] })).toBe(
      'invalid',
    );
  });

  it('__proto__ は、知らない項目になるだけで、項目の代わりにも原型にもならない', () => {
    const result = parseProduct(raw('"__proto__":{"polluted":1},"constructor":{"prototype":1}'));
    expect(result.status).toBe('editable');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    if (result.status === 'editable') {
      expect(Object.getPrototypeOf(result.product)).toBe(Object.prototype);
      expect(Object.keys(result.product)).toContain('__proto__');
    }
    expect(parseProduct(`{"__proto__":${JSON.stringify(product)}}`).status).toBe('invalid');
  });

  it('とても深い入れ子でも、例外を出さずに断る', () => {
    for (const depth of [40, 10_000, 1_000_000]) {
      const nested = '['.repeat(depth) + ']'.repeat(depth);
      expect(parseProduct(raw(`"x":${nested}`)).status, String(depth)).toBe('invalid');
      expect(parseProduct(nested).status).toBe('invalid');
      expect(parseProduct(raw(`"x":${nested}`).replace('"format":1', '"format":2')).status).toBe(
        'newer',
      );
    }
  });
});
