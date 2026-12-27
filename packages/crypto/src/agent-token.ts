import { decodeBase64Url, encodeBase64Url } from './base64-url.ts';
import { CryptoError } from './error.ts';
import { type AgentToken, KEY_LENGTH } from './secrets.ts';

/** 何の文字列かが分かり、漏れたときに探せるように付ける */
const PREFIX = 'trs_';

/** 人がエージェントの設定に貼る形 (`trs_` + base64url、全部で 47 文字) にする */
export function formatAgentToken(token: AgentToken): string {
  if (token.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  return PREFIX + encodeBase64Url(token);
}

/** エージェントが送ってきた文字列を読む。形が違えば undefined。使い終わったら 0 で埋める */
export function parseAgentToken(text: string): AgentToken | undefined {
  if (!text.startsWith(PREFIX)) return undefined;
  return decodeBase64Url(text.slice(PREFIX.length), KEY_LENGTH) as AgentToken | undefined;
}
