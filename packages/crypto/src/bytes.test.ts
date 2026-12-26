import { describe, expect, it } from 'vitest';
import { encodeFields, equalInConstantTime, uint32, utf8 } from './bytes.ts';
import { sequence, toHex } from './test-support.ts';

describe('encodeFields', () => {
  it('項目の切れ目を動かすと、別のバイト列になる', () => {
    const encodings = [
      encodeFields(utf8('ab'), utf8('c')),
      encodeFields(utf8('a'), utf8('bc')),
      encodeFields(utf8('abc')),
      encodeFields(utf8('abc'), new Uint8Array(0)),
    ].map(toHex);
    expect(new Set(encodings).size).toBe(encodings.length);
  });

  it('長さはバイト数で、4 バイトのビッグエンディアン', () => {
    expect(toHex(encodeFields(utf8('あ')))).toBe('00000003e38182');
  });
});

describe('utf8', () => {
  it.each(['', '\ud800', 'a\udc00'])('空と、壊れた文字列 %j を断る', (text) => {
    expect(() => utf8(text)).toThrow('invalid-input');
  });
});

describe('uint32', () => {
  it.each([-1, 1.5, Number.NaN, 2 ** 32])('%s を断る', (value) => {
    expect(() => uint32(value)).toThrow('invalid-input');
  });
});

describe('equalInConstantTime', () => {
  it('どの位置の違いも、長さの違いも見つける', () => {
    const bytes = sequence(32);
    expect(equalInConstantTime(bytes, sequence(32))).toBe(true);
    for (let index = 0; index < bytes.length; index++) {
      expect(equalInConstantTime(bytes, bytes.with(index, 0xff))).toBe(false);
    }
    expect(equalInConstantTime(bytes, sequence(31))).toBe(false);
    expect(equalInConstantTime(sequence(31), bytes)).toBe(false);
  });
});
