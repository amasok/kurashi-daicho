import { describe, expect, it } from 'vitest';
import { filesInUse, parseProduct } from './product.ts';
import { document, file, id, product, warranty, without } from './test-support.ts';

const parse = (value: unknown) => parseProduct(JSON.stringify(value));

describe('記録を読む', () => {
  it('任意の項目があってもなくても読める', () => {
    const full = { ...product, deletedAt: 2000, documents: [{ ...document, deletedAt: 1500 }] };
    expect(parse(full)).toEqual({ status: 'editable', product: full });
    const minimal = {
      ...without(product, 'maker', 'model', 'purchasedOn'),
      warranties: [],
      documents: [],
    };
    expect(parse(minimal)).toEqual({ status: 'editable', product: minimal });
  });

  it('知らない項目を、どの深さでも残す', () => {
    const extended = {
      ...product,
      repairs: [{ on: '2026-05-01' }],
      warranties: [{ ...warranty, shop: 'ほしぞら商店' }],
      documents: [{ ...document, language: 'ja', files: [{ ...file, rotation: 90 }] }],
    };
    const parsed = parse(extended);
    expect(parsed).toEqual({ status: 'editable', product: extended });
    // 直して書き戻しても残る
    if (parsed.status !== 'editable') throw new Error('読めない');
    expect(parse({ ...parsed.product, name: '新しい名前' })).toEqual({
      status: 'editable',
      product: { ...extended, name: '新しい名前' },
    });
  });

  it('知らない format は、読むだけにする', () => {
    const newer = { ...product, format: 2 };
    expect(parse(newer)).toEqual({ status: 'newer', product: newer });
    expect(parse({ format: 2, title: '形が違う' })).toEqual({
      status: 'newer',
      product: undefined,
    });
  });

  it.each(['', '{', 'null', '[]', '"text"', '1'])('JSON の %j を断る', (json) => {
    expect(parseProduct(json)).toEqual({ status: 'invalid' });
  });

  const text = 'あ'.repeat(101);
  it.each<[string, object]>([
    ['format がない', { format: undefined }],
    ['format が 0', { format: 0 }],
    ['format が文字列', { format: '1' }],
    ['format が整数でない', { format: 1.5 }],
    ['名前がない', { name: undefined }],
    ['名前が空', { name: '' }],
    ['名前が空白だけ', { name: ' 　' }],
    ['名前が長い', { name: text }],
    ['名前が文字列でない', { name: ['a'] }],
    ['名前が壊れた文字列', { name: '\ud800' }],
    ['メーカーが null', { maker: null }],
    ['メーカーが長い', { maker: text }],
    ['型番が長い', { model: text }],
    ['購入日が暦にない', { purchasedOn: '2026-02-30' }],
    ['購入日に時刻がある', { purchasedOn: '2026-03-14T00:00' }],
    ['編集の日時がない', { editedAt: undefined }],
    ['編集の日時が負の数', { editedAt: -1 }],
    ['編集の日時が日付にならない', { editedAt: 1e16 }],
    ['消した日時が文字列', { deletedAt: '2000' }],
    ['保証が並びでない', { warranties: { 0: warranty } }],
    ['保証が null', { warranties: [null] }],
    ['保証の ID が重なる', { warranties: [warranty, { ...warranty, months: 6 }] }],
    ['保証の種類を知らない', { warranties: [{ ...warranty, type: 'shop' }] }],
    ['保証の終わりがない', { warranties: [{ id: id(1), type: 'maker' }] }],
    ['保証の終わりが 2 つある', { warranties: [{ ...warranty, endsOn: '2027-01-01' }] }],
    ['保証が 0 か月', { warranties: [{ ...warranty, months: 0 }] }],
    ['保証が長すぎる', { warranties: [{ ...warranty, months: 1201 }] }],
    ['保証の始まりが暦にない', { warranties: [{ ...warranty, startsOn: '2026-13-01' }] }],
    ['書類がない', { documents: undefined }],
    ['書類の ID が重なる', { documents: [document, document] }],
    ['書類の種類を知らない', { documents: [{ ...document, type: 'script' }] }],
    ['書類の種類が並び', { documents: [{ ...document, type: ['manual'] }] }],
    ['書類の名前が長い', { documents: [{ ...document, name: text }] }],
    ['ファイルの ID が重なる', { documents: [{ ...document, files: [file, file] }] }],
    [
      'ファイルの ID が道筋になる',
      { documents: [{ ...document, files: [{ ...file, id: '../x' }] }] },
    ],
    ['ファイルの鍵が短い', { documents: [{ ...document, files: [{ ...file, key: 'AAAA' }] }] }],
    [
      'ファイルの鍵の余ったビットが 0 でない',
      { documents: [{ ...document, files: [{ ...file, key: `${'A'.repeat(42)}B` }] }] },
    ],
    ['形式が HTML', { documents: [{ ...document, files: [{ ...file, type: 'html' }] }] }],
    ['ファイルが空', { documents: [{ ...document, files: [{ ...file, size: 0 }] }] }],
    ['ファイルが大きい', { documents: [{ ...document, files: [{ ...file, size: 30_000_001 }] }] }],
    ['ページがない', { documents: [{ ...document, files: [{ ...file, pages: 0 }] }] }],
  ])('%s 記録を断る', (_name, change) => {
    expect(parse({ ...product, ...change })).toEqual({ status: 'invalid' });
  });

  it('深すぎる入れ子を、あふれずに断る', () => {
    const json = JSON.stringify(product).replace(
      /}$/,
      `,"x":${'['.repeat(10_000)}${']'.repeat(10_000)}}`,
    );
    expect(parseProduct(json)).toEqual({ status: 'invalid' });
  });

  it('__proto__ という名前の項目は、ただの知らない項目になる', () => {
    const json = JSON.stringify(product).replace(/}$/, ',"__proto__":{"deletedAt":1}}');
    const parsed = parseProduct(json);
    if (parsed.status !== 'editable') throw new Error('読めない');
    expect(parsed.product.deletedAt).toBeUndefined();
    expect(JSON.stringify({ ...parsed.product })).toContain('"__proto__"');
  });
});

it('使っているファイルに、消した書類の分を入れない', () => {
  const removed = { ...document, id: id(22), files: [{ ...file, id: id(32) }], deletedAt: 1 };
  expect(filesInUse({ ...product, documents: [removed, document] })).toEqual([file]);
});

it('2 つの書類が同じファイルを指していても、1 つと数える', () => {
  const copy = { ...document, id: id(22) };
  expect(filesInUse({ ...product, documents: [document, copy] })).toEqual([file]);
});
