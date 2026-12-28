// 通知のテストの道具。通知のサービスの代わりに、届いた宛先を溜める
import {
  type PutReminderDaysRequest,
  reminderResponseSchema,
  type ReminderResponse,
} from '@torisetsu/contract/reminder';
import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { expect, vi } from 'vitest';
import worker from '../../src/app/index.ts';
import { readEmailKeys } from '../../src/app/settings.ts';
import { endpointProtector } from '../../src/contexts/reminder/infrastructure/endpoint-protector.ts';
import { type Browser, ORIGIN, type Server } from './client.ts';

export const REMINDER = '/api/reminder';
export const SUBSCRIPTION = `${REMINDER}/subscription`;
export const daysOf = (vault: string) => `${REMINDER}/vaults/${vault}/days`;
export const endpointOf = (name: string) => `https://web.push.apple.com/${name}`;

/** 日本の、その日の 7:23 と 8:23 */
export const first = (day: string) => Date.parse(`${day}T07:23:00+09:00`);
export const second = (day: string) => Date.parse(`${day}T08:23:00+09:00`);

export function send(browser: Browser, method: string, path: string, body: unknown = {}) {
  return browser.send(path, {
    method,
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** @param more `signals` を付けると、リマインダーの合図も受ける */
export const subscribe = (
  browser: Browser,
  name: string,
  mutedVaultIds: string[] = [],
  more: { readonly signals?: boolean } = {},
) => send(browser, 'PUT', SUBSCRIPTION, { endpoint: endpointOf(name), mutedVaultIds, ...more });

export const putDays = (
  browser: Browser,
  vault: string,
  days: string[],
  overrides: Partial<PutReminderDaysRequest> = {},
) => send(browser, 'PUT', daysOf(vault), { generation: 1, change: 0, days, ...overrides });

export async function view(browser: Browser): Promise<ReminderResponse> {
  const response = await browser.get(REMINDER);
  expect(response.status).toBe(200);
  return reminderResponseSchema.parse(await response.json());
}

/** 通知のサービス。宛先の終わりの名前ごとに、応答を決められる */
export function pushService(statusOf: (name: string) => number = () => 201) {
  const sent: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const { url } = new Request(input);
    const name = url.slice(url.lastIndexOf('/') + 1);
    sent.push(name);
    return Promise.resolve(new Response(null, { status: statusOf(name) }));
  });
  /** 前に見てから届いたもの */
  const arrived = () => sent.splice(0).sort();
  return { arrived };
}

/** 朝の 1 回。出たログを返す */
export async function runAt(server: Server, scheduledTime: number): Promise<string[]> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  await worker.scheduled(createScheduledController({ scheduledTime, cron: '' }), server.env);
  const lines = [...log.mock.calls, ...error.mock.calls].map((line) => line.join(' '));
  log.mockRestore();
  error.mockRestore();
  return lines;
}

export async function storedDays(vault: string): Promise<string[] | undefined> {
  const row = await env.DB.prepare('SELECT days FROM reminder_days WHERE vault_id = ?')
    .bind(vault)
    .first<{ days: string }>();
  return row ? (JSON.parse(row.days) as string[]) : undefined;
}

/** 1 人に、端末と宛先を直接足す。1 日の上限も、1 人 10 台の上限も通らない */
export async function addDevices(
  accountId: string,
  names: readonly string[],
  lastSentOn: string,
  signals: 0 | 1 = 0,
) {
  const protector = endpointProtector(readEmailKeys(env).encryption);
  const statements = await Promise.all(
    names.map(async (name, index) => {
      const id = crypto.randomUUID();
      const { ciphertext, keyVersion } = await protector.seal(endpointOf(name), id);
      return [
        env.DB.prepare("INSERT INTO devices VALUES (?, ?, 'x', 'iphone', 0, 0, NULL)").bind(
          id,
          accountId,
        ),
        env.DB.prepare(
          "INSERT INTO push_subscriptions VALUES (?, ?, ?, '[]', ?, NULL, 0, ?, ?, NULL)",
        ).bind(id, ciphertext, keyVersion, lastSentOn, index, signals),
      ];
    }),
  );
  await env.DB.batch(statements.flat());
}
