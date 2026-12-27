// メールアドレスの変更と退会のテストの道具
import { requestEmailCodeResponseSchema } from '@torisetsu/contract/identity';
import { expect } from 'vitest';
import { type Account, type Browser, type captureMail, OTHER_ALLOWED } from './client.ts';

type Sent = ReturnType<typeof captureMail>;

export const CHANGE = '/api/identity/email-change';
export const CHANGE_CODES = `${CHANGE}/codes`;
export const CHECK = `${CHANGE_CODES}/verify`;
export const WITHDRAW = '/api/identity/withdraw';

export interface Requested {
  requestId: string;
  code: string;
}

/** 新しいアドレスでコードを申し込み、届いたコードを受け取る */
export async function askChange(
  browser: Browser,
  sent: Sent,
  email = OTHER_ALLOWED,
): Promise<Requested> {
  const response = await browser.post(CHANGE_CODES, { email });
  expect(response.status).toBe(202);
  const { requestId } = requestEmailCodeResponseSchema.parse(await response.json());
  return { requestId, code: sent.at(-1)?.code ?? '' };
}

export const change = (
  browser: Browser,
  account: Account,
  requested: Requested,
  email = OTHER_ALLOWED,
) => browser.post(CHANGE, { ...requested, email, authKey: account.request.authKey });

export const withdraw = (browser: Browser, account: Account) =>
  browser.post(WITHDRAW, { authKey: account.request.authKey });
