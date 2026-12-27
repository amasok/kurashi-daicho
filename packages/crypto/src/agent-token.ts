import { CryptoError } from './error.ts';
import { type AgentToken, KEY_LENGTH } from './secrets.ts';

/** 何の文字列かが分かり、漏れたときに探せるように付ける */
const PREFIX = 'trs_';

/** 人がエージェントの設定に貼る形 (`trs_` + base64url、全部で 47 文字) にする */
export function formatAgentToken(token: AgentToken): string {
  if (token.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  const base64 = btoa(String.fromCharCode(...token));
  return PREFIX + base64.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
