// 復元用の単語を断る決まりを壊しにいく (docs/assets.md の「暗号資産」)。単語の並びは架空のもの
import { MAX_NOTE_LENGTH } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { updateProductArgumentsSchema } from './index.ts';

const accepted = (note: string) =>
  updateProductArgumentsSchema.safeParse({
    id: '00000000-0000-4000-8000-000000000001',
    version: 1,
    note,
  }).success;

const WORDS = 'maple river candle orbit velvet harbor pencil lantern meadow copper window'.split(
  ' ',
);

describe('復元用の単語', () => {
  it('道具の形は、ふつうのメモを受け取る', () => {
    expect(accepted('フィルターは月に 1 回洗う')).toBe(true);
  });

  it.each([
    ['全角の空白', '\u3000'],
    ['読点', '、'],
    ['ハイフン', ' - '],
    ['改行とタブ', '\n\t'],
  ])('区切りが %s でも断る', (_, separator) => {
    expect(accepted([...WORDS, 'saddle'].join(separator))).toBe(false);
  });

  it.each([
    ['短い語の繰り返し', 'abc '.repeat(MAX_NOTE_LENGTH).slice(0, MAX_NOTE_LENGTH)],
    [
      '11 語と長い語の繰り返し',
      `${'abc '.repeat(11)}abcdefghi `.repeat(40).slice(0, MAX_NOTE_LENGTH),
    ],
    ['長い区切り', `abc${' '.repeat(150)}`.repeat(20).slice(0, MAX_NOTE_LENGTH)],
    ['区切りのあとの記号', `abc${' .'.repeat(990)}!`],
    ['英字の続き', 'a'.repeat(MAX_NOTE_LENGTH)],
  ])('上限の長さの文でも、遅くならない (%s)', (_, note) => {
    const from = Date.now();
    for (let turn = 0; turn < 20; turn += 1) accepted(note);
    expect(Date.now() - from).toBeLessThan(1000);
  });
});
