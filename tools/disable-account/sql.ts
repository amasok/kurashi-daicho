import { parseEmailAddress } from '@torisetsu/domain/identity';
import { emailLookupHmac } from '../../apps/worker/src/contexts/identity/infrastructure/email-protector.ts';

const KEY_LENGTH = 32;

/**
 * 同じアドレスのアカウントを、切り離したものも含めて、すべて無効にする SQL。画面の「使える人」から
 * 足してあれば、その許可も外す。
 * 例外にも SQL にも、鍵とアドレスは入れない。
 * @param lookupKey Worker の `EMAIL_LOOKUP_KEY` と同じ文字列
 */
export async function disableAccountsSql(
  lookupKey: string,
  address: string,
  now: number,
): Promise<string> {
  const key = readKey(lookupKey);
  if (key?.length !== KEY_LENGTH) throw new Error('鍵の形が違います');
  const email = parseEmailAddress(address);
  if (email === undefined) throw new Error('メールアドレスの形が違います');
  const hmac = await emailLookupHmac(key, email);
  return `DELETE FROM allowed_people WHERE email_hmac = '${hmac}';\nUPDATE accounts SET disabled_at = ${String(now)} WHERE email_hmac = '${hmac}' AND disabled_at IS NULL RETURNING id, detached_at;`;
}

function readKey(text: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    return Uint8Array.fromBase64(text.trim());
  } catch {
    return undefined;
  }
}
