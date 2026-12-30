import { MAX_FILES } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { accepts, bytes, ID, ids, OTHER, without } from '../test-support.ts';
import {
  ENCRYPTED_CHUNK_BYTES,
  fetchManualRequestSchema,
  fileRefusalResponseSchema,
  listProductsQuerySchema,
  listProductsResponseSchema,
  MAX_ENCRYPTED_FILE_BYTES,
  MAX_RECORD_BYTES,
  moveProductRequestSchema,
  moveProductResponseSchema,
  productStateSchema,
  putProductRequestSchema,
  registerFileRequestSchema,
} from './index.ts';

const record = bytes(100);
const put = {
  generation: 1,
  writeId: ID,
  baseVersion: 0,
  keyVersion: 1,
  record,
  fileIds: [],
  deleted: false,
};
const daily = { repeat: 'daily', time: '08:00', from: 0, again: 0, to: 'all' };

describe('変更の番号', () => {
  it.each([
    [undefined, 0],
    ['0', 0],
    ['12', 12],
    ['999999999999999', 999_999_999_999_999],
  ])('%s から受け取る', (after, expected) => {
    expect(listProductsQuerySchema.parse(after === undefined ? {} : { after }).after).toBe(
      expected,
    );
  });

  // 数として読めてしまう書き方を通すと、受け取っていない変更を飛ばす
  it.each(['', '-1', '01', '1.5', '1e3', '0x10', ' 1', '1 ', '1000000000000000'])(
    '%j は断る',
    (after) => {
      expect(accepts(listProductsQuerySchema, { after })).toBe(false);
    },
  );

  it('移した先は、1 と書いたときだけ頼める', () => {
    expect(listProductsQuerySchema.parse({ moves: '1' })).toEqual({ after: 0, moves: '1' });
    for (const moves of ['0', 'true', '']) {
      expect(accepts(listProductsQuerySchema, { moves })).toBe(false);
    }
  });
});

describe('記録を書く', () => {
  const accepted = (change: object) => accepts(putProductRequestSchema, { ...put, ...change });

  it('暗号文は、中身が 1 バイトから、全体で 32 KiB まで', () => {
    expect(accepted({ record: bytes(29) })).toBe(false);
    expect(accepted({ record: bytes(30) })).toBe(true);
    expect(accepted({ record: bytes(MAX_RECORD_BYTES) })).toBe(true);
    expect(accepted({ record: bytes(MAX_RECORD_BYTES + 1) })).toBe(false);
  });

  it('知らない形式の版の暗号文と、暗号化していない記録は断る', () => {
    expect(accepted({ record: bytes(100, 2) })).toBe(false);
    expect(accepted({ record: JSON.stringify({ name: '架空の製品' }) })).toBe(false);
    expect(accepted({ record: null })).toBe(false);
  });

  it('新しく足すときの版は 0。それより小さい版と、版のない鍵は断る', () => {
    expect(accepted({ baseVersion: 0 })).toBe(true);
    expect(accepted({ baseVersion: -1 })).toBe(false);
    expect(accepted({ baseVersion: 0.5 })).toBe(false);
    expect(accepted({ keyVersion: 0 })).toBe(false);
    expect(accepted({ generation: 0 })).toBe(false);
  });

  it('ファイルは、重ならずに上限まで', () => {
    expect(accepted({ fileIds: ids(MAX_FILES) })).toBe(true);
    expect(accepted({ fileIds: ids(MAX_FILES + 1) })).toBe(false);
    expect(accepted({ fileIds: [ID, ID] })).toBe(false);
  });

  // 並びから外れたファイルは 30 日後に消えるので、書き忘れを「ない」と読まない
  it.each(['fileIds', 'deleted', 'baseVersion', 'generation'] as const)(
    '%s を書き忘れたら、決めた値で埋めずに断る',
    (name) => {
      expect(accepts(putProductRequestSchema, without(put, name))).toBe(false);
    },
  );

  it('合図がなければ、ないまま渡す。null や、使えない決まりは断る', () => {
    expect(putProductRequestSchema.parse(put)).not.toHaveProperty('signal');
    expect(accepted({ signal: daily })).toBe(true);
    expect(accepted({ signal: null })).toBe(false);
    expect(accepted({ signal: { ...daily, repeat: 'yearly' } })).toBe(false);
  });

  it('知らない項目は断る。暗号化していない中身を送らせない', () => {
    expect(accepted({ name: '架空の製品' })).toBe(false);
  });
});

describe('記録を受け取る', () => {
  const state = { id: ID, version: 1, change: 1, changedAt: 1 };
  const kept = { ...state, keyVersion: 1, record, deletedAt: null };

  it('記録のあるものと、完全に消した印を分ける', () => {
    expect(productStateSchema.parse({ ...state, record: null })).toEqual({
      ...state,
      record: null,
    });
    expect(productStateSchema.parse(kept)).toEqual(kept);
  });

  // 完全に消した印と読むと、端末の控えを消す
  it('壊れた記録を、完全に消した印とは読まない', () => {
    for (const broken of [
      without(kept, 'record'),
      without(kept, 'deletedAt'),
      without(kept, 'keyVersion'),
      { ...kept, record: '' },
      { ...kept, record: bytes(100, 2) },
    ]) {
      expect(accepts(productStateSchema, broken)).toBe(false);
    }
  });

  it('移した先は、保管庫と製品の両方がそろったものだけ', () => {
    const moved = (movedTo: object) => ({ ...state, record: null, movedTo });
    expect(accepts(productStateSchema, moved({ vaultId: ID, productId: OTHER }))).toBe(true);
    expect(accepts(productStateSchema, moved({ vaultId: ID }))).toBe(false);
  });

  it('1 つでも読めなければ、応答ごと断る。続きがあるかも、書き忘れとは分ける', () => {
    const page = { generation: 1, products: [kept], more: false };
    expect(accepts(listProductsResponseSchema, page)).toBe(true);
    expect(accepts(listProductsResponseSchema, without(page, 'more'))).toBe(false);
    expect(
      accepts(listProductsResponseSchema, { ...page, products: [kept, { ...kept, version: 0 }] }),
    ).toBe(false);
  });
});

describe('移す', () => {
  const move = {
    generation: 1,
    version: 1,
    to: { vaultId: ID, productId: OTHER, keyVersion: 1, record },
    event: null,
  };

  // 知らせを付け忘れて、共有の保管庫から黙って移さないように
  it('知らせないなら null と書く。書き忘れとは分ける', () => {
    expect(accepts(moveProductRequestSchema, move)).toBe(true);
    expect(accepts(moveProductRequestSchema, without(move, 'event'))).toBe(false);
    const event = (length: number) => ({
      ...move,
      event: { id: ID, keyVersion: 1, content: bytes(length) },
    });
    expect(accepts(moveProductRequestSchema, event(29 + 512))).toBe(true);
    expect(accepts(moveProductRequestSchema, event(29 + 513))).toBe(false);
  });

  it('「もう移してあった」は、はっきり true のときだけ', () => {
    expect(accepts(moveProductResponseSchema, { alreadyMoved: true })).toBe(true);
    expect(accepts(moveProductResponseSchema, { alreadyMoved: false })).toBe(false);
    expect(accepts(moveProductResponseSchema, {})).toBe(false);
  });
});

describe('ファイル', () => {
  it.each([
    ['中身が空', 29, false],
    ['いちばん小さい', 30, true],
    ['断片 1 つにちょうど入る', ENCRYPTED_CHUNK_BYTES, true],
    ['2 つ目の断片の中身が空', ENCRYPTED_CHUNK_BYTES + 29, false],
    ['2 つ目の断片が、いちばん小さい', ENCRYPTED_CHUNK_BYTES + 30, true],
    ['上限', MAX_ENCRYPTED_FILE_BYTES, true],
    ['上限を超える', MAX_ENCRYPTED_FILE_BYTES + 1, false],
    ['整数でない', 100.5, false],
  ])('%s大きさ (%d バイト) は %s', (_, size, accepted) => {
    expect(accepts(registerFileRequestSchema, { id: ID, bytes: size })).toBe(accepted);
  });

  it('どのファイルのせいで断ったかが、必ず入る', () => {
    const refusal = { error: 'files_missing', fileIds: [ID] };
    expect(accepts(fileRefusalResponseSchema, refusal)).toBe(true);
    expect(accepts(fileRefusalResponseSchema, { ...refusal, fileIds: [] })).toBe(false);
  });

  it('取りに行く URL は 4096 文字まで', () => {
    expect(accepts(fetchManualRequestSchema, { url: 'a'.repeat(4096) })).toBe(true);
    expect(accepts(fetchManualRequestSchema, { url: 'a'.repeat(4097) })).toBe(false);
    expect(accepts(fetchManualRequestSchema, { url: '' })).toBe(false);
  });
});
