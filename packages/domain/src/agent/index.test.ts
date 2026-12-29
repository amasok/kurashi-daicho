import { describe, expect, it } from 'vitest';
import {
  AGENT_IDLE_DAYS,
  agentIdlesAt,
  agentPauseOf,
  type AgentTimes,
  agentUseDay,
  countryName,
  isCountry,
  loosensIdle,
  oldestAgentUseDay,
} from './index.ts';

const DAY = 24 * 60 * 60_000;
const CREATED = Date.UTC(2026, 11, 1, 23, 59);
const times = (changes: Partial<AgentTimes> = {}): AgentTimes => ({
  ...{ createdAt: CREATED, lastUsedOn: null, resumedAt: null, pausedAt: null, idleDays: 14 },
  ...changes,
});

describe('使わなければ止まる時刻', () => {
  it.each(AGENT_IDLE_DAYS)('作ってから %i 日ちょうどで止まる', (idleDays) => {
    const at = CREATED + idleDays * DAY;
    expect(agentPauseOf(times({ idleDays }), at - 1)).toBeNull();
    expect(agentPauseOf(times({ idleDays }), at)).toEqual({ by: 'idle', since: at });
  });

  it('使った日は、その日 (UTC) の終わりから数える。日の終わりに使っても、早く止まらない', () => {
    const used = times({ lastUsedOn: '2026-12-10', idleDays: 3 });
    expect(agentIdlesAt(used)).toBe(Date.UTC(2026, 11, 14));
    // 23:59:59.999 に使ったとしても、3 日より後
    expect(Date.UTC(2026, 11, 14) - (Date.UTC(2026, 11, 11) - 1)).toBeGreaterThan(3 * DAY);
  });

  it('使った日・作った日・再開した日の、いちばん新しいものから数える', () => {
    const resumedAt = Date.UTC(2026, 11, 20, 5);
    expect(agentIdlesAt(times({ lastUsedOn: '2026-12-10', resumedAt }))).toBe(resumedAt + 14 * DAY);
    expect(agentIdlesAt(times({ lastUsedOn: '2026-12-25', resumedAt }))).toBe(
      Date.UTC(2026, 11, 26) + 14 * DAY,
    );
    expect(agentIdlesAt(times({ lastUsedOn: '2026-11-01' }))).toBe(CREATED + 14 * DAY);
  });

  it('自動で止めないなら、いつまでも止まらない。人が止めたものは、日数によらず止まっている', () => {
    expect(agentPauseOf(times({ idleDays: null }), CREATED + 1_000 * DAY)).toBeNull();
    const paused = times({ idleDays: null, pausedAt: CREATED + 1 });
    expect(agentPauseOf(paused, CREATED + 2)).toEqual({ by: 'person', since: CREATED + 1 });
  });
});

it.each([
  [14, 30, true],
  [14, null, true],
  [14, 7, false],
  [14, 14, false],
  [null, 30, false],
  [null, null, false],
] as const)('%s 日から %s 日への変更は、長くするか: %s', (from, to, expected) => {
  expect(loosensIdle(from, to)).toBe(expected);
});

describe('国', () => {
  it.each([
    ['JP', '日本', true],
    ['US', 'アメリカ', true],
    ['XX', '分からない国', false],
    ['T1', 'Tor（発信元を隠す仕組み）', false],
    ['', '分からない国', false],
    ['USA', '分からない国', false],
  ])('%s は「%s」。いつもの国にできるか: %s', (code, name, expected) => {
    expect(countryName(code)).toBe(name);
    expect(isCountry(code)).toBe(expected);
  });
});

it('使った記録の日は、日本の日付。今日を入れて 30 日を残す', () => {
  const midnight = Date.UTC(2026, 11, 29, 15);
  expect([agentUseDay(midnight - 1), agentUseDay(midnight)]).toEqual(['2026-12-29', '2026-12-30']);
  expect(oldestAgentUseDay(midnight)).toBe('2026-12-01');
});
