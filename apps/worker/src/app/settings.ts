import { type EmailAddress, parseAllowlist } from '@torisetsu/domain/identity';
import type { CallLimits, WriteLimits } from '../contexts/agent/infrastructure/session-store.ts';
import type { AnonymousWriteLimits, EmailLimits } from '../contexts/identity/application/ports.ts';
import type { EmailKeys } from '../contexts/identity/infrastructure/email-protector.ts';
import type { WaitlistLimits } from '../contexts/identity/infrastructure/waitlist.ts';
import type { FileSettings } from '../contexts/library/infrastructure/file-store.ts';
import { MAX_PUSHES_PER_RUN } from '../contexts/reminder/application/send.ts';
import type { ReminderLimits } from '../contexts/reminder/infrastructure/reminder-store.ts';
import type { SignalLimits } from '../contexts/reminder/infrastructure/signal-store.ts';
import type { VapidSettings } from '../contexts/reminder/infrastructure/vapid.ts';
import type { PasskeySettings } from '../contexts/identity/infrastructure/passkey-verifier.ts';

declare global {
  /** メールの送り方で変わるもの。`wrangler types` は、選んでいないほうを作らない (docs/self-host.md) */
  interface Env {
    EMAIL_PROVIDER?: string;
    RESEND_API_KEY?: string;
    EMAIL?: SendEmail;
  }
}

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
    noticesPerDay: readLimit('EMAIL_NOTICE_DAILY_LIMIT', env.EMAIL_NOTICE_DAILY_LIMIT),
    noticesPerMonth: readLimit('EMAIL_NOTICE_MONTHLY_LIMIT', env.EMAIL_NOTICE_MONTHLY_LIMIT),
  };
}

/** メールの送り方。なければ Resend。書き間違えたら、黙って片方にせず、API を動かさない */
export function readMailProvider(env: Env): 'resend' | 'cloudflare' {
  const provider = env.EMAIL_PROVIDER ?? 'resend';
  if (provider !== 'resend' && provider !== 'cloudflare') throw invalid('EMAIL_PROVIDER');
  return provider;
}

export function readAnonymousWriteLimits(env: Env): AnonymousWriteLimits {
  return {
    'email-code': readLimit('ANONYMOUS_CODE_DAILY_LIMIT', env.ANONYMOUS_CODE_DAILY_LIMIT),
    challenge: readLimit('ANONYMOUS_CHALLENGE_DAILY_LIMIT', env.ANONYMOUS_CHALLENGE_DAILY_LIMIT),
  };
}

/** アプリ全体で、1 日にパスキーを足し始めるか、復旧キーを作り直せる数 */
export const readKeyChangeLimit = (env: Env): number =>
  readLimit('KEY_CHANGE_DAILY_LIMIT', env.KEY_CHANGE_DAILY_LIMIT);

export function readLibrarySettings(env: Env): { generation: number; writesPerDay: number } {
  return {
    generation: readLimit('LIBRARY_GENERATION', env.LIBRARY_GENERATION),
    writesPerDay: readLimit('LIBRARY_WRITE_DAILY_LIMIT', env.LIBRARY_WRITE_DAILY_LIMIT),
  };
}

export function readAgentSettings(env: Env): { creatable: boolean; createsPerDay: number } {
  return {
    creatable: text(env.AGENT_ENABLED) === 'true',
    createsPerDay: readLimit('AGENT_TOKEN_DAILY_LIMIT', env.AGENT_TOKEN_DAILY_LIMIT),
  };
}

export function readHouseholdSettings(env: Env): { enabled: boolean; weightPerDay: number } {
  return {
    enabled: text(env.HOUSEHOLD_ENABLED) === 'true',
    weightPerDay: readLimit('HOUSEHOLD_DAILY_LIMIT', env.HOUSEHOLD_DAILY_LIMIT),
  };
}

/** 通知の機能。記録の番号を比べるので、D1 を戻す間に記録を止めたら、一緒に止める */
export const reminderEnabled = (env: Env): boolean =>
  [env.REMINDER_ENABLED, env.LIBRARY_ENABLED].every((value) => text(value) === 'true');

/** リマインダー。期限の通知と別に止められる。期限の通知が切なら、送れないので、これも切にする */
export const todoEnabled = (env: Env): boolean =>
  text(env.TODO_ENABLED) === 'true' && reminderEnabled(env);

export function readSignalLimits(env: Env): SignalLimits & { readonly sendsPerDay: number } {
  const { SIGNAL_WRITE_DAILY_LIMIT, SIGNAL_DONE_DAILY_LIMIT, SIGNAL_SEND_DAILY_LIMIT } = env;
  return {
    writesPerDay: readLimit('SIGNAL_WRITE_DAILY_LIMIT', SIGNAL_WRITE_DAILY_LIMIT),
    donesPerDay: readLimit('SIGNAL_DONE_DAILY_LIMIT', SIGNAL_DONE_DAILY_LIMIT),
    sendsPerDay: readLimit('SIGNAL_SEND_DAILY_LIMIT', SIGNAL_SEND_DAILY_LIMIT),
  };
}

export function readReminderLimits(env: Env): ReminderLimits {
  const { REMINDER_DAYS_DAILY_LIMIT, PUSH_SUBSCRIPTION_DAILY_LIMIT } = env;
  return {
    daysPerDay: readLimit('REMINDER_DAYS_DAILY_LIMIT', REMINDER_DAYS_DAILY_LIMIT),
    subscriptionsPerDay: readLimit('PUSH_SUBSCRIPTION_DAILY_LIMIT', PUSH_SUBSCRIPTION_DAILY_LIMIT),
  };
}

/** 1 回の実行で送る数。1 日の数を、朝の回数で分ける。書き間違えても、外とやりとりできる数を超えない */
export function readPushesPerRun(env: Env, runs: number): number {
  const perDay = readLimit(
    'PUSH_SEND_DAILY_LIMIT',
    env.PUSH_SEND_DAILY_LIMIT,
    MAX_PUSHES_PER_RUN * runs,
  );
  return Math.floor(perDay / runs);
}

/** 鍵はなくてもよい。使えるかは、`vapidSigner` が確かめる。連絡先は、アプリの URL */
export function readVapidSettings(env: Env): VapidSettings & { publicKey: string } {
  return {
    publicKey: text(env.VAPID_PUBLIC_KEY),
    privateKey: text(env.VAPID_PRIVATE_KEY),
    subject: `https://${text(env.PASSKEY_RP_ID)}`,
  };
}

export function readAgentCallLimits(env: Env): CallLimits {
  const { AGENT_ACCOUNT_CALL_DAILY_LIMIT, AGENT_OPERATOR_CALL_DAILY_LIMIT } = env;
  return {
    perAccount: readLimit('AGENT_ACCOUNT_CALL_DAILY_LIMIT', AGENT_ACCOUNT_CALL_DAILY_LIMIT),
    perOperator: readLimit('AGENT_OPERATOR_CALL_DAILY_LIMIT', AGENT_OPERATOR_CALL_DAILY_LIMIT),
    all: readLimit('AGENT_CALL_DAILY_LIMIT', env.AGENT_CALL_DAILY_LIMIT),
  };
}

export function readAgentWriteLimits(env: Env): WriteLimits {
  const { AGENT_ACCOUNT_WRITE_DAILY_LIMIT, AGENT_ACCOUNT_DELETE_DAILY_LIMIT } = env;
  const { AGENT_OPERATOR_WRITE_DAILY_LIMIT } = env;
  return {
    writes: readLimit('AGENT_ACCOUNT_WRITE_DAILY_LIMIT', AGENT_ACCOUNT_WRITE_DAILY_LIMIT),
    operatorWrites: readLimit('AGENT_OPERATOR_WRITE_DAILY_LIMIT', AGENT_OPERATOR_WRITE_DAILY_LIMIT),
    deletes: readLimit('AGENT_ACCOUNT_DELETE_DAILY_LIMIT', AGENT_ACCOUNT_DELETE_DAILY_LIMIT),
  };
}

/**
 * アプリ全体で、1 日にエージェントが共有の保管庫に書ける回数。運営者のものは、アプリ全体の数が
 * `forOperator` に達したら止め、残りをほかの人に取っておく
 */
export function readAgentSharedWriteLimits(env: Env): { all: number; forOperator: number } {
  const { AGENT_SHARED_WRITE_DAILY_LIMIT, AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT } = env;
  const all = readLimit('AGENT_SHARED_WRITE_DAILY_LIMIT', AGENT_SHARED_WRITE_DAILY_LIMIT);
  const forOperator = readLimit(
    'AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT',
    AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT,
  );
  // 書き間違えても、アプリ全体の数を超えない
  return { all, forOperator: Math.min(all, forOperator) };
}

/** アプリ全体で、1 日に外へ取りに行く回数。説明書と、公式サイトのページと画像で分け合う */
export const readManualLimit = (env: Env): number =>
  readLimit('MANUAL_FETCH_DAILY_LIMIT', env.MANUAL_FETCH_DAILY_LIMIT);

/** このアプリの親のドメイン。説明書も画像も、ここと、その下からは取ってこない */
export function readOwnDomains(env: Env): string[] {
  const host = readPasskeySettings(env).rpId;
  const labels = host.split('.');
  return [labels.length > 2 ? labels.slice(1).join('.') : host];
}

/** 設定を書き間違えても、これより多くは使わせない (docs/cost.md) */
const R2_CEILINGS = { bytes: 8_000_000_000, writes: 2_000, reads: 15_000 } as const;

export function readFileSettings(env: Env): FileSettings {
  const { R2_STORAGE_LIMIT_BYTES, R2_WRITE_DAILY_LIMIT, R2_READ_DAILY_LIMIT } = env;
  return {
    totalBytes: readLimit('R2_STORAGE_LIMIT_BYTES', R2_STORAGE_LIMIT_BYTES, R2_CEILINGS.bytes),
    writesPerDay: readLimit('R2_WRITE_DAILY_LIMIT', R2_WRITE_DAILY_LIMIT, R2_CEILINGS.writes),
    readsPerDay: readLimit('R2_READ_DAILY_LIMIT', R2_READ_DAILY_LIMIT, R2_CEILINGS.reads),
    uploadsEnabled: text(env.FILE_UPLOADS_ENABLED) === 'true',
  };
}

/** 登録できる人の上限と、画面から 1 日に足すか外せる回数。アプリ全体の分 (docs/cost.md) */
export function readAllowedPeopleLimits(env: Env): { limit: number; changesPerDay: number } {
  return {
    limit: readLimit('ALLOWED_PEOPLE_LIMIT', env.ALLOWED_PEOPLE_LIMIT),
    changesPerDay: readLimit('ALLOWED_PEOPLE_DAILY_LIMIT', env.ALLOWED_PEOPLE_DAILY_LIMIT),
  };
}

/** 待機リスト。1 日に受け付ける数と、残しておく合計。どちらもアプリ全体の分 (docs/cost.md) */
export function readWaitlistSettings(env: Env): { enabled: boolean } & WaitlistLimits {
  return {
    enabled: text(env.WAITLIST_ENABLED) === 'true',
    perDay: readLimit('WAITLIST_DAILY_LIMIT', env.WAITLIST_DAILY_LIMIT),
    total: readLimit('WAITLIST_LIMIT', env.WAITLIST_LIMIT),
  };
}

/** コマンドで入れた人。いまのアドレスがここにある人が、運営者になる */
export function readAllowlist(env: Env): EmailAddress[] {
  return parseAllowlist(text(env.EMAIL_RECIPIENT_ALLOWLIST));
}

/**
 * パスキーを使える場所。要求のヘッダからは決めない。手元のほかは `https://<rp.id>` だけにし、
 * 親やほかのサブドメインのページで作った応答を受け付けない。
 */
export function readPasskeySettings(env: Env): PasskeySettings {
  const rpId = text(env.PASSKEY_RP_ID);
  const origins = text(env.PASSKEY_ORIGINS).split(',');
  if (rpId === '') throw invalid('PASSKEY_RP_ID');
  const own = (origin: string) =>
    origin === `https://${rpId}` ||
    (env.APP_ENV === 'local' && /^http:\/\/localhost:[0-9]+$/.test(origin));
  if (!origins.every(own)) throw invalid('PASSKEY_ORIGINS');
  return { rpId, origins };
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

function readLimit(name: string, value: string | undefined, ceiling = 999_999_999): number {
  if (value === undefined || !/^[1-9][0-9]{0,9}$/.test(value)) throw invalid(name);
  if (Number(value) > ceiling) throw invalid(name);
  return Number(value);
}

function invalid(name: string): Error {
  return new Error(`invalid setting: ${name}`);
}
