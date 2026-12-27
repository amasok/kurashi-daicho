import type { Bytes } from '@torisetsu/crypto';
import type { EndpointProtector } from '../application/ports.ts';

const CONTEXT = 'torisetsu/v1/push-endpoint';
const IV_LENGTH = 12;

/**
 * 宛先を知っている人は、通知を送ろうとできるので、暗号化して置く。
 * @param keys メールアドレスを暗号化する鍵。版ごとに持ち、いちばん新しい版を使う。ここでは、用途を分けた鍵を導く
 */
export function endpointProtector(keys: ReadonlyMap<number, Bytes>): EndpointProtector {
  const derived = new Map<number, Promise<CryptoKey>>();
  const keyOf = (version: number) => {
    const secret = keys.get(version);
    if (secret === undefined) throw new Error('unknown endpoint key version');
    const key = derived.get(version) ?? deriveKey(secret);
    derived.set(version, key);
    return key;
  };
  return {
    async seal(endpoint, deviceId) {
      const keyVersion = Math.max(...keys.keys());
      const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
      const sealed = await crypto.subtle.encrypt(
        algorithm(iv, deviceId, keyVersion),
        await keyOf(keyVersion),
        new TextEncoder().encode(endpoint),
      );
      const joined = new Uint8Array(IV_LENGTH + sealed.byteLength);
      joined.set(iv);
      joined.set(new Uint8Array(sealed), IV_LENGTH);
      return {
        ciphertext: joined.toBase64({ alphabet: 'base64url', omitPadding: true }),
        keyVersion,
      };
    },

    async open({ ciphertext, keyVersion }, deviceId) {
      try {
        const bytes = Uint8Array.fromBase64(ciphertext, { alphabet: 'base64url' });
        const opened = await crypto.subtle.decrypt(
          algorithm(bytes.slice(0, IV_LENGTH), deviceId, keyVersion),
          await keyOf(keyVersion),
          bytes.slice(IV_LENGTH),
        );
        return new TextDecoder().decode(opened);
      } catch {
        return undefined;
      }
    },
  };
}

/** ほかの端末の行に写しても開けないように、端末の ID を結び付ける */
const algorithm = (iv: Bytes, deviceId: string, keyVersion: number) => ({
  name: 'AES-GCM',
  iv,
  additionalData: new TextEncoder().encode(JSON.stringify([CONTEXT, String(keyVersion), deviceId])),
});

async function deriveKey(secret: Bytes): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new Uint8Array(),
      info: new TextEncoder().encode(CONTEXT),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
