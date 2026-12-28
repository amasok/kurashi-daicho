// Cron で呼ばれた時刻ごとに、何をするか
import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import worker from '../src/app/index.ts';
import { count } from './support/client.ts';

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 28);

const runAt = (scheduledTime: number) =>
  worker.scheduled(createScheduledController({ scheduledTime, cron: '' }), env);

/** 期限の切れた行を 1 つ置き、その時刻に呼ぶと消えるか */
async function cleansAt(time: number): Promise<boolean> {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO challenges VALUES ('expired', 'device-status', NULL, 1000)",
  ).run();
  await runAt(time);
  return (await count('challenges')) === 0;
}

describe('片付けの時刻', () => {
  it('1 日のどの分に呼ばれても、片付けるのは日本の 3:23 の 1 回だけ', async () => {
    const cleaned: string[] = [];
    for (let minute = 0; minute < 24 * 60; minute += 1) {
      const time = START + minute * MINUTE;
      if (await cleansAt(time)) cleaned.push(new Date(time).toISOString());
    }
    expect(cleaned).toEqual(['2026-12-28T18:23:00.000Z']);
  });

  it('年の終わりでも月の終わりでも、毎日片付ける', async () => {
    for (const day of ['2026-12-31', '2027-01-01', '2027-02-28', '2027-03-01']) {
      expect(await cleansAt(Date.parse(`${day}T18:23:00Z`))).toBe(true);
    }
  });
});
