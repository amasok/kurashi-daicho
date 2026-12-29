import { describe, expect, it } from 'vitest';
import { dateInJapan, parseCalendarDate } from './calendar-date.ts';
import { date, id, product } from './test-support.ts';
import { nearestWarranty, warrantyExpiry, warrantyState } from './warranty.ts';

describe('日付', () => {
  it.each(['2026-03-14', '2024-02-29', '2000-02-29', '1900-01-01', '2999-12-31'])(
    '%s を受け取る',
    (text) => {
      expect(parseCalendarDate(text)).toBe(text);
    },
  );

  it.each([
    '',
    '2026-3-14',
    '2026-02-29',
    '1900-02-29',
    '2026-04-31',
    '2026-00-10',
    '2026-13-01',
    '2026-01-00',
    '0099-01-01',
    '3000-01-01',
    '2026-03-14T00:00:00Z',
    '2026-03-14\n',
    '２０２６-03-14',
  ])('%j を断る', (text) => {
    expect(parseCalendarDate(text)).toBeUndefined();
  });
});

it('日本の日付は、UTC の 15 時に変わる', () => {
  expect(dateInJapan(Date.UTC(2026, 11, 31, 14, 59, 59, 999))).toBe('2026-12-31');
  expect(dateInJapan(Date.UTC(2026, 11, 31, 15))).toBe('2027-01-01');
  // 記録に入りうる、いちばん端の時刻でも、例外を出さず、比べられる日付になる
  expect([8.64e15, 0, -8.64e15].map(dateInJapan)).toEqual([
    ...['2999-12-31', '1970-01-01', '1900-01-01'],
  ]);
});

describe('保証の期限', () => {
  it.each([
    ['進めた日の前の日', '2026-03-14', 12, '2027-03-13'],
    ['進めた先に同じ日がなければ月末', '2026-08-31', 6, '2027-02-28'],
    ['うるう年の月末', '2027-08-31', 6, '2028-02-29'],
    ['うるう日に始まり、同じ日がない年', '2024-02-29', 12, '2025-02-28'],
    ['うるう日に始まり、同じ日がある年', '2024-02-29', 48, '2028-02-28'],
    ['うるう年の 2 月 29 日の前の日まで', '2027-03-01', 12, '2028-02-29'],
    ['平年の 2 月 28 日に始まる', '2027-02-28', 12, '2028-02-27'],
    ['30 日までの月へ、31 日から', '2026-03-31', 1, '2026-04-30'],
    ['30 日までの月へ、30 日から', '2026-03-30', 1, '2026-04-29'],
    ['31 日までの月へ、30 日から', '2026-04-30', 1, '2026-05-29'],
    ['2 月へ、29 日から', '2026-01-29', 1, '2026-02-28'],
    ['ついたちに始まると、前の月の末日', '2026-04-01', 6, '2026-09-30'],
    ['元日に始まると、大みそか', '2026-01-01', 12, '2026-12-31'],
    ['年をまたぐ', '2026-12-15', 1, '2027-01-14'],
    ['12 月で終わる', '2026-11-15', 1, '2026-12-14'],
  ])('%s: %s から %i か月は %s まで', (_, startsOn, months, expected) => {
    const warranty = { id: id(1), type: 'maker', startsOn: date(startsOn), months } as const;
    expect(warrantyExpiry(warranty, undefined)).toBe(expected);
  });

  it('始まりの日がなければ購入日から数え、どちらもなければ決まらない', () => {
    const warranty = { id: id(1), type: 'maker', months: 12 } as const;
    expect(warrantyExpiry(warranty, date('2026-03-14'))).toBe('2027-03-13');
    expect(warrantyExpiry(warranty, undefined)).toBeUndefined();
    expect(warrantyExpiry({ ...warranty, startsOn: date('2026-04-01') }, date('2026-03-14'))).toBe(
      '2027-03-31',
    );
  });

  it('終わりの日を直接入れたときは、それを使う', () => {
    const warranty = { id: id(1), type: 'extended', endsOn: date('2030-01-31') } as const;
    expect(warrantyExpiry(warranty, date('2026-03-14'))).toBe('2030-01-31');
  });
});

describe('残りの日数', () => {
  it.each([
    ['2026-12-01', 31, 'active'],
    ['2026-12-02', 30, 'expiring'],
    ['2027-01-01', 0, 'expiring'],
    ['2027-01-02', -1, 'expired'],
  ])('期限が 2027-01-01 で、今日が %s なら残り %i 日', (today, daysLeft, phase) => {
    expect(warrantyState(date('2027-01-01'), date(today))).toEqual({
      expiresOn: '2027-01-01',
      daysLeft,
      phase,
    });
  });
});

describe('一覧に出す期限', () => {
  const ending = (...dates: string[]) => ({
    ...product,
    warranties: dates.map(
      (endsOn, index) => ({ id: id(index), type: 'maker', endsOn: date(endsOn) }) as const,
    ),
  });
  const today = date('2026-06-01');

  it('まだ切れていない中で、最も近いものを出す', () => {
    const shown = nearestWarranty(ending('2030-01-01', '2026-05-31', '2026-06-01'), today);
    expect(shown?.expiresOn).toBe('2026-06-01');
  });

  it('すべて終わっていれば最後に終わったもの、保証がなければ何も出さない', () => {
    const shown = nearestWarranty(ending('2025-01-01', '2026-05-31', '2024-01-01'), today);
    expect(shown).toMatchObject({ expiresOn: '2026-05-31', phase: 'expired' });
    expect(nearestWarranty(ending(), today)).toBeUndefined();
  });
});
