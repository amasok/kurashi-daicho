import { MAX_REMINDER_DAYS, MAX_SIGNAL_PEOPLE } from '@torisetsu/domain/reminder';
import { describe, expect, it } from 'vitest';
import { accepts, ID, ids, OTHER, without } from '../test-support.ts';
import {
  completeSignalRequestSchema,
  currentSignalsResponseSchema,
  MAX_MUTED_VAULTS,
  putReminderDaysRequestSchema,
  putSubscriptionRequestSchema,
  reminderResponseSchema,
  signalScheduleSchema,
  signalsQuerySchema,
  signalsResponseSchema,
} from './index.ts';

const weekly = {
  ...{ repeat: 'weekly', time: '07:15', from: 0, again: 1 },
  ...{ to: [OTHER, ID, ID], weekdays: [4, 1, 1] },
};

describe('通知の宛先', () => {
  const put = { endpoint: 'https://fcm.googleapis.com/fcm/send/made-up', mutedVaultIds: [] };
  const accepted = (change: object) => accepts(putSubscriptionRequestSchema, { ...put, ...change });

  // 前の Service Worker に合図を送ると、違う文を出す
  it('合図を受けられるかを書かない前の画面は、書かないまま渡す', () => {
    expect(putSubscriptionRequestSchema.parse(put)).not.toHaveProperty('signals');
    expect(accepted({ signals: true })).toBe(true);
    expect(accepted({ signals: null })).toBe(false);
  });

  it('決まったホストのほかには送らない', () => {
    expect(accepted({ endpoint: 'https://example.com/fcm/send/made-up' })).toBe(false);
    expect(accepted({ endpoint: put.endpoint.replace('https', 'http') })).toBe(false);
  });

  it('切った保管庫は、重ならずに上限まで', () => {
    expect(accepted({ mutedVaultIds: ids(MAX_MUTED_VAULTS) })).toBe(true);
    expect(accepted({ mutedVaultIds: ids(MAX_MUTED_VAULTS + 1) })).toBe(false);
    expect(accepted({ mutedVaultIds: [ID, ID] })).toBe(false);
  });
});

describe('知らせる日', () => {
  const put = { generation: 1, change: 0, days: ['2028-02-29'] };

  it('記録がまだなければ番号は 0。日がなければ空と書く', () => {
    expect(accepts(putReminderDaysRequestSchema, put)).toBe(true);
    expect(accepts(putReminderDaysRequestSchema, { ...put, days: [] })).toBe(true);
    expect(accepts(putReminderDaysRequestSchema, without(put, 'days'))).toBe(false);
    expect(accepts(putReminderDaysRequestSchema, { ...put, change: -1 })).toBe(false);
  });

  it.each(['2027-02-29', '2027-13-01', '2027-1-1', '2027-01-01T00:00', ''])(
    '暦にない日 %j は断る',
    (day) => {
      expect(accepts(putReminderDaysRequestSchema, { ...put, days: [day] })).toBe(false);
    },
  );

  it('上限の数まで', () => {
    const days = (length: number) => ({ ...put, days: Array<string>(length).fill('2027-01-01') });
    expect(accepts(putReminderDaysRequestSchema, days(MAX_REMINDER_DAYS))).toBe(true);
    expect(accepts(putReminderDaysRequestSchema, days(MAX_REMINDER_DAYS + 1))).toBe(false);
  });

  it('サーバーに並びがないことと、答えのないことを分ける', () => {
    const answer = (vault: object) => ({
      ...{ enabled: true, publicKey: null, subscription: null },
      vaults: [vault],
    });
    const vault = { id: ID, wanted: true, current: null };
    expect(accepts(reminderResponseSchema, answer(vault))).toBe(true);
    expect(accepts(reminderResponseSchema, answer(without(vault, 'current')))).toBe(false);
  });
});

describe('合図の決まり', () => {
  // 送り直しかどうかを、JSON の文字列で比べる
  it('並びと重なりが違っても、同じ決まりなら同じ JSON になる', () => {
    const { time, repeat, ...rest } = weekly;
    const other = { ...rest, weekdays: [1, 4], to: [ID, OTHER], repeat, time };
    const [first, second] = [weekly, other].map((value) =>
      JSON.stringify(signalScheduleSchema.parse(value)),
    );
    expect(first).toBe(second);
  });

  it.each([
    ['知らない繰り返し', { repeat: 'yearly' }],
    ['曜日のない毎週', { weekdays: [] }],
    ['ない曜日', { weekdays: [7] }],
    ['15 分刻みでない時刻', { time: '07:10' }],
    ['相手がいない', { to: [] }],
    ['相手が多すぎる', { to: ids(MAX_SIGNAL_PEOPLE + 1) }],
    ['文が付いている', { title: '薬を飲む' }],
  ])('%sなら、送るときに断る', (_, change) => {
    expect(accepts(signalScheduleSchema, { ...weekly, ...change })).toBe(false);
  });

  it('受け取るときは、知らない決まりの 1 つだけを null にし、ほかは読む', () => {
    const signal = (id: string, schedule: unknown) => ({ id, schedule, doneThrough: null });
    const page = {
      ...{ enabled: true, accountId: ID },
      vaults: [{ id: ID, signals: [signal(ID, { repeat: 'yearly' }), signal(OTHER, weekly)] }],
    };
    const [vault] = signalsResponseSchema.parse(page).vaults;
    expect(vault?.signals.map(({ id, schedule }) => [id, schedule?.repeat ?? null])).toEqual([
      [ID, null],
      [OTHER, 'weekly'],
    ]);
  });

  it('後のサーバーが決まりに項目を足しても、読める', () => {
    const signals = [{ id: ID, schedule: { ...weekly, 足した項目: 1 }, doneThrough: 1 }];
    const page = { enabled: true, accountId: ID, vaults: [{ id: ID, signals }], 足した項目: 1 };
    const [vault] = signalsResponseSchema.parse(page).vaults;
    expect(vault?.signals[0]?.schedule).toEqual(signalScheduleSchema.parse(weekly));
  });
});

it('いま知らせているものだけを聞けるのは、1 と書いたときだけ', () => {
  expect(signalsQuerySchema.parse({})).toEqual({});
  expect(accepts(signalsQuerySchema, { now: '1' })).toBe(true);
  expect(accepts(signalsQuerySchema, { now: '0' })).toBe(false);
});

it('Service Worker への答えは、項目が足されても読める。期限の日かは、書き忘れとは分ける', () => {
  const answer = {
    ...{ enabled: true, accountId: ID, deadlines: false },
    vaults: [{ id: ID, signals: [{ id: ID, version: 1 }] }],
  };
  expect(currentSignalsResponseSchema.parse({ ...answer, 足した項目: 1 })).toEqual(answer);
  expect(accepts(currentSignalsResponseSchema, without(answer, 'deadlines'))).toBe(false);
});

it('「やった」は、どの回までかを必ず書く', () => {
  expect(accepts(completeSignalRequestSchema, { through: 0 })).toBe(true);
  for (const request of [{}, { through: null }, { through: -1 }, { through: '1' }]) {
    expect(accepts(completeSignalRequestSchema, request)).toBe(false);
  }
});
