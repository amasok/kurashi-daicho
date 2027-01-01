// 数え直しと片付けと、D1 を戻したとき。docs/stage-5.md の「試すこと」の「数え直し」「片付け」「D1 を戻す」
import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { newToken, TOKENS } from './support/agent.ts';
import { count, expectError } from './support/client.ts';
import { withdraw } from './support/email-change.ts';
import { expectCovered, Files, stored } from './support/files.ts';
import { agree, cancel, handOver, noteOwner } from './support/handover.ts';
import { admit, type Person, setUp } from './support/household.ts';
import { expectExactUsage, Library, recordOf } from './support/library.ts';
import { DAY, runDaily } from './support/reset.ts';
import {
  choose,
  hostRow,
  makeReady,
  newTakeover,
  offer,
  sendTakeover,
  setUpFamily,
} from './support/takeover.ts';

const libraryOf = (person: Person, vault = person.vault) => new Library(person.browser, vault);

type Made = Awaited<ReturnType<typeof setUp>>;

async function join(server: Made['server'], owner: Person, ...people: Person[]) {
  for (const person of people) {
    server.time += 1_000;
    await admit(owner, person);
  }
  server.time += 1_000;
}

/** 切り離したアカウントの片付けを、30 日を待たずに流す。時計を進めると、残る人のログインも切れるため */
async function expire(server: Made['server']) {
  await env.DB.prepare('UPDATE accounts SET detached_at = detached_at - ?')
    .bind(30 * DAY)
    .run();
  await runDaily(server);
}

/** 退会して 30 日たち、片付けが済むまで */
async function vanish(server: Made['server'], ...people: Person[]) {
  for (const { browser, account } of people) {
    expect((await withdraw(browser, account)).status).toBe(204);
  }
  await expire(server);
}

const creators = async (vault: string) =>
  (
    await env.DB.prepare(
      'SELECT created_by FROM products WHERE vault_id = ?1 UNION SELECT created_by FROM files WHERE vault_id = ?1',
    )
      .bind(vault)
      .all<{ created_by: string }>()
  ).results.map((row) => row.created_by);

async function addWithFile(person: Person, vault: string) {
  const library = libraryOf(person, vault);
  return library.add({ fileIds: [await new Files(library).upload()] });
}

describe('アカウントが消えたとき', () => {
  it('メンバーが 2 つの保管庫に入っていても、中身が残り、オーナーの分になる', async () => {
    const { server, owner, guest, others } = await setUp(3);
    const [other] = others as [Person];
    for (const manager of [owner, other]) {
      await manager.create();
      await join(server, manager, guest);
      await addWithFile(guest, manager.vault);
    }
    const [records, files] = [await expectExactUsage(), await expectCovered()];
    await env.DB.prepare(
      "INSERT INTO agent_tokens SELECT 'token', ?, 'l', 'n', vault_id, 1, 0, 0, 0, 9e15, NULL, NULL, 0, 0, 0, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL FROM vault_key_wraps WHERE holder_kind = 'account' LIMIT 1",
    )
      .bind(guest.id)
      .run();
    await env.DB.prepare("INSERT INTO vault_key_wraps VALUES ('agent', 'token', ?, 1, 'x', 0)")
      .bind(owner.vault)
      .run();
    await vanish(server, guest);
    expect(await count('accounts')).toBe(2);
    for (const manager of [owner, other]) {
      expect(await creators(manager.vault)).toEqual([manager.id]);
      const vault = await manager.shared();
      expect(vault).toMatchObject({ needsNewKey: true, left: [{ accountId: guest.id }] });
      expect(vault.members).toHaveLength(1);
      await manager.remove();
    }
    expect(await count('vault_key_wraps', `holder_id IN ('token', '${guest.id}')`)).toBe(0);
    expect([await expectExactUsage(), await expectCovered()]).toEqual([records, files]);
  });

  it('オーナーが消えると、残った人が使い続けられる。招待も、確かめ直しの印も消える', async () => {
    const { server, owner, guest, others } = await setUp(3);
    const [third] = others as [Person];
    await owner.create();
    await join(server, owner, guest, third);
    await owner.setRole(guest, 'view');
    await addWithFile(owner, owner.vault);
    await owner.invite();
    await env.DB.prepare('UPDATE households SET check_due = 1').run();
    await withdraw(owner.browser, owner.account);
    // 消えるまでの間は、ほかの人に理由を伝える
    expect(await third.shared()).toMatchObject({ managerDetachedBy: 'withdrawal' });
    await expire(server);
    expect(await third.shared()).toMatchObject({
      managerId: null,
      managerDetachedBy: null,
      needsCheck: false,
    });
    expect(await count('household_invites')).toBe(0);
    // 先に参加した人が「見るだけ」なら、編集できる人の分にする
    expect(await creators(third.vault)).toEqual([third.id]);
    await libraryOf(third).add();
    await expectExactUsage();
    await expectCovered();
    await expectError(
      await third.sendRole(guest, await third.newRole(guest, 'edit')),
      403,
      'forbidden',
    );
  });

  it('全員が同時に消えると、保管庫も、R2 の中身も空になる。同じ回で消える人の分にはしない', async () => {
    const { server, owner, guest, others } = await setUp(3);
    const [third] = others as [Person];
    await owner.create();
    await join(server, owner, guest, third);
    for (const person of [owner, guest, third]) await addWithFile(person, owner.vault);
    await vanish(server, owner, guest);
    expect(await creators(third.vault)).toEqual([third.id]);
    await expectExactUsage();
    await expectCovered();
    await vanish(server, third);
    await runDaily(server, (server.time += DAY));
    await runDaily(server, (server.time += DAY));
    expect([await count('vaults'), await count('products'), await count('files')]).toEqual([
      0, 0, 0,
    ]);
    expect(await stored()).toEqual([]);
    expect(await count('households', 'ended_at IS NOT NULL')).toBe(1);
    expect(await count('storage_usage', 'record_bytes > 0 OR file_bytes > 0')).toBe(0);
  });
});

it('抜ける・外す・移す・消す・片付けを混ぜても、使用量が、その人の行の合計と同じ', async () => {
  const { server, owner, guest, others } = await setUp(5);
  const people = [guest, ...others];
  const [other] = others as [Person];
  await owner.create();
  await join(server, owner, ...people);
  const first = owner.vault;
  await other.create();
  const second = other.vault;
  await join(server, other, guest, owner);
  owner.vault = first;
  // 決まった順で混ぜる。失敗したときに、同じことを繰り返せる
  let seed = 7;
  const pick = <T>(items: readonly T[]): T => {
    seed = (seed * 48271) % 2147483647;
    return items[seed % items.length] as T;
  };
  const vaultOf = (person: Person, vault: string) => new Library(person.browser, vault);
  const versionOf = async (vault: string) =>
    (
      await env.DB.prepare('SELECT key_version FROM vaults WHERE id = ?')
        .bind(vault)
        .first<{ key_version: number }>()
    )?.key_version ?? 1;
  const add = async (person: Person, vault: string) => {
    const library = vaultOf(person, vault);
    const file = await new Files(library).upload(pick([50, 120, 300]));
    await library.write(crypto.randomUUID(), 0, {
      keyVersion: await versionOf(vault),
      fileIds: pick([[file], []]),
    });
  };
  const both = async () => {
    expect(await expectExactUsage()).toBeGreaterThan(0);
    await expectCovered();
  };
  for (const person of [owner, ...people]) await add(person, first);
  for (const person of [other, guest, owner]) await add(person, second);
  await both();
  const [, , fourth, fifth] = people as [Person, Person, Person, Person];
  await owner.remove(fourth);
  await both();
  await add(guest, first);
  expect((await fifth.leave({ event: null }, first)).status).toBe(204);
  await both();
  const [product] = (await vaultOf(owner, first).page()).products;
  if (!product) throw new Error('unexpected');
  await vaultOf(owner, first).write(product.id, product.version, {
    keyVersion: await versionOf(first),
    deleted: true,
  });
  expect((await vaultOf(owner, first).purge(product.id, product.version + 1)).status).toBe(204);
  await both();
  // 消えていく人が入れたものを、もう 1 つの保管庫へ移す
  for (const { id, version, record } of (await vaultOf(owner, first).page()).products) {
    if (record === null) continue;
    const move = vaultOf(owner, first).newMove(vaultOf(owner, second), version, {
      to: { keyVersion: await versionOf(second) },
      event: {
        id: crypto.randomUUID(),
        keyVersion: await versionOf(first),
        content: recordOf(60),
      },
    });
    expect((await vaultOf(owner, first).move(id, move)).status).toBe(204);
    await both();
    break;
  }
  await vanish(server, guest);
  await both();
  await add(owner, second);
  await vanish(server, other);
  await both();
  expect(await creators(second)).toEqual([owner.id]);
});

it('断片を R2 に送っている間に外されても、数え方は合い、そのファイルは片付く', async () => {
  let during = () => Promise.resolve();
  const bucket = new Proxy(env.FILES, {
    get(target, name) {
      const value = Reflect.get(target, name) as unknown;
      if (typeof value !== 'function') return value;
      if (name !== 'put') return (value as () => unknown).bind(target);
      return async (...args: Parameters<R2Bucket['put']>) => {
        await during();
        return target.put(...args);
      };
    },
  });
  const { server, owner, guest } = await setUp(2, { FILES: bucket });
  await owner.create();
  await join(server, owner, guest);
  const [library, id] = [libraryOf(guest), crypto.randomUUID()];
  const files = new Files(library);
  await files.register(id, 100);
  during = async () => {
    during = () => Promise.resolve();
    await owner.remove(guest);
  };
  await files.put(id, 0, new Uint8Array(100).fill(1));
  // 届いた印は付くが、外れた人は、それを記録に付けられない
  expect(await count('file_chunks', 'arrived = 1')).toBe(1);
  expect((await files.status(id)).status).toBe(404);
  expect((await library.put(crypto.randomUUID(), 0, { fileIds: [id] })).status).toBe(404);
  await expectCovered();
  for (let day = 0; day < 3; day += 1) await runDaily(server, (server.time += 2 * DAY));
  expect([await stored(), await expectCovered()]).toEqual([[], 0]);
});

describe('D1 を前の時点に戻す (docs/release.md の手順)', () => {
  const TABLES = [
    'vaults',
    'vault_key_wraps',
    'households',
    'household_members',
    'household_invites',
    'household_events',
    'household_handovers',
    'products',
    'product_counts',
    'files',
    'storage_usage',
  ] as const;

  async function snapshot() {
    const rows = new Map<string, Record<string, unknown>[]>();
    for (const table of TABLES) {
      rows.set(table, (await env.DB.prepare(`SELECT * FROM ${table}`).all()).results);
    }
    return async () => {
      const statements = [...TABLES]
        .reverse()
        .map((table) => env.DB.prepare(`DELETE FROM ${table}`));
      for (const table of TABLES) {
        for (const row of rows.get(table) ?? []) {
          const columns = Object.keys(row);
          statements.push(
            env.DB.prepare(
              `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
            ).bind(...Object.values(row)),
          );
        }
      }
      await env.DB.batch(statements);
    };
  }

  /** 文書の「共有の保管庫を確かめ直してもらう」の SQL */
  const [, section = ''] = env.RELEASE_DOC.split('### 共有の保管庫を確かめ直してもらう');
  const [ask = '', steps = ''] = [...section.matchAll(/```sql\n([^]*?)```/g)].map(
    ([, text = '']) => text,
  );
  /** 「D1 を前の時点に戻す」の、必ず流す SQL */
  const [, always = ''] = /```sql\n([^]*?)```/.exec(env.RELEASE_DOC) ?? [];
  const note = async () => Object.values((await env.DB.prepare(ask).first()) ?? {})[0] as string;
  const run = (ended: string, generation: number) =>
    env.DB.batch(
      steps
        .replace('<控え>', ended)
        .replace('<世代>', String(generation))
        .split(/;\n/)
        .filter((query) => query.trim() !== '')
        .map((query) => env.DB.prepare(query)),
    );

  it('外した人・抜けた人は戻らず、なくした保管庫も戻らず、使用量が合う', async () => {
    const { server, owner, guest, others } = await setUp(4);
    const [left, stays] = others as [Person, Person];
    await owner.create();
    const gone = owner.vault;
    const body = await owner.create();
    await join(server, owner, guest, left, stays);
    for (const person of [guest, left, stays]) await addWithFile(person, body.id);
    const restore = await snapshot();

    await owner.remove(guest);
    expect((await left.leave(await left.newLeave())).status).toBe(204);
    await owner.remove();
    expect((await owner.disband(gone)).status).toBe(204);
    const after = await owner.vaultKey();
    const ended = await note();
    await restore();
    await run(ended, 2);

    for (const person of [guest, left]) {
      const { households, ended: over } = await person.list();
      expect([households, over.length]).toEqual([[], 1]);
    }
    expect((await owner.list()).households.map(({ id }) => id)).toEqual([body.id]);
    expect(await count('vaults', "kind = 'household'")).toBe(1);
    expect((await stays.shared()).keyWrap).toBeNull();
    expect(await creators(body.id)).toEqual([owner.id, stays.id].sort());
    await expectExactUsage();
    await expectCovered();

    // オーナーが確かめ直すと、戻す前のどの鍵とも、番号が重ならない
    await owner.remove();
    expect(await stays.shared()).toMatchObject({ keyVersion: 2001, needsCheck: false });
    expect(await stays.vaultKey()).toEqual(await owner.vaultKey());
    expect(await stays.vaultKey()).not.toEqual(after);
    await libraryOf(stays).add({ keyVersion: 2001 });
  });

  it('オーナーのいない保管庫には印を付けず、残った人が使い続けられる', async () => {
    const { server, owner, guest } = await setUp(2);
    await owner.create();
    await join(server, owner, guest);
    const restore = await snapshot();
    await env.DB.prepare('UPDATE households SET manager_id = NULL').run();
    expect((await owner.leave({ event: null })).status).toBe(204);
    const ended = await note();
    await restore();
    await run(ended, 2);
    expect(await guest.shared()).toMatchObject({ managerId: null, needsCheck: false });
    await libraryOf(guest).add();
  });

  it.each([
    ['前のオーナーに戻る', false],
    ['譲った後に外された前のオーナーは、オーナーに戻らない', true],
  ])('譲る前に戻すと、%s', async (_name, isRemoved) => {
    const { server, owner, guest, others } = await setUp(3);
    const [other] = others as [Person];
    const everyone = [owner, guest, other];
    await owner.create();
    await join(server, owner, guest, other);
    const asked = await agree(owner, guest);
    const restore = await snapshot();
    expect((await cancel(owner, asked)).status).toBe(204);
    await handOver(owner, guest, everyone);
    expect((await guest.rewrap(await noteOwner(guest))).status).toBe(204);
    if (isRemoved) await guest.remove(owner);
    const ended = await note();
    await restore();
    await run(ended, 2);
    // 頼んでいた譲渡も消える
    expect(await guest.shared()).toMatchObject({
      ...{ managerId: isRemoved ? null : owner.id, term: 1 },
      ...{ needsCheck: !isRemoved, handover: null, handoverMessages: [] },
    });
    if (isRemoved) {
      expect((await owner.list()).households).toEqual([]);
      return;
    }
    await owner.remove();
    expect(await guest.shared()).toMatchObject({ managerId: owner.id, term: 1 });
    // もう一度譲ると、代は、戻す前に使ったどの番号とも重ならない
    await handOver(owner, guest, everyone);
    expect(await other.shared()).toMatchObject({ managerId: guest.id, term: 2001 });
  });

  it('共有の保管庫がなくても、止めたエージェントと、切った設定が生き返らない', async () => {
    const { owner } = await setUp(2);
    const { body } = await newToken(owner.account);
    expect((await owner.browser.post(TOKENS, body)).status).toBe(204);
    await env.DB.batch(
      always
        .split(/;\n/)
        .filter((query) => query.trim() !== '')
        .map((query) => env.DB.prepare(query)),
    );
    expect(await count('agent_tokens', 'stopped_at IS NULL')).toBe(0);
    expect(await count('agent_tokens', 'stopped_at IS NOT NULL')).toBe(1);
    expect(await count('vaults', 'agent_access IS NOT 0 OR agent_people <> 0')).toBe(0);
  });

  it('戻した時点で許していた人のエージェントは、すべて切った状態から始まる', async () => {
    const { server, owner, guest } = await setUp(2);
    await owner.create();
    await join(server, owner, guest);
    await env.DB.prepare('UPDATE household_members SET agent_allowed = 1').run();
    const restore = await snapshot();
    const ended = await note();
    await restore();
    await run(ended, 2);
    expect(await count('household_members', 'agent_allowed <> 0')).toBe(0);
  });

  it('引き継ぐ前に戻すと、前のオーナーに戻り、選んだことと申し出は消える', async () => {
    const { server, owner, heir, everyone } = await setUpFamily(3);
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    const restore = await snapshot();
    expect((await sendTakeover(heir, takeover)).status).toBe(204);
    const ended = await note();
    await restore();
    await run(ended, 2);
    expect(await hostRow(owner.vault)).toMatchObject({
      ...{ manager_id: owner.id, term: 1, successor_id: null },
      ...{ takeover_id: null, takeover_at: null, takeover_ready_at: null },
    });
    expect((await sendTakeover(heir, takeover)).status).toBe(404);
    await owner.remove();
    await choose(owner, everyone, heir);
  });

  it.each([
    ['戻した先でもうオーナーがいなければ、選ばれた人を残す', false, false],
    ['選ばれた人が後で抜けていれば、残さない', false, true],
    ['戻した後にオーナーが抜けていたと分かれば、残さない', true, false],
  ])('%s', async (_name, hadOwner, heirLeft) => {
    const { owner, heir } = await setUpFamily(3);
    const orphan = () => env.DB.prepare('UPDATE households SET manager_id = NULL').run();
    if (!hadOwner) await orphan();
    await offer(heir);
    const restore = await snapshot();
    if (hadOwner) await orphan();
    const leaving = heirLeft ? heir : owner;
    expect((await leaving.leave({ event: null })).status).toBe(204);
    const ended = await note();
    await restore();
    await run(ended, 2);
    expect(await hostRow(owner.vault)).toMatchObject({
      ...{ manager_id: null, successor_id: hadOwner || heirLeft ? null : heir.id },
      ...{ takeover_id: null, takeover_at: null, takeover_ready_at: null },
    });
  });

  it('前のコードに戻していた間に残った申し出は、進める前の SQL で消え、選んだことは残る', async () => {
    const { server, owner, heir } = await setUpFamily(3);
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('down')));
    const id = await offer(heir);
    await makeReady(owner.vault, server.time);
    const takeover = await newTakeover(heir, id);
    const [, after = ''] = env.RELEASE_DOC.split('## 引き継ぎの申し出を消す');
    const [, steps = ''] = /```sql\n([^]*?)```/.exec(after) ?? [];
    expect(await count('notices')).toBe(1);
    await env.DB.batch(
      steps
        .split(/;\n/)
        .filter((query) => query.trim() !== '')
        .map((query) => env.DB.prepare(query)),
    );
    expect(await count('notices')).toBe(0);
    expect((await sendTakeover(heir, takeover)).status).toBe(404);
    expect((await hostRow(owner.vault)).successor_id).toBe(heir.id);
    // すぐに、もう一度申し出られる
    await offer(heir);
  });

  it('手順の間は、戻った人に何も渡さない', async () => {
    const { server, owner, guest } = await setUp(2);
    await owner.create();
    await join(server, owner, guest);
    Object.assign(server.env, { LIBRARY_ENABLED: 'false' });
    expect((await guest.browser.get('/api/shared')).status).toBe(404);
  });
});
