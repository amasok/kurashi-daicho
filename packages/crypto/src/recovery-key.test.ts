import { describe, expect, it } from 'vitest';
import {
  formatRecoveryKey,
  generateRecoveryKey,
  matchesRecoveryKeyEnding,
  parseRecoveryKey,
} from './recovery-key.ts';
import type { RecoveryKey } from './secrets.ts';
import { sequence, toHex } from './test-support.ts';

const recoveryKey = sequence(16) as RecoveryKey;
const text = '0002-FMXM-HP0K-8TKT-9F8K-6W2K-M4FR-66AA';

describe('表示', () => {
  // 期待する値は、別の実装 (Python) で計算した
  it.each([
    [sequence(16), text],
    [new Uint8Array(16), '0000-0000-0000-0000-0000-0000-0000-3MW0'],
    [new Uint8Array(16).fill(0xff), 'HKMH-R6M5-7KYA-19YF-MW0A-FMAH-98M8-A8AE'],
  ])('既知の値になり、読むと元に戻る', async (bytes, expected) => {
    expect(await formatRecoveryKey(bytes as RecoveryKey)).toBe(expected);
    expect(toHex(await parseRecoveryKey(expected))).toBe(toHex(bytes));
  });

  it('呼んだ直後に元のバッファを消しても、読める文字列になる', async () => {
    const erased = sequence(16) as RecoveryKey;
    const formatting = formatRecoveryKey(erased);
    erased.fill(0);
    expect(await formatting).toBe(text);
  });

  it('作るたびに違い、4 文字ずつ 8 つに区切って、読むと元に戻る', async () => {
    const texts = new Set<string>();
    for (let count = 0; count < 100; count++) {
      const generated = generateRecoveryKey();
      expect(generated).toHaveLength(16);
      const formatted = await formatRecoveryKey(generated);
      expect(formatted).toMatch(/^[0-9AEFHKMPRTVWXY]{4}(-[0-9AEFHKMPRTVWXY]{4}){7}$/);
      expect(toHex(await parseRecoveryKey(formatted))).toBe(toHex(generated));
      texts.add(formatted);
    }
    expect(texts.size).toBe(100);
  });
});

describe('読む', () => {
  it.each([
    ['小文字', text.toLowerCase()],
    ['区切りなし', text.replaceAll('-', '')],
    ['空白と改行', ` ${text.replaceAll('-', ' \n')}\t`],
    ['全角の空白', text.replaceAll('-', '\u3000')],
    ['長音とダッシュ', text.replace('-', 'ー').replace('-', '–').replace('-', '−')],
    ['全角', text.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))],
    ['0 と 6 の読み間違え', text.replaceAll('0', 'O').replaceAll('6', 'g')],
    ['2・8・M の読み間違え', text.replaceAll('2', 'z').replaceAll('8', 'B').replaceAll('M', 'n')],
  ])('%s を吸収する', async (_, input) => {
    expect(toHex(await parseRecoveryKey(input))).toBe(toHex(recoveryKey));
  });

  it('1・5・0 の読み間違えを吸収する', async () => {
    const other = 'HKMH-R6M5-7KYA-19YF-MW0A-FMAH-98M8-A8AE';
    for (const one of ['I', 'l']) {
      for (const zero of ['O', 'Q', 'D']) {
        const input = other.replace('1', one).replace('5', 's').replace('0', zero);
        expect(toHex(await parseRecoveryKey(input))).toBe('ff'.repeat(16));
      }
    }
  });

  it('U は V として読む', async () => {
    // 1 を 16 個並べた鍵。V を含む
    const withV = '0156-PR7W-VMXA-MP23-R4HF-505F-EE72-5390';
    for (const u of ['U', 'u']) {
      expect(toHex(await parseRecoveryKey(withV.replace('V', u)))).toBe('01'.repeat(16));
    }
  });

  it('1 文字の打ち間違いと、隣どうしの入れ替えを断る', async () => {
    const plain = text.replaceAll('-', '');
    for (let index = 0; index < plain.length; index++) {
      const wrong = plain[index] === '7' ? '4' : '7';
      const typo = plain.slice(0, index) + wrong + plain.slice(index + 1);
      await expect(parseRecoveryKey(typo)).rejects.toThrow('invalid-recovery-key');
      const next = plain.charAt(index + 1);
      if (next === '' || next === plain[index]) continue;
      const swapped = plain.slice(0, index) + next + plain.charAt(index) + plain.slice(index + 2);
      await expect(parseRecoveryKey(swapped)).rejects.toThrow('invalid-recovery-key');
    }
  });

  it.each([
    ['空', ''],
    ['1 文字足りない', text.slice(0, -1)],
    ['1 文字多い', `${text}0`],
    ['使わない文字', text.replace('X', 'C')],
    ['記号', text.replace('X', '*')],
    ['144 ビットを超える値', 'Y'.repeat(32)],
  ])('%s を断る', async (_, input) => {
    await expect(parseRecoveryKey(input)).rejects.toThrow('invalid-recovery-key');
  });

  it('下の 144 ビットが同じでも、上にあふれた値を断る', async () => {
    // text の値に 2^144 を足したもの
    await expect(parseRecoveryKey('HKMP6YHWX801A5K82991VFH51H52VP1F')).rejects.toThrow(
      'invalid-recovery-key',
    );
  });
});

describe('最後の 4 文字の確認', () => {
  it.each(['66AA', '66aa', ' gG-aa ', '６６ＡＡ'])('%s で通る', async (input) => {
    expect(await matchesRecoveryKeyEnding(recoveryKey, input)).toBe(true);
  });

  it.each(['', '6AA', '66AE', 'M4FR', '066AA', text])('%j では通らない', async (input) => {
    expect(await matchesRecoveryKeyEnding(recoveryKey, input)).toBe(false);
  });
});
