// 家族の操作が 1 回で書く行の数 (docs/stage-5.md の「費用」)。
// tools/deploy/config.test.ts が、重さ 1 につき 10 行で、1 日の上限を掛けて確かめる。増えたら、重さと文書を直す
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { deleteExpiredHouseholdRows } from '../src/contexts/household/infrastructure/cleanup.ts';
import { captureMail } from './support/client.ts';
import { HOUSEHOLD, INVITES, newServer, Person, welcome } from './support/household.ts';
import { meteredD1 } from './support/metered.ts';
import { DAY } from './support/reset.ts';

async function setUp(people: number) {
  const sent = captureMail();
  const { DB, written, read } = meteredD1(env.DB);
  const server = newServer({ DB });
  const everyone: Person[] = [];
  for (let number = 0; number < people; number += 1) {
    everyone.push(await Person.register(server, sent, number));
  }
  /** 書いた行の数 */
  const rowsOf = async (action: () => Promise<unknown>, status = 204) => {
    const before = written();
    const response = await action();
    if (response instanceof Response) expect(response.status).toBe(status);
    return written() - before;
  };
  return { server, everyone, rowsOf, read };
}

it('作る・招く・申し込む・認める・包み直すの行は、数えた重さに収まる', async () => {
  const { server, everyone, rowsOf } = await setUp(3);
  const [manager, guest, other] = everyone;
  if (!manager || !guest || !other) throw new Error('unexpected');
  // 重さの行がもうある、2 回目以降で数える
  await other.create();

  const household = await manager.newHousehold();
  const created = await rowsOf(() => manager.browser.post(HOUSEHOLD, household));
  const invite = await manager.newInvite();
  const invited = await rowsOf(() => manager.browser.post(INVITES, invite.body));
  const { body } = await guest.newRequest(invite);
  const requested = await rowsOf(() => guest.request(invite, body));
  const approval = await manager.newApproval(invite.id);
  const approved = await rowsOf(() => manager.sendApproval(invite.id, approval));
  const rewrap = await guest.newRewrap();
  const rewrapped = await rowsOf(() => guest.rewrap(rewrap));
  expect({ created, invited, requested, approved, rewrapped }).toEqual({
    created: 7,
    invited: 4,
    requested: 3,
    approved: 7,
    rewrapped: 2,
  });

  const spare = await manager.invite();
  const cancelled = await rowsOf(() => manager.delete(`${INVITES}/${spare.id}`));
  expect(cancelled).toBe(1);

  // 断るときと、送り直しと、見るときは、1 行も書かない
  const refusals = await Promise.all([
    rowsOf(() => manager.sendApproval(invite.id, approval)),
    rowsOf(() => guest.request(invite, body), 409),
    rowsOf(() => guest.rewrap(rewrap)),
    rowsOf(() => manager.browser.get(HOUSEHOLD), 200),
  ]);
  expect(refusals).toEqual([0, 0, 0, 0]);

  // 後で消えるのは、切れた招待と、30 日たった知らせと、前の日の重さ。1 つにつき 1 行
  await manager.invite();
  const later = server.time + 30 * DAY;
  expect(await rowsOf(() => deleteExpiredHouseholdRows(server.env.DB, later))).toBe(3);
});

it('8 人の家族を見るときに読む行は少ない', async () => {
  const { everyone, read } = await setUp(8);
  const [manager, ...others] = everyone;
  if (!manager) throw new Error('unexpected');
  await manager.create();
  for (const other of others) await welcome(manager, other);
  const before = read();
  expect((await manager.household()).members).toHaveLength(8);
  expect(read() - before).toBeLessThan(100);
}, 30_000);
