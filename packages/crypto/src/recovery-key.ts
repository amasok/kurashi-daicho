import { type Bytes, concatBytes, encodeFields, randomBytes, sha256, utf8 } from './bytes.ts';
import { CryptoError } from './error.ts';
import type { RecoveryKey } from './secrets.ts';

const RANDOM_LENGTH = 16;
const CHECKSUM_LENGTH = 2;
const TOTAL_LENGTH = RANDOM_LENGTH + CHECKSUM_LENGTH;

// 23 文字あれば、144 ビットがちょうど 32 文字 (4 文字 x 8) に収まる
const ALPHABET = '0123456789AEFHKMPRTVWXY';
const BASE = BigInt(ALPHABET.length);
const TEXT_LENGTH = 32;
const GROUP_LENGTH = 4;

/** 使わない文字のうち、形の似たものがあるもの。似た文字として読む (C と J は使わず、読まない) */
const LOOKALIKES: Readonly<Record<string, string>> = {
  O: '0',
  Q: '0',
  D: '0',
  I: '1',
  L: '1',
  Z: '2',
  S: '5',
  G: '6',
  B: '8',
  N: 'M',
  U: 'V',
};

export function generateRecoveryKey(): RecoveryKey {
  return randomBytes(RANDOM_LENGTH) as RecoveryKey;
}

/** `XXXX-XXXX-…` (4 文字 x 8) の形にする */
export async function formatRecoveryKey(recoveryKey: RecoveryKey): Promise<string> {
  const text = await encode(recoveryKey);
  return Array.from({ length: TEXT_LENGTH / GROUP_LENGTH }, (_, group) =>
    text.slice(group * GROUP_LENGTH, (group + 1) * GROUP_LENGTH),
  ).join('-');
}

/** 人が打った復旧キーを読む。打ち間違いがあれば `invalid-recovery-key` で断る */
export async function parseRecoveryKey(input: string): Promise<RecoveryKey> {
  const text = normalize(input);
  if (text.length !== TEXT_LENGTH) throw new CryptoError('invalid-recovery-key');
  const bytes = decode(text);
  const recoveryKey = bytes.slice(0, RANDOM_LENGTH) as RecoveryKey;
  if ((await encode(recoveryKey)) !== text) throw new CryptoError('invalid-recovery-key');
  return recoveryKey;
}

/** 控えたことの確認に打ってもらう、最後の 4 文字が合っているか */
export async function matchesRecoveryKeyEnding(
  recoveryKey: RecoveryKey,
  input: string,
): Promise<boolean> {
  return normalize(input) === (await encode(recoveryKey)).slice(-GROUP_LENGTH);
}

function normalize(input: string): string {
  // NFKC で、全角の英数字と記号を半角にそろえる。横棒は、日本語の入力で混ざる長音なども除く
  return input
    .normalize('NFKC')
    .replace(/[\s\-\u2010-\u2015\u2212\u30fc]/g, '')
    .toUpperCase()
    .replace(/[A-Z]/g, (letter) => LOOKALIKES[letter] ?? letter);
}

async function encode(recoveryKey: RecoveryKey): Promise<string> {
  if (recoveryKey.length !== RANDOM_LENGTH) throw new CryptoError('invalid-input');
  // 待つ間に元のバッファが消されても、確認の 2 バイトと食い違わないように写す
  const random = new Uint8Array(recoveryKey);
  const checksum = await sha256(encodeFields(utf8('torisetsu/v1/recovery-key'), random));
  let value = 0n;
  for (const byte of concatBytes(random, checksum.slice(0, CHECKSUM_LENGTH))) {
    value = (value << 8n) | BigInt(byte);
  }
  let text = '';
  for (let index = 0; index < TEXT_LENGTH; index++) {
    text = ALPHABET.charAt(Number(value % BASE)) + text;
    value /= BASE;
  }
  return text;
}

function decode(text: string): Bytes {
  let value = 0n;
  for (const character of text) {
    const digit = ALPHABET.indexOf(character);
    if (digit === -1) throw new CryptoError('invalid-recovery-key');
    value = value * BASE + BigInt(digit);
  }
  const bytes = new Uint8Array(TOTAL_LENGTH);
  for (let index = TOTAL_LENGTH - 1; index >= 0; index--) {
    bytes[index] = Number(value & 0xffn);
    value >>= 8n;
  }
  // 144 ビットを超えた分は、呼び出し側が書き直した文字列と比べたときに見つかる
  return bytes;
}
