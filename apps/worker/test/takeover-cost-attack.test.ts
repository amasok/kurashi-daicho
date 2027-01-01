// オーナーの引き継ぎの行数を、重いほうの経路で測る (docs/takeover.md の「費用」)。申し出は重さ 10 = 100 行まで
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { count } from './support/client.ts';
import { agree } from './support/handover.ts';
import { admit, type Person, setUp, SHARED } from './support/household.ts';
import { meteredD1 } from './support/metered.ts';
import {
  choose,
  makeReady,
  newOffer,
  newTakeover,
  sendOffer,
  sendTakeover,
} from './support/takeover.ts';

async function metered(people: number) {
  const { DB, written, read, mostValues } = meteredD1(env.DB);
  const { sent, server, owner, guest: heir, others } = await setUp(people, { DB });
  await owner.create();
  for (const person of [heir, ...others]) await admit(owner, person);
  const everyone = [owner, heir, ...others];
  await choose(owner, everyone, heir);
  const rowsOf = async (action: () => Promise<Response>, status = 204) => {
    const before = written();
    expect((await action()).status).toBe(status);
    return written() - before;
  };
  return { sent, server, owner, heir, others, everyone, rowsOf, read, mostValues };
}

/** 申し出て替えるまでの、書いた行 */
async function takeOver(
  { server, owner, heir, rowsOf }: Awaited<ReturnType<typeof metered>>,
  before: () => Promise<unknown> = () => Promise.resolve(),
) {
  const body = await newOffer(heir);
  const offered = await rowsOf(() => sendOffer(heir, body));
  await makeReady(owner.vault, server.time);
  await before();
  const takeover = await newTakeover(heir, body.id);
  const completed = await rowsOf(() => sendTakeover(heir, takeover));
  return { offered, completed };
}

it('オーナーのいない保管庫では、知らせの行がない分だけ少ない', async () => {
  const family = await metered(8);
  await env.DB.prepare('UPDATE households SET manager_id = NULL').run();
  const { offered, completed } = await takeOver(family);
  expect({ offered, completed }).toEqual({ offered: 3, completed: 10 });
  expect(family.mostValues()).toBeLessThanOrEqual(100);
});

it('招待と譲る頼みが残っている保管庫でも、替える行は、残りの枠に収まる', async () => {
  const family = await metered(4);
  const { server, owner, others } = family;
  await agree(owner, others[0] as Person);
  const { offered, completed } = await takeOver(family, async () => {
    // 招くと申し出が取りやめになるので、行を直接置く
    await env.DB.batch(
      [0, 1, 2].map((index) =>
        env.DB.prepare(
          "INSERT INTO household_invites (vault_id, id, key_version, lookup, content, secret, expires_at, role) VALUES (?, ?, 1, ?, 'c', 's', ?, 'edit')",
        ).bind(
          owner.vault,
          `invite-${String(index)}`,
          `lookup-${String(index)}`,
          server.time + 1e9,
        ),
      ),
    );
  });
  expect(await count('household_invites')).toBe(0);
  expect({ offered, completed }).toEqual({ offered: 9, completed: 14 });
});

it('自分がオーナーの 10 個すべてに申し出があっても、1 回で全部取りやめ、次に開くと元どおり', async () => {
  const { server, owner, read, mostValues } = await metered(8);
  const members = owner.vault;
  await env.DB.batch(
    Array.from({ length: 19 }, (_, index) => [crypto.randomUUID(), index] as const).flatMap(
      ([id, index]) => [
        env.DB.prepare("INSERT INTO vaults VALUES (?, 'household', 1, 0, NULL, 0)").bind(id),
        env.DB.prepare(
          "INSERT INTO vault_key_wraps SELECT 'shared', wraps.holder_id, ?1, 1, wraps.wrap, 0 FROM vault_key_wraps AS wraps WHERE wraps.holder_kind = 'shared' AND wraps.holder_id = ?2 AND wraps.vault_id = ?3",
        ).bind(id, owner.id, members),
        env.DB.prepare(
          'INSERT INTO households (vault_id, manager_id, term, name, name_key_version, name_version, created_at) SELECT ?1, ?2, 1, name, 1, 1, 0 FROM households WHERE vault_id = ?3',
        ).bind(id, index < 9 ? owner.id : null, members),
        env.DB.prepare(
          'INSERT INTO household_members SELECT ?1, account_id, name, name_key_version, name_version, notes, notes_version, notes_term, joined_at, ended_at, role, ended_by, agent_allowed FROM household_members WHERE vault_id = ?2',
        ).bind(id, members),
      ],
    ),
  );
  await env.DB.prepare(
    'UPDATE households SET takeover_id = vault_id, takeover_at = ?1 WHERE manager_id = ?2',
  )
    .bind(server.time, owner.id)
    .run();
  expect(await count('households', 'takeover_id IS NOT NULL')).toBe(10);
  expect((await owner.browser.get(SHARED)).status).toBe(200);
  expect(await count('households', 'takeover_id IS NOT NULL')).toBe(0);
  const before = read();
  expect((await owner.browser.get(SHARED)).status).toBe(200);
  expect(read() - before).toBeLessThan(1_000);
  expect(mostValues()).toBeLessThanOrEqual(100);
});
