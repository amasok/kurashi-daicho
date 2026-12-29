// API のテストの道具。画面の代わりに、Cookie を持ち、鍵を作り、API を呼ぶ。
import {
  type AccountKey,
  deriveAuthKey,
  type DeviceKeyPair,
  generateAccountKey,
  generateDeviceKeyPair,
  generateRecoveryKey,
  generateVaultKey,
  type PrfOutput,
  type RecoveryKey,
  signDeviceProof,
  toPrfOutput,
  type VaultKey,
  wrappingKeyFromAccountKey,
  wrappingKeyFromPrf,
  wrappingKeyFromRecoveryKey,
  wrapSecret,
} from '@torisetsu/crypto';
import {
  type AddPasskeyRequest,
  challengeResponseSchema,
  passkeyLoginChallengeResponseSchema,
  passkeyRegistrationChallengeResponseSchema,
  type RegisterRequest,
  requestEmailCodeResponseSchema,
  type SessionResponse,
  sessionResponseSchema,
} from '@torisetsu/contract/identity';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { expect, vi } from 'vitest';
import { createApp } from '../../src/app/create-app.ts';
import { Authenticator } from './authenticator.ts';

export const ORIGIN = 'https://torisetsu.example';
export const ALLOWED = 'user@example.com';
export const OTHER_ALLOWED = 'other@example.com';
export const DENIED = 'stranger@example.com';
export const SESSION_COOKIE = '__Host-torisetsu-session';
export const CODE_COOKIE = '__Host-torisetsu-email-code';

export const base64Url = (bytes: Uint8Array) =>
  bytes.toBase64({ alphabet: 'base64url', omitPadding: true });
export const bytesOf = (text: string) => Uint8Array.fromBase64(text, { alphabet: 'base64url' });

interface SentMail {
  url: string;
  to: string;
  code: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** 外への送信をすべて止め、送ろうとしたメールを溜める */
export function captureMail(respond: () => Response = () => Response.json({ id: 'mail' })) {
  const sent: SentMail[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const body = await request.json<{ to: string[]; text: string }>();
    sent.push({
      url: request.url,
      to: body.to.join(),
      code: /[0-9]{6}/.exec(body.text)?.[0] ?? '',
      headers: request.headers,
      body: { ...body },
    });
    return respond();
  });
  return sent;
}

/** 運営者の上限を渡さなければ、ほかの人と同じにする。`ALLOWED` などは、秘密の値にあるので運営者になる */
const SAME_FOR_OPERATOR = [
  ['AGENT_OPERATOR_CALL_DAILY_LIMIT', 'AGENT_ACCOUNT_CALL_DAILY_LIMIT'],
  ['AGENT_OPERATOR_WRITE_DAILY_LIMIT', 'AGENT_ACCOUNT_WRITE_DAILY_LIMIT'],
  ['AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT', 'AGENT_SHARED_WRITE_DAILY_LIMIT'],
] as const;

/** サーバーの 1 つの組。時計を進められる */
export class Server {
  time = Date.UTC(2026, 11, 26, 3, 0, 0);
  readonly env: Env;
  readonly #app = createApp(() => this.time);

  constructor(overrides: Partial<Record<keyof Env, unknown>> = {}) {
    this.env = {
      ...env,
      EMAIL_RECIPIENT_ALLOWLIST: `${ALLOWED},${OTHER_ALLOWED}`,
      PASSKEY_RP_ID: 'torisetsu.example',
      PASSKEY_ORIGINS: ORIGIN,
      ...Object.fromEntries(
        SAME_FOR_OPERATOR.map(([own, others]) => [own, overrides[others] ?? env[others]]),
      ),
      ...overrides,
    } as Env;
  }

  /** 応答の後に行う処理 (メールの送信) が終わるまで待つ */
  async fetch(path: string, init: RequestInit): Promise<Response> {
    const context = createExecutionContext();
    const response = await this.#app.request(`${ORIGIN}${path}`, init, this.env, context);
    await waitOnExecutionContext(context);
    return response;
  }
}

/** 1 つのブラウザ */
export class Browser {
  readonly cookies = new Map<string, string>();
  readonly server: Server;

  constructor(server: Server) {
    this.server = server;
  }

  /** 同じ Cookie を持つ、別のブラウザ。応答を捨てた後の送り直しに使う */
  copy(): Browser {
    const copy = new Browser(this.server);
    for (const [name, value] of this.cookies) copy.cookies.set(name, value);
    return copy;
  }

  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size > 0) {
      headers.set('Cookie', [...this.cookies].map((pair) => pair.join('=')).join('; '));
    }
    const response = await this.server.fetch(path, { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (/Max-Age=0(?:;|$)/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  get(path: string) {
    return this.send(path);
  }

  post(path: string, body: unknown = {}, headers: Record<string, string> = {}) {
    return this.send(path, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }

  async requestCode(email: string): Promise<string> {
    const response = await this.post('/api/identity/email-codes', { email });
    expect(response.status).toBe(202);
    return requestEmailCodeResponseSchema.parse(await response.json()).requestId;
  }

  verify(requestId: string, code: string) {
    return this.post('/api/identity/email-codes/verify', { requestId, code });
  }

  /** メールのコードで入る */
  async signIn(sent: SentMail[], email = ALLOWED): Promise<SessionResponse> {
    const requestId = await this.requestCode(email);
    const code = sent.at(-1)?.code ?? '';
    return sessionOf(await this.verify(requestId, code));
  }

  async unlockChallenge(): Promise<string> {
    const response = await this.post('/api/identity/unlock/challenges');
    expect(response.status).toBe(200);
    return challengeResponseSchema.parse(await response.json()).challenge;
  }

  async passkeyChallenge(): Promise<string> {
    const response = await this.post('/api/identity/passkeys/challenges');
    expect(response.status).toBe(200);
    return passkeyRegistrationChallengeResponseSchema.parse(await response.json()).challenge;
  }

  async passkeyLoginChallenge(): Promise<string> {
    const response = await this.post('/api/identity/passkeys/login/challenges');
    expect(response.status).toBe(200);
    return passkeyLoginChallengeResponseSchema.parse(await response.json()).challenge;
  }

  addPasskey(body: AddPasskeyRequest) {
    return this.post('/api/identity/passkeys', body);
  }

  /** 新しい使い捨ての値を受け取り、パスキーで入る */
  async logInWithPasskey(
    authenticator: Authenticator,
    accountId: string,
    overrides?: Parameters<Authenticator['assert']>[2],
  ) {
    const challenge = await this.passkeyLoginChallenge();
    const passkey = await authenticator.assert(challenge, accountId, overrides);
    return this.post('/api/identity/passkeys/login', { challenge, passkey });
  }

  async statusChallenge(): Promise<string> {
    const response = await this.post('/api/identity/device-status/challenges');
    expect(response.status).toBe(200);
    return challengeResponseSchema.parse(await response.json()).challenge;
  }
}

export async function sessionOf(response: Response): Promise<SessionResponse> {
  expect(response.status).toBe(200);
  return sessionResponseSchema.parse(await response.json());
}

export async function expectError(response: Response, status: number, error: string) {
  expect([response.status, await response.json()]).toEqual([status, { error }]);
}

export interface Account {
  request: RegisterRequest;
  accountKey: AccountKey;
  recoveryKey: RecoveryKey;
  vaultKey: VaultKey;
  device: DeviceKeyPair;
}

export async function newDevice() {
  const keys = await generateDeviceKeyPair();
  return {
    keys,
    request: {
      id: crypto.randomUUID(),
      publicKey: base64Url(keys.publicKey),
      label: 'iphone' as const,
    },
  };
}

/** 端末で鍵を作り、登録の要求を組み立てる */
export async function newAccount(email = ALLOWED): Promise<Account> {
  const [accountKey, recoveryKey, vaultKey] = [
    generateAccountKey(),
    generateRecoveryKey(),
    generateVaultKey(),
  ];
  const [accountId, vaultId] = [crypto.randomUUID(), crypto.randomUUID()];
  const device = await newDevice();
  return {
    accountKey,
    recoveryKey,
    vaultKey,
    device: device.keys,
    request: {
      registrationId: crypto.randomUUID(),
      email,
      accountId,
      authKey: base64Url(await deriveAuthKey(accountKey)),
      recoveryKeyWrap: base64Url(
        await wrapSecret(
          await wrappingKeyFromRecoveryKey(recoveryKey),
          { account: accountId, target: accountId, version: 1 },
          accountKey,
        ),
      ),
      vault: {
        id: vaultId,
        keyWrap: base64Url(
          await wrapSecret(
            await wrappingKeyFromAccountKey(accountKey),
            { account: accountId, target: vaultId, version: 1 },
            vaultKey,
          ),
        ),
      },
      device: device.request,
    },
  };
}

/** コードで入って登録するところまで済ませる */
export async function register(
  server: Server,
  sent: SentMail[],
  email = ALLOWED,
): Promise<{ browser: Browser; account: Account }> {
  const browser = new Browser(server);
  await browser.signIn(sent, email);
  const account = await newAccount(email);
  await sessionOf(await browser.post('/api/registration', account.request));
  return { browser, account };
}

/** 共有の保管庫と、その人の鍵の包みを置く */
export async function openHousehold(accountId: string): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO vaults VALUES (?, 'household', 1, 0, NULL, 0)").bind(id),
    env.DB.prepare("INSERT INTO vault_key_wraps VALUES ('account', ?, ?, 1, 'x', 0)").bind(
      accountId,
      id,
    ),
  ]);
  return id;
}

export interface Passkey {
  authenticator: Authenticator;
  /** この認証器の PRF の出力 */
  prf: PrfOutput;
}

export async function newPasskey(signCount = 0): Promise<Passkey> {
  return {
    authenticator: await Authenticator.create({ signCount }),
    prf: toPrfOutput(crypto.getRandomValues(new Uint8Array(32))),
  };
}

/** パスキーを足す要求を組み立てる */
export async function passkeyRequest(
  { accountKey, request: { accountId, authKey } }: Account,
  { authenticator, prf }: Passkey,
  challenge: string,
  overrides?: Parameters<Authenticator['attest']>[1],
): Promise<AddPasskeyRequest> {
  const context = { account: accountId, target: authenticator.id, version: 1 };
  return {
    authKey,
    challenge,
    passkey: await authenticator.attest(challenge, overrides),
    label: 'iphone',
    keyWrap: base64Url(await wrapSecret(await wrappingKeyFromPrf(prf), context, accountKey)),
  };
}

/** 開いたブラウザで、パスキーを足すところまで済ませる */
export async function addPasskey(
  browser: Browser,
  account: Account,
  signCount = 0,
): Promise<Passkey> {
  const passkey = await newPasskey(signCount);
  const body = await passkeyRequest(account, passkey, await browser.passkeyChallenge());
  expect((await browser.addPasskey(body)).status).toBe(204);
  return passkey;
}

/** 覚えた端末の署名で開く要求を組み立てる */
export async function signUnlock(
  session: SessionResponse,
  account: Account,
  challenge: string,
  overrides: { account?: string; device?: string; session?: string } = {},
) {
  if (session.state === 'registration' || !account.request.device) throw new Error('unexpected');
  const deviceId = account.request.device.id;
  const signature = await signDeviceProof(account.device.privateKey, {
    purpose: 'unlock',
    account: session.accountId,
    device: deviceId,
    session: session.sessionId,
    ...overrides,
    challenge: bytesOf(challenge),
  });
  return { deviceId, challenge, signature: base64Url(signature) };
}

export async function count(table: string, where = '1'): Promise<number> {
  const row = await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).first<{
    n: number;
  }>();
  return row?.n ?? -1;
}

/** すべての表の中身。書いてはいけないものがないかを見る */
export async function dump(): Promise<string> {
  const tables = await env.DB.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'",
  ).all<{ name: string }>();
  const rows = await Promise.all(
    tables.results.map(({ name }) => env.DB.prepare(`SELECT * FROM ${name}`).all()),
  );
  return JSON.stringify(rows.map(({ results }) => results));
}
