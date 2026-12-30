// 復元用の単語を断る決まりを壊しにいく (docs/assets.md の「暗号資産」)。単語の並びは架空のもの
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
  // どれも、BIP39 の英語の単語の一覧に入っている
  it.each(['that', 'this', 'you', 'have', 'also', 'when', 'into'])(
    '単語の一覧にある %s が混ざる 12 語も断る',
    (word) => {
      const words = [...WORDS.slice(0, 6), word, ...WORDS.slice(6)];
      expect(words).toHaveLength(12);
      expect(accepted(words.join(' '))).toBe(false);
    },
  );
});
