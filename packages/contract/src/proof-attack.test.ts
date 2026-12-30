// 鍵を開ける証し (`authKey`) が要る操作。項目が任意になると、セッションだけを持つ人が操作できる。
// 値はどれも架空のもの
import { describe, expect, it } from 'vitest';
import type * as z from 'zod';
import * as agent from './agent/index.ts';
import * as household from './household/index.ts';
import * as identity from './identity/index.ts';
import { bytes, ID, KEY, OTHER, PUBLIC_KEY, WRAP } from './test-support.ts';

const content = bytes(40);
const versioned = { version: 1, content };
const event = { id: ID, content };
const keyed = { ...event, keyVersion: 1 };
const notes = { version: 1, content };
const roster = { ...versioned, seals: [] };
const address = { email: 'hanako@example.com' };
const passkeyId = bytes(16);

/** `authKey` のほかは、そろっている要求 */
const needed: [string, z.ZodType, object][] = [
  ['復旧キーを替える', identity.replaceRecoveryKeyRequestSchema, { version: 1, wrap: WRAP }],
  ['鍵を開く', identity.unlockWithAuthKeyRequestSchema, { device: null }],
  ['付け戻す', identity.restoreAccountRequestSchema, {}],
  ['人を足す', identity.addPersonRequestSchema, address],
  ['待つ人を使えるようにする', identity.approveWaitingRequestSchema, { id: ID }],
  [
    'アドレスを変える',
    identity.changeEmailRequestSchema,
    { ...address, requestId: ID, code: '123456' },
  ],
  ['退会する', identity.withdrawRequestSchema, {}],
  ['端末を外す', identity.removeDeviceRequestSchema, { deviceId: ID }],
  ['ほかのログインを終える', identity.endOtherSessionsRequestSchema, {}],
  [
    'パスキーを足す',
    identity.addPasskeyRequestSchema,
    {
      challenge: KEY,
      passkey: { id: passkeyId, clientDataJSON: 'AAAA', attestationObject: 'AAAA' },
      label: 'mac',
      keyWrap: null,
    },
  ],
  ['パスキーを消す', identity.removePasskeyRequestSchema, { passkeyId }],
  [
    '保管庫を作る',
    household.createHouseholdRequestSchema,
    {
      id: ID,
      keyWrap: WRAP,
      keyPair: { publicKey: PUBLIC_KEY, wrap: WRAP },
      name: content,
      memberName: content,
      notes: content,
    },
  ],
  [
    'リンクで招く',
    household.createSharedInviteRequestSchema,
    { id: ID, keyVersion: 1, lookup: KEY, content, secret: WRAP, role: 'view' },
  ],
  [
    '申し込む',
    household.requestToJoinRequestSchema,
    { lookup: KEY, keyPair: { publicKey: PUBLIC_KEY, wrap: WRAP }, content, notes },
  ],
  [
    '申し込みを認める',
    household.approveRequestSchema,
    { keyVersion: 1, request: content, keyWrap: WRAP, memberName: versioned, notes, event },
  ],
  [
    '鍵を包み直す',
    household.rewrapSharedRequestSchema,
    { keyVersion: 1, keyWrap: WRAP, notes: { ...notes, term: 1 } },
  ],
  [
    '人を外す',
    household.removeMembersRequestSchema,
    {
      ...{ keyVersion: 1, nextKeyVersion: 2, keyWrap: WRAP, previousKey: WRAP },
      ...{ name: versioned, memberName: versioned, notes, members: [], removed: [] },
    },
  ],
  [
    '名前で招く',
    household.createDirectInviteRequestSchema,
    {
      ...{ id: ID, accountId: OTHER, keyVersion: 1, role: 'view', content, keyWrap: WRAP },
      ...{ notes, roster },
    },
  ],
  [
    '名前の招待を受ける',
    household.acceptDirectInviteRequestSchema,
    { keyVersion: 1, keyWrap: WRAP, memberName: versioned, notes, event },
  ],
  ['オーナーを引き受ける', household.acceptHandoverRequestSchema, { id: ID }],
  [
    'オーナーを替える',
    household.completeHandoverRequestSchema,
    {
      ...{ id: ID, accountId: OTHER, keyVersion: 1, term: 2, event },
      messages: [ID, OTHER].map((accountId) => ({ accountId, content })),
    },
  ],
  ['保管庫をなくす', household.disbandRequestSchema, {}],
  ['権限を上げる', household.changeRoleRequestSchema, { role: 'edit', event: keyed }],
  [
    'エージェントをつなぐ',
    agent.createAgentTokenRequestSchema,
    {
      ...{ id: ID, name: content, vaultId: OTHER, keyVersion: 1, lookup: KEY, keyWrap: WRAP },
      ...{ canAdd: false, canDelete: false },
    },
  ],
];

describe('証しが要る操作', () => {
  it.each(needed)('%sは、authKey があれば受け、なければ断る', (_, schema, request) => {
    expect(schema.safeParse({ ...request, authKey: KEY }).error).toBeUndefined();
    for (const authKey of [undefined, null, '', bytes(31), bytes(33)]) {
      expect(schema.safeParse({ ...request, authKey }).success).toBe(false);
    }
  });

  // 読み捨てると、送るつもりのなかったもの (鍵など) がサーバーに届いても気付けない
  it.each(needed)('%sは、知らない項目があれば断る', (_, schema, request) => {
    expect(schema.safeParse({ ...request, authKey: KEY, accountKey: KEY }).success).toBe(false);
  });
});
