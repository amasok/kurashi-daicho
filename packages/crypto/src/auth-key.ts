import { type Bytes, equalInConstantTime, sha256 } from './bytes.ts';
import type { AuthKey } from './secrets.ts';

/** サーバーに置く値。256 ビットの乱数から導いた鍵なので、遅いハッシュは要らない */
export function hashAuthKey(authKey: AuthKey): Promise<Bytes> {
  return sha256(authKey);
}

export async function verifyAuthKey(authKey: AuthKey, storedHash: Bytes): Promise<boolean> {
  return equalInConstantTime(await hashAuthKey(authKey), storedHash);
}
