// ソフトウェアの認証器。WebAuthn の応答を、本物と同じ形で作る。値を変えて、おかしな応答も作れる。
import { base64Url, ORIGIN } from './client.ts';

export const RP_ID = 'torisetsu.example';

type Bytes = Uint8Array<ArrayBuffer>;

export interface Overrides {
  challenge?: string;
  origin?: string;
  rpId?: string;
  type?: string;
  crossOrigin?: boolean;
  topOrigin?: string;
  userPresent?: boolean;
  userVerified?: boolean;
  signCount?: number;
  userHandle?: string;
}

const utf8 = (text: string): Bytes => new TextEncoder().encode(text);

function join(...parts: Uint8Array[]): Bytes {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/** CBOR の先頭 (種類と長さ) */
function head(major: number, length: number): Bytes {
  const kind = major << 5;
  if (length < 24) return Uint8Array.of(kind | length);
  if (length < 256) return Uint8Array.of(kind | 24, length);
  return Uint8Array.of(kind | 25, length >> 8, length & 255);
}
const cborBytes = (bytes: Uint8Array) => join(head(2, bytes.length), bytes);
const cborText = (text: string) => join(head(3, text.length), utf8(text));

const sha256 = async (data: Bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', data));

export class Authenticator {
  readonly id: string;
  /** 数えない認証器は 0 のまま */
  signCount: number;
  readonly #credentialId: Bytes;
  readonly #keys: CryptoKeyPair;

  private constructor(keys: CryptoKeyPair, credentialId: Bytes, signCount: number) {
    this.#keys = keys;
    this.#credentialId = credentialId;
    this.id = base64Url(credentialId);
    this.signCount = signCount;
  }

  static async create({ signCount = 0 } = {}): Promise<Authenticator> {
    const keys = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    return new Authenticator(keys, crypto.getRandomValues(new Uint8Array(32)), signCount);
  }

  async attest(challenge: string, overrides: Overrides = {}) {
    const raw = new Uint8Array(
      (await crypto.subtle.exportKey('raw', this.#keys.publicKey)) as ArrayBuffer,
    );
    // COSE の P-256 の公開鍵: {1: 2, 3: -7, -1: 1, -2: x, -3: y}
    const publicKey = join(
      Uint8Array.of(0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21),
      cborBytes(raw.slice(1, 33)),
      Uint8Array.of(0x22),
      cborBytes(raw.slice(33)),
    );
    const { length } = this.#credentialId;
    const authData = join(
      await this.#authenticatorData(overrides, 0x40),
      new Uint8Array(16),
      Uint8Array.of(length >> 8, length & 255),
      this.#credentialId,
      publicKey,
    );
    return {
      id: this.id,
      clientDataJSON: this.#clientData('webauthn.create', challenge, overrides),
      attestationObject: base64Url(
        join(
          head(5, 3),
          cborText('fmt'),
          cborText('none'),
          cborText('attStmt'),
          head(5, 0),
          cborText('authData'),
          cborBytes(authData),
        ),
      ),
    };
  }

  async assert(challenge: string, accountId: string, overrides: Overrides = {}) {
    const authenticatorData = await this.#authenticatorData(overrides, 0);
    const clientDataJSON = this.#clientData('webauthn.get', challenge, overrides);
    const clientData = Uint8Array.fromBase64(clientDataJSON, { alphabet: 'base64url' });
    const signature = new Uint8Array(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        this.#keys.privateKey,
        join(authenticatorData, await sha256(clientData)),
      ),
    );
    return {
      id: this.id,
      clientDataJSON,
      authenticatorData: base64Url(authenticatorData),
      signature: base64Url(toDer(signature)),
      userHandle: overrides.userHandle ?? base64Url(utf8(accountId)),
    };
  }

  async #authenticatorData(
    { rpId = RP_ID, userPresent = true, userVerified = true, signCount }: Overrides,
    extraFlags: number,
  ): Promise<Bytes> {
    const count = new Uint8Array(4);
    new DataView(count.buffer).setUint32(0, signCount ?? this.signCount);
    const flags = (userPresent ? 1 : 0) | (userVerified ? 4 : 0) | extraFlags;
    return join(await sha256(utf8(rpId)), Uint8Array.of(flags), count);
  }

  #clientData(type: string, challenge: string, overrides: Overrides): string {
    const { origin = ORIGIN, crossOrigin = false, topOrigin } = overrides;
    return base64Url(
      utf8(
        JSON.stringify({
          type: overrides.type ?? type,
          challenge: overrides.challenge ?? challenge,
          origin,
          crossOrigin,
          topOrigin,
        }),
      ),
    );
  }
}

/** r と s をつないだ署名を、WebAuthn が使う DER にする */
function toDer(signature: Bytes): Bytes {
  const integer = (bytes: Uint8Array) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
    const value = bytes.subarray(start);
    const padded = (value[0] ?? 0) >= 0x80 ? join(Uint8Array.of(0), value) : value;
    return join(Uint8Array.of(2, padded.length), padded);
  };
  const body = join(integer(signature.subarray(0, 32)), integer(signature.subarray(32)));
  return join(Uint8Array.of(0x30, body.length), body);
}
