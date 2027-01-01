import { MAX_HOUSEHOLD_MEMBERS, MAX_HOUSEHOLD_NAME_LENGTH } from '@torisetsu/domain/household';
import { describe, expect, it } from 'vitest';
import { accepts, bytes, ID, ids, KEY, OTHER, PUBLIC_KEY, without, WRAP } from '../test-support.ts';
import {
  cancelDirectInviteRequestSchema,
  cancelInviteRequestSchema,
  changeRoleRequestSchema,
  chooseSuccessorRequestSchema,
  completeHandoverRequestSchema,
  completeTakeoverRequestSchema,
  createHouseholdRequestSchema,
  createSharedInviteRequestSchema,
  getHouseholdQuerySchema,
  keyPairResponseSchema,
  leaveRequestSchema,
  removeMembersRequestSchema,
  renameRequestSchema,
  requestTakeoverRequestSchema,
  setMemberAgentsRequestSchema,
  setVaultAgentsRequestSchema,
} from './index.ts';

const content = bytes(40);
const versioned = { version: 1, content };
const event = { id: ID, content };
const keyedEvent = { ...event, keyVersion: 1 };
const rosterOf = (members: readonly string[]) => ({
  ...versioned,
  seals: members.map((accountId) => ({ accountId, seal: WRAP })),
});

describe('保管庫を作る', () => {
  const create = {
    ...{ authKey: KEY, id: ID, keyWrap: WRAP, keyPair: { publicKey: PUBLIC_KEY, wrap: WRAP } },
    ...{ name: content, memberName: content, notes: content },
  };
  const accepted = (change: object) =>
    accepts(createHouseholdRequestSchema, { ...create, ...change });

  it('名前の暗号文は、1 文字 3 バイトで上限の長さまで', () => {
    const longest = 29 + MAX_HOUSEHOLD_NAME_LENGTH * 3;
    expect(accepted({ name: bytes(29) })).toBe(false);
    expect(accepted({ name: bytes(longest) })).toBe(true);
    expect(accepted({ name: bytes(longest + 1) })).toBe(false);
    expect(accepted({ name: '架空の家' })).toBe(false);
    // 知らない形式の版は、置いても、だれも開けない
    expect(accepted({ name: bytes(40, 2) })).toBe(false);
  });

  it('名簿の印は、オーナーも入れた全員まで。同じ人には 1 つ', () => {
    expect(accepted({ roster: rosterOf(ids(MAX_HOUSEHOLD_MEMBERS)) })).toBe(true);
    expect(accepted({ roster: rosterOf(ids(MAX_HOUSEHOLD_MEMBERS + 1)) })).toBe(false);
    expect(accepted({ roster: rosterOf([ID, ID]) })).toBe(false);
    // まだ 1 人なので、あとを頼む人は選べない
    expect(accepted({ roster: { ...rosterOf([ID]), successor: ID } })).toBe(false);
  });

  it('秘密鍵を包まずに送ったら断る', () => {
    const keyPair = { ...create.keyPair, privateKey: KEY };
    expect(accepted({ keyPair })).toBe(false);
    // 圧縮した点や、点でないもの
    const publicKey = bytes(65);
    expect(accepted({ keyPair: { ...create.keyPair, publicKey } })).toBe(false);
    expect(accepts(keyPairResponseSchema, { keyPair: null })).toBe(true);
    expect(accepts(keyPairResponseSchema, {})).toBe(false);
  });

  it('招くときの、できることは、決めた言葉だけ', () => {
    const invite = {
      ...{ authKey: KEY, id: ID, keyVersion: 1, lookup: KEY, content, secret: WRAP },
      role: 'view',
    };
    expect(accepts(createSharedInviteRequestSchema, invite)).toBe(true);
    expect(accepts(createSharedInviteRequestSchema, { ...invite, role: 'manager' })).toBe(false);
    expect(accepts(createSharedInviteRequestSchema, without(invite, 'role'))).toBe(false);
  });
});

describe('許しを広げるほうだけ、証しが要る', () => {
  it.each([
    ['権限', changeRoleRequestSchema, { role: 'view' }, { role: 'edit' }],
    [
      '保管庫のエージェント',
      setVaultAgentsRequestSchema,
      { setting: 'access', allowed: false },
      { setting: 'access', allowed: true },
    ],
    ['人のエージェント', setMemberAgentsRequestSchema, { allowed: false }, { allowed: true }],
  ])('%s', (_, schema, narrower, wider) => {
    expect(accepts(schema, { ...narrower, event: keyedEvent })).toBe(true);
    expect(accepts(schema, { ...wider, event: keyedEvent })).toBe(false);
    expect(accepts(schema, { ...wider, event: keyedEvent, authKey: KEY })).toBe(true);
    // 知らせずに変えさせない
    expect(accepts(schema, narrower)).toBe(false);
  });
});

describe('人を外す', () => {
  const removal = {
    ...{ authKey: KEY, keyVersion: 1, nextKeyVersion: 2, keyWrap: WRAP, previousKey: WRAP },
    ...{ name: versioned, memberName: versioned, notes: versioned },
    members: [{ accountId: ID, keyWrap: WRAP, memberName: versioned }],
    removed: [{ accountId: OTHER, event }],
  };

  it('残る人と外す人が重なったら断る。外す人はいなくてもよい', () => {
    expect(accepts(removeMembersRequestSchema, removal)).toBe(true);
    expect(accepts(removeMembersRequestSchema, { ...removal, removed: [] })).toBe(true);
    const both = { ...removal, removed: [{ accountId: ID, event }] };
    expect(accepts(removeMembersRequestSchema, both)).toBe(false);
    const twice = { ...removal, members: [...removal.members, ...removal.members] };
    expect(accepts(removeMembersRequestSchema, twice)).toBe(false);
  });

  it('残る人を書き忘れたら、だれも残らないとは読まずに断る', () => {
    expect(accepts(removeMembersRequestSchema, without(removal, 'members'))).toBe(false);
  });

  it('抜けるとき、鍵を開けなければ null と書く。書き忘れとは分ける', () => {
    expect(accepts(leaveRequestSchema, { event: keyedEvent })).toBe(true);
    expect(accepts(leaveRequestSchema, { event: null })).toBe(true);
    expect(accepts(leaveRequestSchema, {})).toBe(false);
  });
});

describe('オーナーを譲る', () => {
  const handover = {
    ...{ authKey: KEY, id: ID, accountId: OTHER, keyVersion: 1, term: 2, event },
    messages: [ID, OTHER].map((accountId) => ({ accountId, content })),
  };
  const accepted = (change: object) =>
    accepts(completeHandoverRequestSchema, { ...handover, ...change });
  const messagesTo = (members: readonly string[]) => ({
    messages: members.map((accountId) => ({ accountId, content })),
  });

  it('代は 2 から。はじめの代に戻させない', () => {
    expect(accepted({})).toBe(true);
    expect(accepted({ term: 1 })).toBe(false);
  });

  it('伝言は、2 人から全員まで、1 人に 1 つ', () => {
    expect(accepted(messagesTo(ids(MAX_HOUSEHOLD_MEMBERS)))).toBe(true);
    expect(accepted(messagesTo(ids(MAX_HOUSEHOLD_MEMBERS + 1)))).toBe(false);
    expect(accepted(messagesTo([ID]))).toBe(false);
    expect(accepted(messagesTo([ID, ID]))).toBe(false);
  });
});

describe('あとを頼む人を選ぶ', () => {
  const roster = { ...rosterOf([ID, OTHER]), successor: OTHER };
  const choice = { authKey: KEY, keyVersion: 1, accountId: OTHER, roster };
  const accepted = (change: object) =>
    accepts(chooseSuccessorRequestSchema, { ...choice, ...change });

  it('選ぶ人と、名簿に書いた人が同じ', () => {
    expect(accepted({})).toBe(true);
    expect(accepted({ accountId: ID })).toBe(false);
    expect(accepted({ accountId: null })).toBe(false);
    expect(accepted({ roster: rosterOf([ID]) })).toBe(false);
    expect(accepted({ accountId: null, roster: rosterOf([ID]) })).toBe(true);
    expect(accepts(chooseSuccessorRequestSchema, without(choice, 'accountId'))).toBe(false);
  });

  it('オーナーの分の印は、選んでいても、取り消すときも足せる', () => {
    const everyone = ids(MAX_HOUSEHOLD_MEMBERS);
    const [accountId = ''] = everyone;
    const named = (people: readonly string[]) => ({
      accountId,
      roster: { ...rosterOf(people), successor: accountId },
    });
    expect(accepted(named(everyone))).toBe(true);
    expect(accepted({ accountId: null, roster: rosterOf(everyone) })).toBe(true);
    expect(accepted(named(ids(MAX_HOUSEHOLD_MEMBERS + 1)))).toBe(false);
  });
});

it('引き継ぎの申し出と、替える要求の形', () => {
  const offer = { authKey: KEY, id: ID, event: keyedEvent };
  expect(accepts(requestTakeoverRequestSchema, offer)).toBe(true);
  expect(accepts(requestTakeoverRequestSchema, { ...offer, event })).toBe(false);
  expect(accepts(requestTakeoverRequestSchema, without(offer, 'authKey'))).toBe(false);
  const messages = [ID, OTHER].map((accountId) => ({ accountId, content }));
  const takeover = { authKey: KEY, id: ID, keyVersion: 1, term: 2, messages, event };
  expect(accepts(completeTakeoverRequestSchema, takeover)).toBe(true);
  expect(accepts(completeTakeoverRequestSchema, { ...takeover, term: 1 })).toBe(false);
  expect(accepts(completeTakeoverRequestSchema, without(takeover, 'authKey'))).toBe(false);
  // だれがオーナーになるかは、サーバーが選ばれた人と比べる
  expect(accepts(completeTakeoverRequestSchema, { ...takeover, accountId: ID })).toBe(false);
});

it('招待を取り消すとき、鍵の入れ替えの印は、付けたときだけ', () => {
  expect(cancelDirectInviteRequestSchema.parse({})).toEqual({ replaceKey: false });
  expect(cancelDirectInviteRequestSchema.parse({ replaceKey: true })).toEqual({ replaceKey: true });
  expect(accepts(cancelDirectInviteRequestSchema, { replaceKey: 'false' })).toBe(false);
  // リンクの招待には、印がない。付けたものを、聞かなかったことにしない
  expect(accepts(cancelInviteRequestSchema, {})).toBe(true);
  expect(accepts(cancelInviteRequestSchema, { replaceKey: true })).toBe(false);
});

it('知らせは、日時がなければはじめから。読めない日時は断る', () => {
  expect(getHouseholdQuerySchema.parse({})).toEqual({ since: 0 });
  expect(getHouseholdQuerySchema.parse({ since: '1700000000000' })).toEqual({
    since: 1_700_000_000_000,
  });
  for (const since of ['', '-1', '01', '1e3', '1700000000000.5']) {
    expect(accepts(getHouseholdQuerySchema, { since })).toBe(false);
  }
});

it('名前を変えるとき、暗号化した鍵の版がなければ断る', () => {
  const rename = { keyVersion: 1, name: versioned };
  expect(accepts(renameRequestSchema, rename)).toBe(true);
  expect(accepts(renameRequestSchema, without(rename, 'keyVersion'))).toBe(false);
  expect(accepts(renameRequestSchema, { ...rename, name: { ...versioned, version: 0 } })).toBe(
    false,
  );
});
