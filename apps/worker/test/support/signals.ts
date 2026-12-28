// リマインダーの合図のテストの道具 (docs/stage-8.md)
import {
  type CurrentSignalsResponse,
  currentSignalsResponseSchema,
  type SignalsResponse,
  signalsResponseSchema,
} from '@torisetsu/contract/reminder';
import type { SignalSchedule } from '@torisetsu/domain/reminder';
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import type { Browser, Server } from './client.ts';
import { Library } from './library.ts';
import { REMINDER, runAt, subscribe } from './reminder.ts';

export const ON = { TODO_ENABLED: 'true' };
export const SIGNALS = `${REMINDER}/signals`;
export const HOUR = 60 * 60_000;

/** 日本の日時 */
export const at = (text: string) => Date.parse(`${text.replace(' ', 'T')}:00+09:00`);

export const newSchedule = (fields: object = {}) =>
  ({
    ...{ repeat: 'daily', time: '07:15', from: 0, again: 1, to: 'all' },
    ...fields,
  }) as SignalSchedule;

export const addSignal = (browser: Browser, vault: string, fields: object = {}) =>
  new Library(browser, vault).add({ signal: newSchedule(fields) });

export const complete = (browser: Browser, vault: string, record: string, through: number) =>
  browser.post(`${SIGNALS}/${vault}/${record}/done`, { through });

export async function signalsOf(browser: Browser): Promise<SignalsResponse> {
  const response = await browser.get(SIGNALS);
  expect(response.status).toBe(200);
  return signalsResponseSchema.parse(await response.json());
}

export async function ringingOf(browser: Browser): Promise<CurrentSignalsResponse> {
  const response = await browser.get(`${SIGNALS}?now=1`);
  expect(response.status).toBe(200);
  return currentSignalsResponseSchema.parse(await response.json());
}

/** 合図を受ける端末にする */
export async function receive(browser: Browser, name: string, muted: string[] = []) {
  expect((await subscribe(browser, name, muted, { signals: true })).status).toBe(204);
}

/** 日本のその時刻に、Cron が呼ばれる。サーバーの時計も合わせる */
export function tick(server: Server, text: string): Promise<string[]> {
  server.time = at(text);
  return runAt(server, server.time);
}

export interface Row {
  readonly record_id: string;
  readonly schedule: string;
  readonly done_through: number | null;
  readonly round_at: number | null;
  readonly sent: number;
  readonly next_at: number | null;
}

export const rowOf = (record: string) =>
  env.DB.prepare('SELECT * FROM reminder_signals WHERE record_id = ?').bind(record).first<Row>();
