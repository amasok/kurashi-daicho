import { type Bytes, encodeFields, uint32, utf8 } from './bytes.ts';
import { CryptoError } from './error.ts';

interface StatementBase {
  /** アカウントの ID */
  readonly account: string;
  /** 端末の ID */
  readonly device: string;
  /** サーバーが出した使い捨ての値 (16 バイト以上) */
  readonly challenge: Bytes;
}

/** 覚えた端末で「開いた」にする */
export interface UnlockStatement extends StatementBase {
  readonly purpose: 'unlock';
  /** セッションの ID。トークンそのものは入れない */
  readonly session: string;
}

/** 端末が外されたかを聞く。セッションが切れた後にも使うので、セッションを持たない */
export interface DeviceStatusStatement extends StatementBase {
  readonly purpose: 'device-status';
  readonly session?: never;
}

/** 署名の対象。確かめる側は、受け取った値ではなく自分が知っている値で組み立てる */
export type DeviceProofStatement = UnlockStatement | DeviceStatusStatement;

export interface DeviceKeyPair {
  /** 取り出せない署名鍵。このまま IndexedDB に置ける */
  readonly privateKey: CryptoKey;
  /** サーバーに登録する公開鍵 (圧縮しない点の 65 バイト) */
  readonly publicKey: Bytes;
}

const FORMAT_VERSION = 1;
const MIN_CHALLENGE_LENGTH = 16;
const PUBLIC_KEY_LENGTH = 65;
const CURVE = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGNATURE = { name: 'ECDSA', hash: 'SHA-256' };

export async function generateDeviceKeyPair(): Promise<DeviceKeyPair> {
  const pair = keyPairOf(await crypto.subtle.generateKey(CURVE, false, ['sign', 'verify']));
  const publicKey = rawBytesOf(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { privateKey: pair.privateKey, publicKey };
}

/** 64 バイト (r と s をつないだもの) を返す */
export async function signDeviceProof(
  privateKey: CryptoKey,
  statement: DeviceProofStatement,
): Promise<Bytes> {
  return new Uint8Array(
    await crypto.subtle.sign(SIGNATURE, privateKey, encodeStatement(statement)),
  );
}

/** 公開鍵や署名の形がおかしいときも、例外ではなく false を返す */
export async function verifyDeviceProof(
  publicKey: Bytes,
  statement: DeviceProofStatement,
  signature: Bytes,
): Promise<boolean> {
  const signed = encodeStatement(statement);
  if (publicKey.length !== PUBLIC_KEY_LENGTH) return false;
  try {
    const key = await crypto.subtle.importKey('raw', publicKey, CURVE, false, ['verify']);
    return await crypto.subtle.verify(SIGNATURE, key, signature, signed);
  } catch {
    return false;
  }
}

export function encodeStatement(statement: DeviceProofStatement): Bytes {
  if (statement.challenge.length < MIN_CHALLENGE_LENGTH) throw new CryptoError('invalid-input');
  return encodeFields(
    utf8('torisetsu/device-proof'),
    uint32(FORMAT_VERSION),
    utf8(statement.purpose),
    utf8(statement.account),
    utf8(statement.device),
    ...(statement.purpose === 'unlock' ? [utf8(statement.session)] : []),
    statement.challenge,
  );
}

// Workers の型では、generateKey と exportKey の戻り値が絞られていない
function keyPairOf(generated: CryptoKey | CryptoKeyPair): CryptoKeyPair {
  if (!('privateKey' in generated)) throw new CryptoError('invalid-input');
  return generated;
}

function rawBytesOf(exported: ArrayBuffer | JsonWebKey): Bytes {
  if (!(exported instanceof ArrayBuffer)) throw new CryptoError('invalid-input');
  return new Uint8Array(exported);
}
