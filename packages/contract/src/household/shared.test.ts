import { describe, expect, it } from 'vitest';
import { listProductsResponseSchema } from '../library/index.ts';
import { sharedEventsResponseSchema, sharedResponseSchema } from './index.ts';

const ID = '00000000-0000-4000-8000-000000000001';
const sealed = `AQ${'A'.repeat(40)}`;
const wrap = `AQ${'A'.repeat(80)}`;
const name = { content: sealed, keyVersion: 1, version: 1 };
const member = { accountId: ID, name, role: 'view', joinedAt: 1, agentAllowed: true };
const request = { accountId: ID, content: sealed, requestedAt: 1, nameVersion: 0 };
const invite = { id: ID, keyVersion: 1, secret: wrap, role: 'edit', expiresAt: 1, request };
const household = {
  ...{ id: ID, keyVersion: 1, managerId: ID, term: 1, name, latestChange: 0, products: 0 },
  keyWrap: { kind: 'shared', wrap },
  notes: { version: 1, term: 1, content: sealed },
  members: [member],
  invites: [invite],
  previousKeys: [{ keyVersion: 2, previousVersion: 1, key: wrap }],
  ...{ needsNewKey: false, needsCheck: false, versionFloor: 0, managerDetachedBy: null },
  left: [{ accountId: ID, name }],
  roster: { version: 1, term: 1, keyVersion: 1, content: sealed, seal: wrap },
  directInvites: [{ id: ID, accountId: ID, role: 'view', expiresAt: 1 }],
  handover: { id: ID, accountId: ID, expiresAt: 1, acceptedAt: null },
  handoverMessages: [
    {
      ...{ term: 2, managerId: ID, keyVersion: 1, content: sealed },
      takeover: {
        roster: { version: 1, term: 1, keyVersion: 1, content: sealed, seal: wrap },
        keyWrap: { kind: 'member', wrap },
      },
    },
  ],
  successor: ID,
  takeover: { id: ID, requestedAt: 1, readyAt: null },
  ...{ agentAccess: true, agentPeople: true },
};
const received = {
  ...{ id: ID, householdId: ID, managerId: ID, term: 1, role: 'view', keyVersion: 1 },
  ...{ content: sealed, keyWrap: wrap, expiresAt: 1, members: 1, notesVersion: 0, nameVersion: 0 },
  agentAccess: true,
};
const response = {
  enabled: true,
  households: [household],
  ended: [{ id: ID, endedAt: 1, reason: null }],
  received: [received],
  contacts: { version: 1, content: sealed },
};
const event = {
  id: ID,
  kind: 'joined',
  accountId: ID,
  createdAt: 1,
  keyVersion: 1,
  content: sealed,
};

/** どのオブジェクトにも、知らない項目を足す */
function withUnknown(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withUnknown);
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value).map(([key, inner]) => [key, withUnknown(inner)]);
  return { ...Object.fromEntries(entries), 知らない項目: { a: 1 } };
}

describe('後の段で、応答に足しても、前の画面が読める', () => {
  it('知らない項目は、どこにあっても捨てる', () => {
    expect(sharedResponseSchema.parse(response)).toEqual(response);
    expect(sharedResponseSchema.parse(withUnknown(response))).toEqual(response);
  });

  it('名簿と名前の招待を知らない、前のサーバーの応答も読む', () => {
    const before = { ...household, roster: undefined, directInvites: undefined };
    const { enabled, ended } = response;
    expect(sharedResponseSchema.parse({ enabled, ended, households: [before] })).toMatchObject({
      households: [{ roster: null, directInvites: [] }],
      ...{ received: [], contacts: null },
    });
  });

  it('オーナーの引き継ぎを知らない、前のサーバーの応答も読む', () => {
    const [message] = household.handoverMessages;
    const before = {
      ...{ ...household, successor: undefined, takeover: undefined },
      handoverMessages: [{ ...message, takeover: undefined }],
    };
    expect(sharedResponseSchema.parse({ ...response, households: [before] })).toMatchObject({
      households: [{ successor: null, takeover: null, handoverMessages: [{ takeover: null }] }],
    });
  });

  it('知らない種類の知らせは飛ばし、知っているものは読む', () => {
    const events = [event, { kind: 'made-up', to: ID }, { ...event, extra: 1 }];
    expect(sharedEventsResponseSchema.parse({ events, more: false })).toEqual({
      events: [event, event],
    });
  });

  it('知っている種類の、形の違う知らせは断る', () => {
    const broken = { events: [{ ...event, content: 'x' }] };
    expect(sharedEventsResponseSchema.safeParse(broken).success).toBe(false);
  });

  it('保管庫の一覧も、知らない項目を捨てて読む', () => {
    const state = { id: ID, version: 1, change: 1, changedAt: 1 };
    const page = {
      generation: 1,
      more: false,
      products: [
        { ...state, keyVersion: 1, record: sealed, deletedAt: null },
        { ...state, record: null },
      ],
    };
    expect(listProductsResponseSchema.parse(withUnknown(page))).toEqual(page);
  });

  it('知らない理由は、理由が分からないものとして読み、一覧ごとは断らない', () => {
    const newer = {
      ...response,
      households: [{ ...household, managerDetachedBy: 'made-up' }],
      ended: [{ id: ID, endedAt: 1, reason: 'made-up' }],
    };
    expect(sharedResponseSchema.parse(newer)).toMatchObject({
      households: [{ managerDetachedBy: null }],
      ended: [{ reason: null }],
    });
  });

  // 分からないまま「できる」と読むと、サーバーが断る操作を画面に出す
  it('知らない権限や、印のない人の数は、読んだことにしない', () => {
    const broken = [
      { ...household, members: [{ ...member, role: 'made-up' }] },
      { ...household, needsNewKey: undefined },
      { ...household, needsCheck: undefined },
    ];
    for (const one of broken) {
      expect(sharedResponseSchema.safeParse({ ...response, households: [one] }).success).toBe(
        false,
      );
    }
    // なければ、端末が控えを消してよいものが分からない
    expect(sharedResponseSchema.safeParse({ ...response, ended: undefined }).success).toBe(false);
  });
});
