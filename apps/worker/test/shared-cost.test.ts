// `/api/shared` が 1 回で読み書きする行の数 (docs/stage-5.md の「費用」)。
// tools/deploy/config.test.ts が、重さ 1 につき 10 行で、1 日の上限を掛けて確かめる。増えたら、重さと文書を直す
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { deleteExpiredHouseholdRows } from '../src/contexts/household/infrastructure/cleanup.ts';
import { count } from './support/client.ts';
import { meteredD1 } from './support/metered.ts';
import { DAY } from './support/reset.ts';
import { invitesOf, setUp, SHARED } from './support/household.ts';

async function metered(people: number) {
  const { DB, written, read } = meteredD1(env.DB);
  const { server, owner, guest, others } = await setUp(people, { DB });
  const rowsOf = async (action: () => Promise<Response>, status = 204) => {
    const before = written();
    expect((await action()).status).toBe(status);
    return written() - before;
  };
  return { server, owner, guest, others, rowsOf, read, written };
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
  const approval = await owner.newApproval(invite.id);
  const approved = await rowsOf(() => owner.sendApproval(invite.id, approval));
  guest.vault = owner.vault;
  const rewrap = await guest.newRewrap();
  const rewrapped = await rowsOf(() => guest.rewrap(rewrap));
  expect({ created, invited, requested, approved, rewrapped }).toEqual({
    created: 7,
    invited: 4,
    requested: 3,
    approved: 7,
    rewrapped: 3,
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

it('8 人の保管庫 20 個に入っている人が開いても、1 つの要求で、読む行は 1,000 行まで', async () => {
  const { owner, read } = await metered(2);
  await env.DB.batch(
    Array.from({ length: 20 }, (_, index) => [crypto.randomUUID(), index] as const).flatMap(
      ([id, index]) => [
        env.DB.prepare("INSERT INTO vaults VALUES (?, 'household', 1, 0)").bind(id),
        env.DB.prepare(
          "INSERT INTO vault_key_wraps SELECT 'shared', wraps.holder_id, ?, 1, wraps.wrap, 0 FROM vault_key_wraps AS wraps WHERE wraps.holder_kind = 'account' AND wraps.holder_id = ?",
        ).bind(id, owner.id),
        // 半分のオーナーになる
        env.DB.prepare('INSERT INTO households VALUES (?, ?, 1, ?, 1, 1, 0)').bind(
          id,
          index < 10 ? owner.id : null,
          NAME,
        ),
        env.DB.prepare(
          `INSERT INTO household_members
           WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 7)
           SELECT ?1, CASE i WHEN 0 THEN ?2 ELSE printf('00000000-0000-4000-8000-%012d', i) END, ?3, 1, 1, ?3, 1, 1, i, NULL, 'edit' FROM n`,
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
