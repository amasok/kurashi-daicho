import { describe, expect, it } from 'vitest';
import { countingPeriods, parseAllowlist, parseEmailAddress } from './index.ts';

describe('parseEmailAddress', () => {
  it('前後の空白を除き、小文字にそろえる', () => {
    expect(parseEmailAddress('  User.Name+tag@Example.COM\n')).toBe('user.name+tag@example.com');
  });

  it.each([
    '',
    'user',
    'user@',
    '@example.com',
    'user@example',
    'a@b@example.com',
    'user @example.com',
    'user@example.com,other@example.com',
    'Name <user@example.com>',
    'user@example.com\r\nBcc: other@example.com',
    'ユーザー@example.com',
    `${'a'.repeat(65)}@example.com`,
    `user@${'a'.repeat(250)}.com`,
  ])('%j を断る', (input) => {
    expect(parseEmailAddress(input)).toBeUndefined();
  });
});

describe('parseAllowlist', () => {
  it('カンマで区切り、同じ形にそろえる', () => {
    expect(parseAllowlist(' A@example.com, b@example.com ,')).toEqual([
      'a@example.com',
      'b@example.com',
    ]);
  });

  it.each([undefined, '', ' ', ',', '*', '@example.com'])('%j は、だれも許さない', (text) => {
    expect(parseAllowlist(text)).toEqual([]);
  });
});

describe('countingPeriods', () => {
  it('10 分・UTC の 1 日・UTC の 1 か月で区切る', () => {
    const now = Date.UTC(2026, 11, 31, 23, 59, 59, 999);
    const next = Date.UTC(2027, 0, 1);
    const before = countingPeriods(now);
    const after = countingPeriods(now + 1);

    expect([before.day.name, before.month.name]).toEqual(['day:2026-12-31', 'month:2026-12']);
    expect([after.day.name, after.month.name]).toEqual(['day:2027-01-01', 'month:2027-01']);
    expect(before.tenMinutes.name).not.toBe(after.tenMinutes.name);
    for (const period of Object.values(before)) expect(period.endsAt).toBe(next);
  });
});
