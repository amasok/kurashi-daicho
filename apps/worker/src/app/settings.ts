import { type EmailAddress, parseAllowlist } from '@torisetsu/domain/identity';
import type { EmailLimits } from '../contexts/identity/application/ports.ts';
import type { EmailKeys } from '../contexts/identity/infrastructure/email-protector.ts';

const KEY_LENGTH = 32;

/** 値がないか、形がおかしいときは例外にして、API を動かさない。例外に値は入れない */
export function readEmailKeys(env: Env): EmailKeys {
  const encryption = new Map<number, Uint8Array<ArrayBuffer>>();
  for (const entry of text(env.EMAIL_ENCRYPTION_KEYS).split(',')) {
    const [, version = '', key = ''] = /^\s*([1-9][0-9]{0,5}):(\S+)\s*$/.exec(entry) ?? [];
    if (version === '' || encryption.has(Number(version))) throw invalid('EMAIL_ENCRYPTION_KEYS');
    encryption.set(Number(version), readKey('EMAIL_ENCRYPTION_KEYS', key));
  }
  const lookup = readKey('EMAIL_LOOKUP_KEY', text(env.EMAIL_LOOKUP_KEY));
  const code = readKey('EMAIL_CODE_KEY', text(env.EMAIL_CODE_KEY));
  const distinct = new Set([lookup, code, ...encryption.values()].map(String));
  if (distinct.size !== encryption.size + 2) throw new Error('email keys must differ');
  return { lookup, code, encryption };
}

export function readEmailLimits(env: Env): EmailLimits {
  return {
    perDay: readLimit('EMAIL_DAILY_LIMIT', env.EMAIL_DAILY_LIMIT),
    perMonth: readLimit('EMAIL_MONTHLY_LIMIT', env.EMAIL_MONTHLY_LIMIT),
  };
}

export function readAllowlist(env: Env): EmailAddress[] {
  return parseAllowlist(text(env.EMAIL_RECIPIENT_ALLOWLIST));
}

// 型の上では必ずあるが、秘密の値を置き忘れると undefined になる
function text(value: string | undefined): string {
  return value ?? '';
}

function readKey(name: string, value: string): Uint8Array<ArrayBuffer> {
  let key: Uint8Array<ArrayBuffer>;
  try {
    key = Uint8Array.fromBase64(value.trim());
  } catch {
    throw invalid(name);
  }
  if (key.length !== KEY_LENGTH) throw invalid(name);
  return key;
}

function readLimit(name: string, value: string | undefined): number {
  if (value === undefined || !/^[1-9][0-9]{0,8}$/.test(value)) throw invalid(name);
  return Number(value);
}

function invalid(name: string): Error {
  return new Error(`invalid setting: ${name}`);
}
