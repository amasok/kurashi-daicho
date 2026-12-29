import type { Bytes } from '@torisetsu/crypto';
import type { PasskeyAssertion } from '../application/ports.ts';
import { fromBase64Url, toBase64Url } from './base64-url.ts';

/** 認証器のデータの並び (WebAuthn の 6.1): rp.id の SHA-256 (32)、印 (1)、署名の回数 (4) */
const RP_ID_HASH = 32;
const SHORTEST = 37;
/** 本人がいて (UP)、本人確認を済ませた (UV) */
const VERIFIED = 0b101;

interface Question {
  readonly challenge: Bytes;
  readonly rpId: string;
  /** 空なら、どのパスキーでもよい */
  readonly ids: readonly string[];
  readonly origin: string;
}

/** いまの問いへの、このサイトの、頼んだパスキーの、本人確認を済ませた応答か */
export async function isAnswerTo(
  { challenge, rpId, ids, origin }: Question,
  { id, clientDataJSON, authenticatorData }: PasskeyAssertion,
): Promise<boolean> {
  try {
    if (ids.length > 0 && !ids.includes(id)) return false;
    const client = JSON.parse(new TextDecoder().decode(fromBase64Url(clientDataJSON))) as Partial<
      Record<string, unknown>
    > | null;
    if (
      client?.['type'] !== 'webauthn.get' ||
      client['challenge'] !== toBase64Url(challenge) ||
      client['origin'] !== origin ||
      client['crossOrigin'] === true
    ) {
      return false;
    }
    const data = fromBase64Url(authenticatorData);
    if (data.length < SHORTEST) return false;
    const hash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rpId)),
    );
    const flags = data[RP_ID_HASH] ?? 0;
    return hash.every((byte, index) => byte === data[index]) && (flags & VERIFIED) === VERIFIED;
  } catch {
    return false;
  }
}
