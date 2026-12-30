import { MAX_AGENT_SHARED_VAULTS } from '@torisetsu/domain/agent';
import { describe, expect, it } from 'vitest';
import { accepts, bytes, ID, ids, KEY, OTHER, without, WRAP } from '../test-support.ts';
import {
  changeAgentTokenRequestSchema,
  createAgentTokenRequestSchema,
  listAgentTokensResponseSchema,
  setAgentVaultRequestSchema,
} from './index.ts';

const token = {
  id: ID,
  name: bytes(40),
  vaultId: OTHER,
  keyVersion: 1,
  canAdd: false,
  canDelete: false,
};
const create = { ...token, authKey: KEY, lookup: KEY, keyWrap: WRAP };
const shared = (vaultIds: readonly string[]) =>
  vaultIds.map((vaultId) => ({ vaultId, keyVersion: 1, keyWrap: WRAP }));

describe('つなぐ', () => {
  const accepted = (change: object) =>
    accepts(createAgentTokenRequestSchema, { ...create, ...change });

  it('選ばせていない前の画面のものは、いちばん狭く読む', () => {
    expect(createAgentTokenRequestSchema.parse(create)).toMatchObject({
      shared: [],
      idleDays: null,
      assetScope: null,
    });
  });

  it.each(['canAdd', 'canDelete'] as const)('%s は、書き忘れたら断る', (name) => {
    expect(accepts(createAgentTokenRequestSchema, without(create, name))).toBe(false);
    expect(accepted({ [name]: 'true' })).toBe(false);
  });

  it('保管庫は、自分だけのものも入れて、重ならずに上限まで', () => {
    expect(accepted({ shared: shared(ids(MAX_AGENT_SHARED_VAULTS + 3).slice(3)) })).toBe(true);
    expect(accepted({ shared: shared(ids(MAX_AGENT_SHARED_VAULTS + 4).slice(3)) })).toBe(false);
    expect(accepted({ shared: shared([ID, ID]) })).toBe(false);
    expect(accepted({ shared: shared([token.vaultId]) })).toBe(false);
  });

  it('知らない範囲と、選べない日数は断る', () => {
    expect(accepted({ assetScope: 'none' })).toBe(true);
    expect(accepted({ assetScope: 'everything' })).toBe(false);
    expect(accepted({ idleDays: 7 })).toBe(true);
    expect(accepted({ idleDays: 8 })).toBe(false);
  });

  it('トークンそのものを送ったら断る', () => {
    expect(accepted({ token: 'secret' })).toBe(false);
  });
});

describe('許しを変える', () => {
  const accepted = (change: object) => accepts(changeAgentTokenRequestSchema, change);

  it.each([
    { change: 'resume' },
    { change: 'allow-country', country: 'JP' },
    { change: 'anywhere' },
  ])('広げる $change は、証しがなければ断る', (change) => {
    expect(accepted(change)).toBe(false);
    expect(accepted({ ...change, authKey: KEY })).toBe(true);
  });

  it.each([
    { change: 'pause' },
    { change: 'forbid-country', country: 'JP' },
    { change: 'usual-countries' },
  ])('狭める $change は、証しがなくてもできる', (change) => {
    expect(accepted(change)).toBe(true);
  });

  // 広げるかどうかはいまの値によるので、サーバーが決める
  it('日数と範囲は、証しがなくても、形としては受け取る', () => {
    expect(accepted({ change: 'idle', idleDays: null })).toBe(true);
    expect(accepted({ change: 'idle' })).toBe(false);
    expect(accepted({ change: 'assets', scope: 'none' })).toBe(true);
    expect(accepted({ change: 'assets', scope: null })).toBe(false);
  });

  it.each(['XX', 'T1', 'jp', 'JPN', ''])('国の分からない %j は、許せない', (country) => {
    expect(accepted({ change: 'allow-country', country, authKey: KEY })).toBe(false);
  });

  it('保管庫の設定も、許すほうだけ証しが要る', () => {
    const set = (value: object) => accepts(setAgentVaultRequestSchema, value);
    expect(set({ setting: 'access', allowed: false })).toBe(true);
    expect(set({ setting: 'access', allowed: true })).toBe(false);
    expect(set({ setting: 'access', allowed: true, authKey: KEY })).toBe(true);
    expect(set({ setting: 'access', allowed: 'false' })).toBe(false);
    expect(set({ setting: 'all', allowed: false })).toBe(false);
  });
});

describe('つないだものの一覧', () => {
  const listed = { ...token, createdAt: 1, expiresAt: 2, lastUsedOn: null };
  const page = (one: object) => ({ creatable: true, tokens: [one] });

  it('前のサーバーの応答も、項目を足した後のサーバーの応答も読む', () => {
    expect(listAgentTokensResponseSchema.parse(page(listed))).toEqual(page(listed));
    const newer = { ...page({ ...listed, 足した項目: 1 }), 足した項目: 1 };
    expect(listAgentTokensResponseSchema.parse(newer)).toEqual(page(listed));
  });

  // 範囲が分からないのに「見せない」と出すと、見せていることに気付けない
  it('資産の範囲を選んでいないことと、サーバーが答えないことを分ける', () => {
    const scopeOf = (one: object) =>
      listAgentTokensResponseSchema.parse(page(one)).tokens[0]?.assetScope;
    expect(scopeOf({ ...listed, assetScope: null })).toBeNull();
    expect(scopeOf(listed)).toBeUndefined();
    expect(accepts(listAgentTokensResponseSchema, page({ ...listed, assetScope: 'x' }))).toBe(
      false,
    );
  });

  it('断った国には、分からない国と Tor も入る', () => {
    const places = (country: string) => ({
      ...listed,
      places: { anywhere: false, countries: ['JP'], blocked: [{ country, at: 1 }] },
    });
    for (const country of ['XX', 'T1', 'US']) {
      expect(accepts(listAgentTokensResponseSchema, page(places(country)))).toBe(true);
    }
    expect(accepts(listAgentTokensResponseSchema, page(places('<b>')))).toBe(false);
  });
});
