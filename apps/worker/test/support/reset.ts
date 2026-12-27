// 作り直しのテストの道具
import {
  accountStandingSchema,
  openableAccountsResponseSchema,
  resetResponseSchema,
  type ConfirmResetRequest,
} from '@torisetsu/contract/identity';
import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import worker from '../../src/app/index.ts';
import {
  type Account,
  ALLOWED,
  Browser,
  type captureMail,
  newAccount,
  register,
  type Server,
  sessionOf,
} from './client.ts';

type Sent = ReturnType<typeof captureMail>;

export const DAY = 24 * 60 * 60_000;
export const RESET = '/api/identity/reset';
export const CONFIRM = '/api/registration/reset';
export const ACCOUNTS = '/api/identity/accounts';
export const SELECT = `${ACCOUNTS}/select`;
export const STANDING = '/api/identity/standing';
export const RESTORE = '/api/identity/restore';
export const AUTH_KEY = '/api/identity/unlock/auth-key';

/** コードの知らせを除いた、知らせの件名 */
export const subjects = (sent: Sent) =>
  sent.map(({ body }) => body.subject).filter((subject) => subject !== 'くらし台帳の確認コード');

export const resetOf = async (browser: Browser) =>
  resetResponseSchema.parse(await (await browser.get(RESET)).json());
export const standingOf = async (browser: Browser) =>
  accountStandingSchema.parse(await (await browser.get(STANDING)).json());
export const accountsOf = async (browser: Browser) =>
  openableAccountsResponseSchema.parse(await (await browser.get(ACCOUNTS)).json()).accounts;
export const statusOf = async (browser: Browser) =>
  (await browser.get('/api/identity/session')).status;

/** 新しいブラウザで、メールのコードを入れるところまで進む */
export async function enter(server: Server, sent: Sent, email = ALLOWED): Promise<Browser> {
  const browser = new Browser(server);
  await browser.signIn(sent, email);
  return browser;
}

/** 復旧キーなどで AK を開いた人として、鍵を開く */
export const unlock = (browser: Browser, account: Account) =>
  browser.post(AUTH_KEY, { authKey: account.request.authKey, device: null });

/** 同じアドレスの、ほかのアカウントを選んで鍵を開く */
export async function openAccount(server: Server, sent: Sent, account: Account): Promise<Browser> {
  const browser = await enter(server, sent);
  const { accountId } = account.request;
  await sessionOf(await browser.post(SELECT, { accountId }));
  await sessionOf(await unlock(browser, account));
  return browser;
}

/** 作り直された後に、メールのコードで入り直して、前のアカウントを開く。付け戻せるのは、このセッションから */
export function comeBack(server: Server, sent: Sent, account: Account): Promise<Browser> {
  // 1 つのアドレスに送れるのは 10 分に 3 通まで
  server.time += 10 * 60_000;
  return openAccount(server, sent, account);
}

/** メールのコードだけで入った人が申し込む */
export async function requestReset(server: Server, sent: Sent, email = ALLOWED): Promise<void> {
  const browser = await enter(server, sent, email);
  expect((await browser.post(RESET)).status).toBe(204);
}

export async function resetBody(): Promise<{ account: Account; body: ConfirmResetRequest }> {
  const account = await newAccount();
  const { registrationId, accountId, authKey, recoveryKeyWrap, vault, device } = account.request;
  return {
    account,
    body: { registrationId, accountId, authKey, recoveryKeyWrap, vault, device },
  };
}

/** 新しい鍵で確定する */
export async function confirmReset(server: Server, sent: Sent) {
  const browser = await enter(server, sent);
  const { account, body } = await resetBody();
  await sessionOf(await browser.post(CONFIRM, body));
  return { browser, account };
}

/** 登録し、だれも鍵を開かないまま 7 日待って、作り直すところまで済ませる */
export async function remake(server: Server, sent: Sent) {
  const before = await register(server, sent);
  await requestReset(server, sent);
  server.time += 7 * DAY;
  const after = await confirmReset(server, sent);
  return { before, after };
}

/** 1 日 1 回の処理 */
export async function runDaily(server: Server, scheduledTime = server.time): Promise<void> {
  await worker.scheduled(createScheduledController({ scheduledTime, cron: '' }), server.env);
}

/** すべての行。表の名前ごとに分ける */
export async function rowsOf(tables: readonly string[]): Promise<Record<string, unknown[]>> {
  const rows: Record<string, unknown[]> = {};
  for (const table of tables) {
    rows[table] = (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results;
  }
  return rows;
}
