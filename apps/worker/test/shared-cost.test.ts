// `/api/shared` が 1 回で読み書きする行の数 (docs/stage-5.md の「費用」)。
// tools/deploy/config.test.ts が、重さ 1 につき 10 行で、1 日の上限を掛けて確かめる。増えたら、重さと文書を直す
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { deleteExpiredHouseholdRows } from '../src/contexts/household/infrastructure/cleanup.ts';
import { count } from './support/client.ts';
import { meteredD1 } from './support/metered.ts';
import { DAY } from './support/reset.ts';
import {
  accept,
  ask,
  cancel,
  newCompletion,
  noteOwner,
  sendCompletion,
} from './support/handover.ts';
import { admit, invitesOf, setUp, SHARED } from './support/household.ts';
import {
  choose,
  makeReady,
  newChoice,
  newOffer,
  newTakeover,
  noteSuccessor,
  offer,
  sendChoice,
  sendOffer,
  sendTakeover,
} from './support/takeover.ts';

async function metered(people: number) {
  const { DB, written, read, mostValues } = meteredD1(env.DB);
  const { server, owner, guest, others } = await setUp(people, { DB });
  const rowsOf = async (action: () => Promise<Response>, status = 204) => {
    const before = written();
    expect((await action()).status).toBe(status);
    return written() - before;
  };
  return { server, owner, guest, others, rowsOf, read, written, mostValues };
}

it('作る・招く・申し込む・認める・包み直すの行は、数えた重さに収まる', async () => {
  const { server, owner, guest, others, rowsOf, written } = await metered(3);
  // 重さの行がもうある、2 回目以降で数える
  await others[0]?.create();
  const household = await owner.newHousehold();
  const created = await rowsOf(() => owner.browser.post(SHARED, household));
  owner.vault = household.id;
  const invite = await owner.newInvite();
  const invited = await rowsOf(() => owner.sendInvite(invite));
  const { body } = await guest.newRequest(invite);
  const requested = await rowsOf(() => guest.request(invite, body));
  const approval = {
    ...(await owner.newApproval(invite.id)),
    roster: await owner.newRoster(await guest.contact()),
    contacts: await owner.newContacts(guest),
  };
  const approved = await rowsOf(() => owner.sendApproval(invite.id, approval));
  guest.vault = owner.vault;
  const rewrap = { ...(await guest.newRewrap()), contacts: await guest.newContacts(owner) };
  const rewrapped = await rowsOf(() => guest.rewrap(rewrap));
  expect({ created, invited, requested, approved, rewrapped }).toEqual({
    created: 7,
    invited: 4,
    requested: 3,
    approved: 9,
    rewrapped: 4,
  });

  const spare = await owner.invite();
  const refusals = [
    await rowsOf(() => owner.sendApproval(invite.id, approval)),
    await rowsOf(() => guest.rewrap(rewrap)),
    await rowsOf(() => owner.browser.post(invitesOf(owner.vault), invite.body), 400),
    await rowsOf(() => owner.browser.get(SHARED), 200),
    await rowsOf(() => guest.browser.get(`${SHARED}/${owner.vault}/events`), 200),
  ];
  expect(refusals).toEqual([0, 0, 0, 0, 0]);
  // 取り消しても、台帳の行は残る
  expect(await rowsOf(() => owner.cancel(spare))).toBe(1);
  expect(await count('household_invite_lookups')).toBe(2);

  // 後で消えるのは、切れた招待と、30 日たった知らせと、前の日の重さ。1 つにつき 1 行
  await owner.invite();
  const before = written();
  await deleteExpiredHouseholdRows(server.env.DB, server.time + 30 * DAY);
  expect(written() - before).toBe(3);
});

it('外す・抜ける・権限・名前・なくすの行は、参加のときに数えた分に収まる', async () => {
  const { owner, guest, others, rowsOf, mostValues } = await metered(8);
  await owner.create();
  const people = [guest, ...others];
  for (const person of people) {
    // 操作の重さは、参加した人の分だけ数える
    await admit(owner, person);
  }
  const lower = await owner.newRole(guest, 'view');
  const lowered = await rowsOf(() => owner.sendRole(guest, lower));
  const raise = await owner.newRole(guest, 'edit');
  const raised = await rowsOf(() => owner.sendRole(guest, raise));
  const home = await owner.newRename('household', '架空の家');
  const renamed = await rowsOf(() => owner.sendRename('household', home));
  const tag = await guest.newRename('household-member', '新しい名前');
  const tagged = await rowsOf(() => guest.sendRename('household-member', tag));

  const leaving = await guest.newLeave();
  const left = await rowsOf(() => guest.leave(leaving));
  const rotation = await owner.newRemoval();
  const rotated = await rowsOf(() => owner.sendRemoval(rotation));
  let rewrapped = 0;
  for (const person of others) {
    const rewrap = await person.newRewrap();
    rewrapped += await rowsOf(() => person.rewrap(rewrap));
  }
  const [next, ...rest] = others;
  if (!next) throw new Error('unexpected');
  const removal = await owner.newRemoval(next);
  const removed = await rowsOf(() => owner.sendRemoval(removal));
  expect({ lowered, raised, renamed, tagged, left, rotated, rewrapped, removed }).toEqual({
    lowered: 2,
    raised: 3,
    renamed: 2,
    tagged: 2,
    left: 6,
    rotated: 25,
    rewrapped: 18,
    removed: 26,
  });
  // 認めるときに 60 行を数えてある。9 行は認める分、残りが、その人が出てから全員が包み直すまでの分
  expect(left + rotated + rewrapped).toBeLessThanOrEqual(60 - 9);

  expect([
    await rowsOf(() => guest.leave(leaving)),
    await rowsOf(() => owner.sendRemoval(removal)),
    await rowsOf(() => owner.sendRename('household', home), 409),
  ]).toEqual([0, 0, 0]);

  await owner.remove(...rest);
  const disbanded = await rowsOf(() => owner.disband());
  // 保管庫と一緒に消える、鍵の包みと知らせの行も入る
  expect(disbanded).toBeLessThan(40);
  // D1 が 1 つの文に渡せるのは 100 個まで
  expect(mostValues()).toBeLessThanOrEqual(100);
});

it('名前で招くの行は、受けた人が抜けて入れ替えるまで、招くときに数えた分に収まる', async () => {
  const { owner, guest, others, rowsOf, mostValues } = await metered(8);
  await owner.create();
  for (const person of others) await admit(owner, person);
  await guest.create();
  const invite = await owner.newDirectInvite(guest);
  const invited = await rowsOf(() => owner.sendDirectInvite(invite));
  const acceptance = await guest.newAcceptance(owner);
  const accepted = await rowsOf(() => guest.sendAcceptance(owner.vault, invite.id, acceptance));
  guest.vault = owner.vault;
  expect([
    await rowsOf(() => owner.sendDirectInvite(invite)),
    await rowsOf(() => guest.sendAcceptance(owner.vault, invite.id, acceptance)),
    await rowsOf(() => owner.endDirectInvite(owner.vault, invite.id), 404),
  ]).toEqual([0, 0, 0]);

  const leaving = await guest.newLeave();
  const left = await rowsOf(() => guest.leave(leaving));
  const again = await owner.inviteDirectly(guest);
  const cancelled = await rowsOf(() =>
    owner.endDirectInvite(owner.vault, again.id, { replaceKey: true }),
  );
  const rotation = await owner.newRemoval();
  const rotated = await rowsOf(() => owner.sendRemoval(rotation));
  let rewrapped = 0;
  for (const person of others) {
    const rewrap = await person.newRewrap();
    rewrapped += await rowsOf(() => person.rewrap(rewrap));
  }
  expect({ invited, accepted, left, cancelled, rotated, rewrapped }).toEqual({
    invited: 5,
    accepted: 5,
    left: 6,
    cancelled: 2,
    rotated: 25,
    rewrapped: 18,
  });
  expect(invited + accepted + left + rotated + rewrapped).toBeLessThanOrEqual(80);
  expect(invited + cancelled + rotated + rewrapped).toBeLessThanOrEqual(80);
  expect(mostValues()).toBeLessThanOrEqual(100);
});

it('オーナーを譲るの行は、頼むときに数えた分に収まる', async () => {
  const { owner, guest, others, rowsOf, mostValues } = await metered(8);
  await owner.create();
  const everyone = [owner, guest, ...others];
  for (const person of [guest, ...others]) {
    await admit(owner, person);
    // 届いた鍵を包み直す分は、認めるときに数えてある
    expect((await person.rewrap(await person.newRewrap())).status).toBe(204);
  }
  const [dropped, id] = [crypto.randomUUID(), crypto.randomUUID()];
  expect((await ask(owner, guest, dropped)).status).toBe(204);
  const cancelled = await rowsOf(() => cancel(owner, dropped));
  const asked = await rowsOf(() => ask(owner, guest, id));
  const accepted = await rowsOf(() => accept(guest, id));
  const completion = await newCompletion(owner, guest, id, everyone);
  const completed = await rowsOf(() => sendCompletion(owner, completion));
  let noted = 0;
  for (const person of everyone) {
    const body = await noteOwner(person);
    noted += await rowsOf(() => person.rewrap(body));
  }
  expect([
    await rowsOf(() => ask(owner, guest, id), 403),
    await rowsOf(() => accept(guest, id), 404),
    await rowsOf(() => sendCompletion(owner, completion)),
  ]).toEqual([0, 0, 0]);
  expect(await count('household_handovers')).toBe(8);
  expect({ cancelled, asked, accepted, completed, noted }).toEqual({
    cancelled: 1,
    asked: 2,
    accepted: 1,
    completed: 10,
    noted: 9,
  });
  // 伝言 8 行と知らせ 1 行は、後で消える
  expect(asked + accepted + completed + noted + 9).toBeLessThanOrEqual(40);
  expect(mostValues()).toBeLessThanOrEqual(100);
});

it('オーナーを引き継ぐの行は、選ぶときと申し出るときに数えた分に収まる', async () => {
  const { server, owner, guest: heir, others, rowsOf, written, mostValues } = await metered(8);
  await owner.create();
  const everyone = [owner, heir, ...others];
  for (const person of [heir, ...others]) {
    await admit(owner, person);
    expect((await person.rewrap(await person.newRewrap())).status).toBe(204);
  }
  const first = await newChoice(owner, everyone, heir);
  const chosen = await rowsOf(() => sendChoice(owner, first));
  const none = await newChoice(owner, everyone);
  const unchosen = await rowsOf(() => sendChoice(owner, none));
  const again = [
    await rowsOf(() => sendChoice(owner, none)),
    await rowsOf(async () => sendChoice(owner, await newChoice(owner, everyone))),
  ];
  await choose(owner, everyone, heir);

  // 申し出がなければ、開いても 1 行も書かない
  const idle = await rowsOf(() => owner.browser.get(SHARED), 200);
  const body = await newOffer(heir);
  const offered = await rowsOf(() => sendOffer(heir, body));
  again.push(await rowsOf(() => sendOffer(heir, body)));
  expect([idle, ...again]).toEqual([0, 0, 0, 0]);
  const cancelled = await rowsOf(() => owner.browser.get(SHARED), 200);
  await env.DB.prepare('UPDATE households SET takeover_at = NULL').run();
  const id = await offer(heir);
  await makeReady(owner.vault, server.time);

  const takeover = await newTakeover(heir, id);
  const completed = await rowsOf(() => sendTakeover(heir, takeover));
  expect(await rowsOf(() => sendTakeover(heir, takeover))).toBe(0);
  let noted = 0;
  for (const person of everyone) {
    const rewrap = await noteSuccessor(person, everyone);
    noted += await rowsOf(() => person.rewrap(rewrap));
  }
  const removal = await heir.newRemoval(owner);
  let replaced = await rowsOf(() => heir.sendRemoval(removal));
  for (const person of others) {
    const rewrap = await person.newRewrap();
    replaced += await rowsOf(() => person.rewrap(rewrap));
  }
  const before = written();
  await deleteExpiredHouseholdRows(server.env.DB, server.time + 30 * DAY);
  const swept = written() - before;
  expect({ chosen, unchosen, offered, cancelled, completed, noted, replaced, swept }).toEqual({
    chosen: 2,
    unchosen: 1,
    offered: 9,
    cancelled: 1,
    completed: 15,
    noted: 9,
    replaced: 49,
    swept: 12,
  });
  expect(chosen).toBeLessThanOrEqual(10);
  // `offered` には、メールを送れた分も入っている
  expect(offered + completed + noted + replaced + swept).toBeLessThanOrEqual(100);
  expect(mostValues()).toBeLessThanOrEqual(100);
});

it('8 人の保管庫 20 個に入っている人が開いても、1 つの要求で、読む行は 1,000 行まで', async () => {
  const { owner, read } = await metered(2);
  await env.DB.batch(
    Array.from({ length: 20 }, (_, index) => [crypto.randomUUID(), index] as const).flatMap(
      ([id, index]) => [
        env.DB.prepare("INSERT INTO vaults VALUES (?, 'household', 1, 0, NULL, 0)").bind(id),
        env.DB.prepare(
          "INSERT INTO vault_key_wraps SELECT 'shared', wraps.holder_id, ?, 1, wraps.wrap, 0 FROM vault_key_wraps AS wraps WHERE wraps.holder_kind = 'account' AND wraps.holder_id = ?",
        ).bind(id, owner.id),
        // 半分のオーナーになる
        env.DB.prepare(
          'INSERT INTO households VALUES (?, ?, 1, ?, 1, 1, 0, 0, 0, 0, NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)',
        ).bind(id, index < 10 ? owner.id : null, NAME),
        env.DB.prepare(
          `INSERT INTO household_members
           WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 7)
           SELECT ?1, CASE i WHEN 0 THEN ?2 ELSE printf('00000000-0000-4000-8000-%012d', i) END, ?3, 1, 1, ?3, 1, 1, i, NULL, 'edit', NULL, 0 FROM n`,
        ).bind(id, owner.id, NAME),
      ],
    ),
  );
  const before = read();
  const { households } = await owner.list();
  const rows = read() - before;
  expect(households).toHaveLength(20);
  expect(households.every(({ members }) => members.length === 8)).toBe(true);
  expect(rows).toBeLessThan(1_000);
});

/** 名前の暗号文の形をしたもの */
const NAME = `AQ${'A'.repeat(40)}`;
