import { describe, expect, it } from 'vitest';
import { group, regroup, ungroup } from '../src/contexts/library/ui/number-text.ts';

describe('3 桁ごとのカンマ', () => {
  it.each([
    ['', '', ''],
    ['0', '0', '0'],
    ['999', '999', '999'],
    ['1234567', '1,234,567', '1234567'],
    ['123456', '123,456', '123456'],
    ['1234.', '1,234.', '1234.'],
    ['1234.5678', '1,234.5678', '1234.5678'],
    ['１２３４．５', '1,234.5', '1234.5'],
    ['12,34,5', '12,345', '12345'],
    ['1，234', '1,234', '1234'],
    ['¥1,234円', '¥1,234円', '¥1234円'],
    ['￥ 1234 円', '￥ 1,234 円', '￥ 1234 円'],
    ['12000km', '12,000km', '12000km'],
  ])('「%s」は「%s」と出し、「%s」を渡す', (text, shown, value) => {
    expect(group(text)).toBe(shown);
    expect(ungroup(text)).toBe(value);
    expect(group(value)).toBe(shown);
    expect(ungroup(shown)).toBe(value);
  });

  it.each([
    '架空',
    '-1234',
    '1234x5',
    '1,2x34',
    '1.234,50',
    '1.2.3',
    '2026-12-30',
    ',',
    '.5',
    '•••円',
  ])('数でない「%s」は、そのまま残す', (text) => {
    expect(group(text)).toBe(text);
    expect(ungroup(text)).toBe(text);
  });

  it('とても長いものを貼り付けても、止まらない', () => {
    const digits = '1'.repeat(300_000);
    expect(ungroup(group(digits))).toBe(digits);
    expect(group(`${digits}x5`)).toBe(`${digits}x5`);
  });
});

describe('打った後の欄', () => {
  /** `|` をカーソルとして読み書きする */
  const enter = (shown: string, typed: string, how?: string) => {
    const caret = typed.indexOf('|');
    const next = regroup({ text: typed.replace('|', ''), caret, ...(how && { how }) }, shown);
    return `${next.text.slice(0, next.caret)}|${next.text.slice(next.caret)}`;
  };

  it.each([
    ['末尾に足す', '123', '1234|', 'insertText', '1,234|'],
    ['途中に足す', '1,234', '1,29|34', 'insertText', '12,9|34'],
    ['先頭に足す', '1,234', '9|1,234', 'insertText', '9|1,234'],
    ['途中を消す', '1,234,567', '1,2|4,567', 'deleteContentBackward', '12|4,567'],
    ['カンマの後ろで Backspace', '1,234,567', '1,234|567', 'deleteContentBackward', '123|,567'],
    ['カンマの前で Delete', '1,234,567', '1,234|567', 'deleteContentForward', '123,4|67'],
    ['カンマだけを切り取る', '1,234', '1|234', 'deleteByCut', '1|,234'],
    ['消し方が分からない', '1,234', '1|234', undefined, '|234'],
    ['小数点を足す', '1,234', '1,234.|', 'insertText', '1,234.|'],
    ['小数の中を消す', '1,234.56', '1,234.|6', 'deleteContentBackward', '1,234.|6'],
    ['ずれたものを貼り付ける', '', '¥12,34円|', 'insertFromPaste', '¥1,234円|'],
    ['カンマのないものに貼り替える', '1,234', '1234|', 'insertFromPaste', '1,234|'],
    ['数でないもののカンマを消す', '1,2x3', '1|2x3', 'deleteContentBackward', '1|2x3'],
  ])('%s', (_name, shown, typed, how, expected) => {
    expect(enter(shown, typed, how)).toBe(expected);
  });
});
