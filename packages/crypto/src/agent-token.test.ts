import { describe, expect, it } from 'vitest';
import { formatAgentToken, parseAgentToken } from './agent-token.ts';
import { deriveAgentTokenLookup } from './derive.ts';
import { type AccountKey, type AgentToken, generateAgentToken } from './secrets.ts';
import { sequence, toHex } from './test-support.ts';

describe('エージェントのトークン', () => {
  // 期待する値は、別の実装 (Python の base64 と hmac、Node.js の OpenSSL) で計算した。
  // 変わったら、つないでいるエージェントがすべて使えなくなる
  it('貼る文字列の形が変わらない', () => {
    expect(formatAgentToken(sequence(32) as AgentToken)).toBe(
      'trs_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8',
    );
    // + と / は、URL やヘッダで困らない文字にする
    expect(formatAgentToken(new Uint8Array(32).fill(0xfb) as AgentToken)).toBe(
      'trs_-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_s',
    );
  });

  it('探すための値が既知の値になる', async () => {
    expect(toHex(await deriveAgentTokenLookup(sequence(32) as AgentToken))).toBe(
      'c62827f91f55ea9d17f8e0179e01d69d237d6d2e253ee24735645eaa38d8853d',
    );
  });

  it('毎回違う 32 バイトで、文字列は 47 文字', () => {
    const tokens = Array.from({ length: 20 }, () => formatAgentToken(generateAgentToken()));
    expect(new Set(tokens).size).toBe(20);
    for (const token of tokens) expect(token).toMatch(/^trs_[A-Za-z0-9_-]{43}$/);
  });

  it.each([0, 16, 31, 33])('%i バイトは文字列にしない', (length) => {
    expect(() => formatAgentToken(sequence(length) as AgentToken)).toThrow('invalid-input');
  });

  it('作った文字列を、元のバイト列に戻す', () => {
    for (const token of [sequence(32), new Uint8Array(32).fill(0xfb), generateAgentToken()]) {
      expect(parseAgentToken(formatAgentToken(token as AgentToken))).toEqual(token);
    }
  });

  it('形の違う文字列は読まない。同じバイト列になる、別の書き方も断る', () => {
    const text = formatAgentToken(sequence(32) as AgentToken);
    for (const wrong of [
      ...['', 'trs_', text.slice(4), text.slice(0, -1), `${text}A`, `${text}=`, ` ${text}`],
      ...[`${text}\n`, text.toUpperCase(), `${text.slice(0, -1)}9`, text.replace('A', '+')],
    ]) {
      expect([wrong, parseAgentToken(wrong)]).toEqual([wrong, undefined]);
    }
  });

  it('ほかの種類の鍵は、型で断る', () => {
    const misuse = (accountKey: AccountKey) => [
      // @ts-expect-error AK を、人に見せる文字列にはできない
      formatAgentToken(accountKey),
      // @ts-expect-error AK から、探すための値は導けない
      deriveAgentTokenLookup(accountKey),
    ];
    expect(misuse).toBeTypeOf('function');
  });
});
