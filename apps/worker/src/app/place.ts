import { isCountry, TOR_COUNTRY, UNKNOWN_COUNTRY } from '@torisetsu/domain/agent';
import type { AgentPlace } from '../contexts/agent/application/ports.ts';

/** 手元の環境とテストには `request.cf` がない。日本から来たことにする */
const LOCAL: AgentPlace = { country: 'JP', asn: 0, network: '' };
const MAX_NETWORK_LENGTH = 100;

/**
 * 要求が来た国とネットワーク。Cloudflare が付ける `request.cf` だけを使う。`CF-IPCountry` などのヘッダは、
 * 送り手も付けられるので見ない。IP アドレスは返さない
 */
export function placeOf(request: Request, environment: Env['APP_ENV']): AgentPlace {
  const cf = request.cf as Record<string, unknown> | undefined;
  if (!cf && environment === 'local') return LOCAL;
  const { country, asn, asOrganization } = cf ?? {};
  const isKnown = typeof country === 'string' && (isCountry(country) || country === TOR_COUNTRY);
  return {
    country: isKnown ? country : UNKNOWN_COUNTRY,
    asn: typeof asn === 'number' && Number.isSafeInteger(asn) && asn > 0 ? asn : 0,
    network: typeof asOrganization === 'string' ? tidy(asOrganization) : '',
  };
}

/** 画面に出す文字だけを、決まった長さまで */
const tidy = (name: string): string =>
  name
    .toWellFormed()
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim()
    .slice(0, MAX_NETWORK_LENGTH)
    .toWellFormed();
