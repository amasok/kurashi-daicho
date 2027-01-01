// オーナーのあおいと、そら・うみの 3 人の保管庫と、オーナーの引き継ぎの操作 (docs/takeover.md)。名前は架空のもの
import type { MemberRole } from '@torisetsu/domain/household';
import { expect } from 'vitest';
import { FakeHouseholdServer, type Home } from './household.ts';
import { Tab } from './household-tab.ts';

export const DAY = 24 * 60 * 60_000;

export async function admit(
  owner: Tab,
  guest: Tab,
  memberName: string,
  role: MemberRole = 'edit',
): Promise<void> {
  await owner.refresh();
  const secret = await owner.invite(role);
  owner.households.dismiss();
  await guest.join(secret, memberName);
  await owner.refresh();
  await owner.review();
  await owner.households.approve();
  await owner.idle();
  await guest.refresh();
}

export async function family() {
  const server = new FakeHouseholdServer();
  const aoi = await Tab.signUp(server, 'aoi@example.com');
  await aoi.change({ kind: 'create', name: 'みどり家', memberName: 'あおい' });
  const sora = await Tab.signUp(server, 'sora@example.com');
  const umi = await Tab.signUp(server, 'umi@example.com');
  await admit(aoi, sora, 'そら');
  await admit(aoi, umi, 'うみ');
  await aoi.refresh();
  const { id } = aoi.household;
  const home = server.homes.find((it) => it.id === id) ?? expect.fail('保管庫がない');
  return { server, aoi, sora, umi, id, home };
}

export const rotate = (owner: Tab, keep: readonly Tab[], remove: readonly Tab[] = []) =>
  owner.change({
    ...{ kind: 'rotate', household: owner.household.id },
    keep: keep.map(({ accountId }) => accountId),
    remove: remove.map(({ accountId }) => accountId),
  });

const expectDone = (tab: Tab, kind: string) => {
  expect(tab.households.state()).toMatchObject({ problem: null, done: { kind } });
};

export async function choose(owner: Tab, heir: Tab | null): Promise<void> {
  await owner.refresh();
  const member = heir && heir.accountId;
  await owner.change({ kind: 'choose-successor', household: owner.household.id, member });
  expectDone(owner, 'choose-successor');
}

export async function offer(heir: Tab): Promise<void> {
  await heir.refresh();
  await heir.change({ kind: 'offer-takeover', household: heir.household.id });
  expectDone(heir, 'offer-takeover');
}

/** 申し出て、知らせが送れ、替えられる日になるまで */
export async function waitForTakeover(server: FakeHouseholdServer, home: Home, heir: Tab) {
  await offer(heir);
  if (home.takeover?.readyAt === null) server.sendNotice(home);
  server.time = home.takeover?.readyAt ?? expect.fail('申し出がない');
  await heir.refresh();
}

/** 替える画面で、見えているとおりに「オーナーになる」を押す */
export function complete(heir: Tab) {
  const { id: household, offer: made, successor } = heir.household;
  return heir.change({
    ...{ kind: 'complete-takeover', household },
    ...{ request: made?.id ?? 'x', people: successor?.people ?? [] },
  });
}

export async function takeOver(server: FakeHouseholdServer, home: Home, heir: Tab) {
  await waitForTakeover(server, home, heir);
  await complete(heir);
  expectDone(heir, 'complete-takeover');
}
