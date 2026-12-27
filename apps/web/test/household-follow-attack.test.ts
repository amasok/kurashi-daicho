// 壊しにいく側のテスト: 鍵だけが替わったときの follow-identity と、端末に置く鍵の合わせ方
import { describe, expect, it } from 'vitest';
import { followIdentity } from '../src/app/follow-identity.ts';
import type { Agents } from '../src/contexts/agent/index.ts';
import type { Households } from '../src/contexts/household/index.ts';
import type { Identity } from '../src/contexts/identity/index.ts';
import type { Library } from '../src/contexts/library/index.ts';
import { type HouseholdKeys, mergeKeys, type OpenedVault } from '../src/contexts/vault/index.ts';

const vault = (id: string, keyVersion = 1, previous: number[] = []): OpenedVault => ({
  id,
  keyVersion,
  key: {} as CryptoKey,
  ...(previous.length > 0 && {
    previous: previous.map((version) => ({ keyVersion: version, key: {} as CryptoKey })),
  }),
});
const keys = (opened: OpenedVault | null, id = 'home'): HouseholdKeys => ({
  id,
  vault: opened,
  exchange: {} as HouseholdKeys['exchange'],
  manager: {} as HouseholdKeys['manager'],
});

function follow() {
  let listener = () => undefined as unknown;
  let state: unknown = { view: { screen: 'starting' }, checks: 0 };
  const identity = {
    state: () => state,
    subscribe: (next: () => void) => (listener = next),
  } as unknown as Identity;
  const synced: boolean[] = [];
  const agentVaults: string[][] = [];
  const library = {
    open: () => undefined,
    close: () => undefined,
    sync: ({ resend }: { resend: boolean }) => Promise.resolve(synced.push(resend)),
    tidy: () => Promise.resolve(),
  } as unknown as Library;
  const agents = {
    open: (_id: string, own: readonly OpenedVault[]) => agentVaults.push(own.map((it) => it.id)),
    close: () => undefined,
    suspend: () => undefined,
  } as unknown as Agents;
  const refreshes: PromiseWithResolvers<undefined>[] = [];
  const households = {
    open: () => undefined,
    close: () => undefined,
    suspend: () => undefined,
    subscribe: () => () => undefined,
    refresh: () => {
      const next = Promise.withResolvers<undefined>();
      refreshes.push(next);
      return next.promise;
    },
  } as unknown as Households;
  followIdentity(identity, library, agents, households);
  const show = (household?: HouseholdKeys, connection = 'online') => {
    const households = household && [household];
    const account = { accountId: 'aoi', deviceId: 'd', vaults: [vault('own')], households };
    state = { view: { screen: 'open', account, connection }, checks: 1 };
    listener();
  };
  const settle = async () => {
    for (const refresh of refreshes) refresh.resolve(undefined);
    await Promise.resolve();
  };
  return { show, settle, synced, agentVaults, refreshes };
}

describe('follow-identity', () => {
  it('鍵だけが替わったら、聞き直さずに、受け取って送る。同じ鍵では呼ばない', async () => {
    const at = follow();
    at.show(keys(null));
    await at.settle();
    at.show(keys(vault('home')));
    at.show(keys(vault('home')));
    at.show(keys(vault('home', 2, [1])));
    expect(at.synced).toEqual([true, false, false]);
    expect(at.refreshes).toHaveLength(1);
    expect(at.agentVaults.every((ids) => ids.join() === 'own')).toBe(true);
  });

  it('外れた保管庫が増減したら、控えを開き直すので、続きを受け取って送る', async () => {
    const at = follow();
    const home = keys(vault('home'));
    at.show(home);
    await at.settle();
    const before = at.synced.length;
    at.show({ ...home, ended: { at: 1, reason: 'removed' } });
    expect(at.synced).toHaveLength(before + 1);
    at.show();
    expect(at.synced).toHaveLength(before + 2);
  });

  it('聞き直しを待つ間に鍵が届いても、つながり直しの resend は失わない', async () => {
    const at = follow();
    at.show(keys(vault('home')), 'offline');
    at.show(keys(vault('home')));
    at.show(keys(vault('home', 2, [1])));
    await at.settle();
    expect(at.synced.toSorted()).toEqual([false, true]);
  });
});

describe('mergeKeys', () => {
  const merged = (...all: HouseholdKeys[]) => {
    let kept: readonly HouseholdKeys[] = [];
    for (const next of all) kept = mergeKeys(kept, [next]);
    return kept[0] ?? expect.fail('鍵がない');
  };
  const versions = ({ vault: kept }: HouseholdKeys) => [
    kept?.keyVersion,
    ...(kept?.previous ?? []).map((old) => old.keyVersion),
  ];

  it('どの順に置いても、いちばん新しい版と、持っていた版がすべて残る', () => {
    const all = [keys(vault('home', 4)), keys(vault('home', 2, [1])), keys(vault('home', 3))];
    for (const [a, b, c] of [
      [0, 1, 2],
      [1, 2, 0],
      [1, 0, 2],
    ] as const) {
      const [first, second, third] = [all[a], all[b], all[c]];
      if (!first || !second || !third) throw new Error('index');
      const kept = merged(first, second, third);
      expect(versions(kept)[0]).toBe(4);
    }
    const [newest, older, middle] = all;
    if (!newest || !older || !middle) throw new Error('index');
    expect(versions(merged(older, middle, newest))).toEqual([4, 3, 2, 1]);
  });
});
