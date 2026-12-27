// 運営者が見る「使える人」のテストの道具
import { type PeopleResponse, peopleResponseSchema } from '@torisetsu/contract/identity';
import { expect } from 'vitest';
import { type Account, ALLOWED, type Browser, captureMail, register, Server } from './client.ts';

export const PEOPLE = '/api/identity/people';
export const REMOVE = `${PEOPLE}/remove`;
/** 秘密の値にはない、画面から足す人 */
export const ADDED = 'added@example.com';

/** 秘密の値には運営者だけを入れ、運営者が登録したところ */
export async function setUpOperator(overrides: ConstructorParameters<typeof Server>[0] = {}) {
  const sent = captureMail();
  const server = new Server({ EMAIL_RECIPIENT_ALLOWLIST: ALLOWED, ...overrides });
  const { browser, account } = await register(server, sent);
  return { sent, server, operator: browser, account };
}

export const add = (browser: Browser, account: Account, email = ADDED) =>
  browser.post(PEOPLE, { authKey: account.request.authKey, email });

export async function allow(browser: Browser, account: Account, email = ADDED): Promise<void> {
  expect((await add(browser, account, email)).status).toBe(204);
}

export async function peopleOf(browser: Browser): Promise<PeopleResponse> {
  const response = await browser.get(PEOPLE);
  expect(response.status).toBe(200);
  return peopleResponseSchema.parse(await response.json());
}

export async function personOf(browser: Browser, email = ADDED) {
  return (await peopleOf(browser)).people.find((person) => person.email === email);
}

/** 一覧で見た ID で外す */
export async function removeListed(browser: Browser, email = ADDED): Promise<Response> {
  const id = (await personOf(browser, email))?.removableId;
  if (!id) throw new Error('not removable');
  return browser.post(REMOVE, { id });
}
