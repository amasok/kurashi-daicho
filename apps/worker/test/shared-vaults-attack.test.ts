// 1 人が複数の保管庫に入るときの上限を、別の保管庫からの同時の操作で壊しにいく側のテスト
import { env } from 'cloudflare:workers';
import { MAX_JOINED_HOUSEHOLDS } from '@torisetsu/domain/household';
import { describe, expect, it } from 'vitest';
import { setUp, SHARED, type Person } from './support/household.ts';

/** 行だけの保管庫に入っていることにする */
async function joinRows(person: Person, count: number) {
  await env.DB.batch(
    Array.from({ length: count }, () =>
      env.DB.prepare(
        "INSERT INTO household_members VALUES (?1, ?2, ?3, 1, 1, ?3, 1, 1, 0, NULL, 'edit', NULL, 0)",
      ).bind(crypto.randomUUID(), person.id, `AQ${'A'.repeat(40)}`),
    ),
  );
}

const joinedCount = async (person: Person) =>
  (
    await env.DB.prepare(
      'SELECT count(*) AS n FROM household_members WHERE account_id = ? AND ended_at IS NULL',
    )
      .bind(person.id)
      .first<{ n: number }>()
  )?.n;

describe('入れる数の上限と、別の保管庫からの同時の操作', () => {
  it('残り 1 つのとき、2 人のオーナーが同時に認めても、入るのは 1 つ', async () => {
    const { owner, guest, others } = await setUp(3);
    const [second] = others;
    if (!second) throw new Error('unexpected');
    const owners = [owner, second];
    const invites = [];
    for (const each of owners) {
      await each.create();
      const invite = await each.invite();
      await guest.join(invite);
      invites.push({ owner: each, invite, approval: await each.newApproval(invite.id) });
    }
    await joinRows(guest, MAX_JOINED_HOUSEHOLDS - 1);
    const responses = await Promise.all(
      invites.map(({ owner: by, invite, approval }) => by.sendApproval(invite.id, approval)),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 404]);
    expect(await joinedCount(guest)).toBe(MAX_JOINED_HOUSEHOLDS);
  });

  it('残り 1 つのとき、作るのと認められるのが重なっても、超えない', async () => {
    const { owner, guest } = await setUp();
    await owner.create();
    const invite = await owner.invite();
    await guest.join(invite);
    const approval = await owner.newApproval(invite.id);
    const made = await guest.newHousehold();
    await joinRows(guest, MAX_JOINED_HOUSEHOLDS - 1);
    const responses = await Promise.all([
      owner.sendApproval(invite.id, approval),
      guest.browser.post(SHARED, made),
    ]);
    expect(responses.filter(({ status }) => status === 204)).toHaveLength(1);
    expect(await joinedCount(guest)).toBe(MAX_JOINED_HOUSEHOLDS);
  });
});
