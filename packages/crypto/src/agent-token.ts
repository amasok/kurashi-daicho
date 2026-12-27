import { CryptoError } from './error.ts';
import { type AgentToken, KEY_LENGTH } from './secrets.ts';

/** 何の文字列かが分かり、漏れたときに探せるように付ける */
const PREFIX = 'trs_';
// 最後の文字の余ったビットが 0 のものだけを通し、同じトークンの書き方を 1 つにする
const PATTERN = /^trs_([A-Za-z0-9_-]{42}[AEIMQUYcgkosw048])$/;

/** 人がエージェントの設定に貼る形 (`trs_` + base64url、全部で 47 文字) にする */
export function formatAgentToken(token: AgentToken): string {
  if (token.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  const base64 = btoa(String.fromCharCode(...token));
  return PREFIX + base64.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** エージェントが送ってきた文字列を読む。形が違えば undefined。使い終わったら 0 で埋める */
export function parseAgentToken(text: string): AgentToken | undefined {
  const base64Url = PATTERN.exec(text)?.[1];
  if (base64Url === undefined) return undefined;
  const binary = atob(base64Url.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (letter) => letter.charCodeAt(0)) as AgentToken;
}
