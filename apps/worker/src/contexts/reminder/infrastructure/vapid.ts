// 通知のサービスに、送り主を示す署名 (VAPID、RFC 8292)。WebCrypto だけで作る

const LIFETIME = 12 * 60 * 60;
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' };
const SIGNATURE = { name: 'ECDSA', hash: 'SHA-256' };
/** 圧縮しない点の印 */
const UNCOMPRESSED = 0x04;

export interface VapidSettings {
  /** base64url の、圧縮しない点 (65 バイト)。端末が宛先を作るときに使うものと同じ */
  readonly publicKey: string | undefined;
  /** base64url の、32 バイトの数 */
  readonly privateKey: string | undefined;
  /** 連絡先。アプリ自身の `https` の URL */
  readonly subject: string;
}

/** 送り先の origin ごとの、`Authorization` の値 */
export type VapidSigner = (origin: string) => Promise<string>;

/**
 * 署名は origin ごとに 1 度だけ作る。ここでは覚えておくだけで、実行をまたいで使うのは `reusedSigner`
 * @throws 鍵がないか、組になっていない。例外に鍵を入れない
 */
export async function vapidSigner(
  { publicKey, privateKey, subject }: VapidSettings,
  now: number,
): Promise<VapidSigner> {
  if (!publicKey || !privateKey) throw new Error('vapid is not configured');
  const key = await readKeyPair(publicKey, privateKey);
  const expiresAt = Math.floor(now / 1000) + LIFETIME;
  const header = encodeJson({ typ: 'JWT', alg: 'ES256' });
  const signed = new Map<string, Promise<string>>();

  const sign = async (origin: string) => {
    const content = `${header}.${encodeJson({ aud: origin, exp: expiresAt, sub: subject })}`;
    const signature = await crypto.subtle.sign(SIGNATURE, key, new TextEncoder().encode(content));
    return `vapid t=${content}.${encode(new Uint8Array(signature))}, k=${publicKey}`;
  };
  return (origin) => {
    const authorization = signed.get(origin) ?? sign(origin);
    signed.set(origin, authorization);
    return authorization;
  };
}

async function readKeyPair(publicKey: string, privateKey: string): Promise<CryptoKey> {
  try {
    const point = decode(publicKey);
    if (point.length !== 65 || point[0] !== UNCOMPRESSED) throw new Error();
    // 読むときは `=` や空白を見逃すが、公開鍵はそのまま見出しに入る
    if (encode(point) !== publicKey) throw new Error();
    const jwk = {
      ...{ kty: 'EC', crv: 'P-256', d: privateKey },
      ...{ x: encode(point.subarray(1, 33)), y: encode(point.subarray(33)) },
    };
    const key = await crypto.subtle.importKey('jwk', jwk, ALGORITHM, false, ['sign']);
    // 組でない鍵で送ると、すべての宛先に断られる。送る前に見つける
    const verifier = await crypto.subtle.importKey('raw', point, ALGORITHM, false, ['verify']);
    const signature = await crypto.subtle.sign(SIGNATURE, key, point);
    if (!(await crypto.subtle.verify(SIGNATURE, verifier, signature, point))) throw new Error();
    return key;
  } catch {
    throw new Error('vapid keys are broken');
  }
}

const encodeJson = (value: object) => encode(new TextEncoder().encode(JSON.stringify(value)));
const encode = (bytes: Uint8Array) => bytes.toBase64({ alphabet: 'base64url', omitPadding: true });
const decode = (text: string) => Uint8Array.fromBase64(text, { alphabet: 'base64url' });
