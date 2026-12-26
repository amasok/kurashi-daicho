import { describe, expect, it } from 'vitest';
import { base64Url, idSchema, wrappedKeySchema } from './index.ts';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function encode(bytes: Uint8Array): string {
  const bits = Array.from(bytes, (byte) => byte.toString(2).padStart(8, '0')).join('');
  return (bits.match(/.{1,6}/g) ?? [])
    .map((group) => LETTERS.charAt(Number.parseInt(group.padEnd(6, '0'), 2)))
    .join('');
}

describe('base64Url', () => {
  it.each([32, 61, 64, 65, 66])('%i バイトだけを受け付ける', (length) => {
    const schema = base64Url(length);
    for (const fill of [0x00, 0x5a, 0xff]) {
      expect(schema.safeParse(encode(new Uint8Array(length).fill(fill))).success).toBe(true);
      expect(schema.safeParse(encode(new Uint8Array(length - 1).fill(fill))).success).toBe(false);
      expect(schema.safeParse(encode(new Uint8Array(length + 1).fill(fill))).success).toBe(false);
    }
  });

  it('同じバイト列の、別の書き方を断る', () => {
    const text = encode(new Uint8Array(32));
    expect(base64Url(32).safeParse(`${text.slice(0, -1)}B`).success).toBe(false);
    expect(base64Url(32).safeParse(`${text}=`).success).toBe(false);
    expect(base64Url(32).safeParse(`${text}\n`).success).toBe(false);
  });
});

it('鍵の包みは、形式の版が 1 のものだけを受け付ける', () => {
  const accepted = Array.from({ length: 256 }, (_, version) => version).filter((version) =>
    [0x00, 0xff].some((fill) => {
      const wrap = new Uint8Array(61).fill(fill);
      wrap[0] = version;
      return wrappedKeySchema.safeParse(encode(wrap)).success;
    }),
  );
  expect(accepted).toEqual([1]);
});

it('ID は、小文字の UUID だけを受け付ける', () => {
  const id = '0b8e7a52-6c1d-4f3a-9e2b-5d4c3b2a1f00';
  expect(idSchema.safeParse(id).success).toBe(true);
  expect(idSchema.safeParse(id.toUpperCase()).success).toBe(false);
  expect(idSchema.safeParse(`${id} `).success).toBe(false);
});
