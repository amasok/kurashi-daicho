// 外す・抜ける・下げる・なくすを、壊しにいく。割り込み、重なる操作、送り直し、混ぜた ID、版の下限
import type { MemberRole } from '@torisetsu/domain/household';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { count, expectError, type Server } from './support/client.ts';
import { expectCovered, Files } from './support/files.ts';
import { admit, type Person, setUp, SHARED } from './support/household.ts';
import { expectExactUsage, Library, recordOf } from './support/library.ts';

const libraryOf = (person: Person, vault = person.vault) => new Library(person.browser, vault);

async function vaultOf(people: number, role: MemberRole = 'edit') {
  const made = await setUp(people);
  const { owner, guest, others } = made;
  await owner.create();
  for (const person of [guest, ...others]) {
    made.server.time += 1_000;
    await admit(owner, person, role);
  }
  made.server.time += 1_000;
  const [third, ...rest] = others;
  return { ...made, third: third as Person, rest };
}

/** 確かめ終わって、次の batch を流す直前に、1 度だけ割り込む */
function interrupt(server: Server, action: () => Promise<unknown>) {
  const { DB } = server.env;
  let ran = false;
  server.env.DB = {
    prepare: (query: string) => DB.prepare(query),
    batch: async (statements: D1PreparedStatement[]) => {
      if (!ran) {
        ran = true;
        await action();
      }
      return DB.batch(statements);
    },
  } as unknown as D1Database;
  return () => {
    server.env.DB = DB;
    expect(ran).toBe(true);
  };
}

const CONTENT = [
  'products',
  'files',
  'file_chunks',
  'storage_usage',
  'product_counts',
  'households',
  'household_events',
] as const;

async function dump(): Promise<string> {
  const rows: unknown[] = [];
  for (const table of CONTENT) {
    rows.push((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results);
  }
  return JSON.stringify(rows);
}

/** メンバーの記録が 2 つ (1 つは消したもの) と、付けたファイル、付けていないファイル */
async function withContents(person: Person) {
  const library = libraryOf(person);
  const files = new Files(library);
  const attached = await files.upload(300);
  const loose = await files.upload(200);
  const product = await library.add({ fileIds: [attached] });
  const deleted = await library.add();
  await library.write(deleted, 1, { deleted: true });
  const pending = crypto.randomUUID();
  expect((await files.register(pending, 100)).status).toBe(204);
  return { library, files, attached, loose, product, deleted, pending };
}

type Contents = Awaited<ReturnType<typeof withContents>>;

const WRITES: readonly (readonly [string, (made: Contents) => Promise<Response>])[] = [
  ['記録を足す', ({ library }) => library.put(crypto.randomUUID(), 0)],
  ['記録を直す', ({ library, product }) => library.put(product, 1)],
  ['完全に消す', ({ library, deleted }) => library.purge(deleted, 2)],
  ['ファイルを登録する', ({ files }) => files.register(crypto.randomUUID(), 100)],
  ['断片を置く', ({ files, pending }) => files.put(pending, 0, new Uint8Array(100).fill(1))],
  ['ファイルを消す', ({ files, loose }) => files.remove(loose)],
];

describe('確かめた後・書く前に、外される・下げられる', () => {
  it('割り込みがなければ、どれも通る (下の試しが空振りしないこと)', async () => {
    const { guest } = await vaultOf(2);
    const made = await withContents(guest);
    for (const [name, send] of WRITES) {
      expect([name, (await send(made)).ok]).toEqual([name, true]);
    }
  });

  it.each(WRITES)('%s直前に外されると、書かない', async (_name, send) => {
    const { server, owner, guest } = await vaultOf(2);
    const made = await withContents(guest);
    const removal = await owner.newRemoval(guest);
    let after = '';
    const done = interrupt(server, async () => {
      expect((await owner.sendRemoval(removal)).status).toBe(204);
      after = await dump();
    });
    const response = await send(made);
    done();
    expect(response.status).toBe(404);
    expect(await dump()).toBe(after);
    await expectExactUsage();
    await expectCovered();
  });

  it.each(WRITES)('%s直前に下げられると、書かない', async (_name, send) => {
    const { server, owner, guest } = await vaultOf(2);
    const made = await withContents(guest);
    const lower = await owner.newRole(guest, 'view');
    let after = '';
    const done = interrupt(server, async () => {
      expect((await owner.sendRole(guest, lower)).status).toBe(204);
      after = await dump();
    });
    const response = await send(made);
    done();
    await expectError(response, 403, 'view_only');
    expect(await dump()).toBe(after);
  });

  it('外した人は、前に置いた断片も、知らせも読めず、名札も変えられない', async () => {
    const { owner, guest } = await vaultOf(2);
    const { library, files, attached, pending } = await withContents(guest);
    const tag = await guest.newRename('household-member', '新しい名前');
    const home = await guest.newRename('household', '架空の家');
    await owner.remove(guest);
    const responses = [
      await files.read(attached),
      await files.status(pending),
      await guest.browser.get(`/api/library/vaults/${library.vaultId}/products?after=0`),
      await guest.browser.get(`${SHARED}/${guest.vault}/events?since=0`),
      await guest.sendRename('household-member', tag),
      await guest.sendRename('household', home),
    ];
    expect(responses.map(({ status }) => status)).toEqual([404, 404, 404, 404, 404, 404]);
    const listed = await guest.list();
    expect(listed.households).toEqual([]);
    expect(Object.keys(listed.ended[0] ?? {}).sort()).toEqual(['endedAt', 'id', 'reason']);
  });

  it('確かめ直しを待つ間のメンバーは、断片も読めず、何も書けない', async () => {
    const { owner, guest } = await vaultOf(2);
    const made = await withContents(guest);
    const tag = await guest.newRename('household-member', '新しい名前');
    const home = await guest.newRename('household', '架空の家');
    await env.DB.prepare('UPDATE households SET check_due = 1, version_floor = 2000').run();
    const before = await dump();
    expect((await made.files.read(made.attached)).status).toBe(404);
    for (const [name, send] of WRITES) {
      expect([name, (await send(made)).status]).toEqual([name, 404]);
    }
    expect((await guest.sendRename('household-member', tag)).status).toBe(404);
    expect((await guest.sendRename('household', home)).status).toBe(404);
    expect((await guest.disband()).status).toBe(403);
    expect(await dump()).toBe(before);
    expect((await owner.list()).households).toHaveLength(1);
  });
});

describe('重なる操作', () => {
  it('外す直前に本人が抜けると、外すほうを断り、受け取り直せば入れ替えられる', async () => {
    const { server, owner, guest, third } = await vaultOf(3);
    await libraryOf(guest).add();
    const removal = await owner.newRemoval(guest);
    const done = interrupt(server, async () => {
      expect((await guest.leave({ event: null })).status).toBe(204);
    });
    const response = await owner.sendRemoval(removal);
    done();
    await expectError(response, 409, 'household_changed');
    expect(await count('household_events', "kind = 'removed'")).toBe(0);
    expect(await owner.shared()).toMatchObject({ keyVersion: 1, needsNewKey: true });
    await owner.remove();
    expect(await third.vaultKey()).toEqual(await owner.vaultKey());
    await expectExactUsage();
  });

  it('抜ける直前に外されると、抜けるほうを断り、「外された」のままにする', async () => {
    const { server, owner, guest } = await vaultOf(2);
    const body = await guest.newLeave();
    const removal = await owner.newRemoval(guest);
    const done = interrupt(server, async () => {
      expect((await owner.sendRemoval(removal)).status).toBe(204);
    });
    const response = await guest.leave(body);
    done();
    expect(response.status).toBe(404);
    expect((await guest.list()).ended).toMatchObject([{ reason: 'removed' }]);
    expect(await count('household_events', "kind = 'left'")).toBe(0);
    expect((await owner.shared()).needsNewKey).toBe(false);
  });

  it('下げる直前に鍵が入れ替わると、前の鍵の知らせを入れない', async () => {
    const { server, owner, guest, third } = await vaultOf(3);
    const lower = await owner.newRole(third, 'view');
    const removal = await owner.newRemoval(guest);
    const done = interrupt(server, async () => {
      expect((await owner.sendRemoval(removal)).status).toBe(204);
    });
    const response = await owner.sendRole(third, lower);
    done();
    await expectError(response, 409, 'vault_key_changed');
    expect(await count('household_events', "kind = 'role-changed'")).toBe(0);
  });

  it('なくす直前に認められるか、記録が足されると、なくさない', async () => {
    const { server, owner, guest } = await setUp(2);
    await owner.create();
    const invite = await owner.invite();
    await guest.join(invite);
    const approval = await owner.newApproval(invite.id);
    let done = interrupt(server, async () => {
      expect((await owner.sendApproval(invite.id, approval)).status).toBe(204);
    });
    let response = await owner.disband();
    done();
    await expectError(response, 409, 'household_has_members');
    await owner.remove(guest);
    done = interrupt(server, async () => {
      await libraryOf(owner).add({ keyVersion: 2 });
    });
    response = await owner.disband();
    done();
    await expectError(response, 409, 'household_not_empty');
    expect(await count('vaults', "kind = 'household'")).toBe(1);
    await expectExactUsage();
  });
});

describe('応答を捨てた後の送り直し', () => {
  it('外した後に名前が変わっても、同じ要求は成功にし、何も戻さない', async () => {
    const { owner, guest } = await vaultOf(3);
    const removal = await owner.remove(guest);
    const home = await owner.newRename('household', '架空の家');
    expect((await owner.sendRename('household', home)).status).toBe(204);
    const before = await dump();
    expect((await owner.sendRemoval(removal)).status).toBe(204);
    expect(await dump()).toBe(before);
  });

  it('もう 1 回入れ替わった後の、前の要求は断り、何も変えない', async () => {
    const { owner, guest, third } = await vaultOf(3);
    const first = await owner.remove(guest);
    await owner.remove(third);
    const before = await dump();
    await expectError(await owner.sendRemoval(first), 409, 'vault_key_changed');
    expect(await dump()).toBe(before);
    expect((await owner.shared()).keyVersion).toBe(3);
  });

  it('外した人を招き直した後に、前の「外す」が届いても、もう一度は外さない', async () => {
    const { server, owner, guest } = await vaultOf(2);
    const removal = await owner.remove(guest);
    server.time += 1_000;
    await admit(owner, guest);
    await owner.sendRemoval(removal);
    expect((await owner.shared()).members).toHaveLength(2);
    expect((await guest.list()).households).toHaveLength(1);
  });
});

describe('ほかの保管庫の人と鍵を混ぜる', () => {
  it('どれも断り、どちらの保管庫も変えない', async () => {
    const { server, owner, guest, others } = await setUp(4);
    const [other, stranger] = others as [Person, Person];
    await owner.create();
    server.time += 1_000;
    await admit(owner, guest);
    await other.create();
    server.time += 1_000;
    await admit(other, stranger);
    const [mine, theirs] = [await owner.newRemoval(guest), await other.newRemoval(stranger)];
    const role = await owner.newRole(guest, 'view');
    const before = await dump();
    const statuses = [
      // ほかの保管庫の人を、外す相手や残す相手に混ぜる
      await owner.sendRemoval({ ...mine, removed: theirs.removed }),
      await owner.sendRemoval({ ...mine, removed: [...mine.removed, ...theirs.removed] }),
      // ほかの保管庫へ、自分の要求を送る
      await owner.sendRemoval(mine, other.vault),
      await owner.sendRole(stranger, role),
      await owner.sendRole(stranger, role, other.vault),
      await owner.disband(other.vault),
    ].map(({ status }) => status);
    expect(statuses).toEqual([409, 409, 404, 404, 404, 404]);
    expect(await dump()).toBe(before);
  });
});

describe('版の下限の境目', () => {
  it('名前は、下限がいまの版より小さければ版の次、同じか大きければ下限の次だけを受ける', async () => {
    const { owner } = await vaultOf(2);
    const send = async (version: number) => {
      const body = await owner.newRename('household', `架空の家 ${String(version)}`);
      return (await owner.sendRename('household', { ...body, name: { ...body.name, version } }))
        .status;
    };
    const floor = (value: number) =>
      env.DB.prepare('UPDATE households SET version_floor = ?').bind(value).run();
    expect(await send(2)).toBe(204);
    await floor(1);
    expect([await send(2), await send(4), await send(3)]).toEqual([409, 409, 204]);
    await floor(3);
    expect([await send(3), await send(5), await send(4)]).toEqual([409, 409, 204]);
    await floor(2000);
    expect([await send(5), await send(2000), await send(2002), await send(2001)]).toEqual([
      409, 409, 409, 204,
    ]);
  });
});

/** 共有の保管庫の行が、入っている人とずれていないこと */
async function expectConsistent() {
  const none = async (query: string) => {
    expect([query, (await env.DB.prepare(query).all()).results]).toEqual([query, []]);
  };
  const active =
    'SELECT 1 FROM household_members AS m WHERE m.ended_at IS NULL AND m.vault_id = t.vault_id AND m.account_id =';
  const household = "t.vault_id IN (SELECT id FROM vaults WHERE kind = 'household')";
  await none(
    `SELECT * FROM products AS t WHERE ${household} AND t.record IS NOT NULL AND NOT EXISTS (${active} t.created_by)`,
  );
  await none(`SELECT * FROM files AS t WHERE ${household} AND NOT EXISTS (${active} t.created_by)`);
  await none(
    `SELECT t.holder_id FROM vault_key_wraps AS t WHERE t.holder_kind IN ('member', 'shared') AND NOT EXISTS (${active} t.holder_id)`,
  );
  await none(
    "SELECT t.holder_id FROM vault_key_wraps AS t JOIN vaults AS v ON v.id = t.vault_id WHERE v.kind = 'household' AND t.holder_kind <> 'household-key' AND t.key_version <> v.key_version",
  );
  await expectExactUsage();
  await expectCovered();
}

describe('無作為に混ぜた操作', () => {
  it.each([3, 11, 29])(
    '足す・外す・抜ける・招き直す・下げる・消すを混ぜても、行と使用量が合う (種 %i)',
    async (start) => {
      const { server, owner, guest, others } = await setUp(4);
      const people = [guest, ...others];
      await owner.create();
      const vault = owner.vault;
      for (const person of people) {
        server.time += 1_000;
        await admit(owner, person);
      }
      let seed = start;
      const random = (below: number) => {
        seed = (seed * 48271) % 2147483647;
        return seed % below;
      };
      const roles = new Map<Person, MemberRole>(people.map((person) => [person, 'edit']));
      const out = new Set<Person>();
      let keyVersion = 1;
      let removals = 0;
      const done: string[] = [];
      for (let step = 0; step < 36; step += 1) {
        server.time += 1_000;
        const inside = people.filter((person) => !out.has(person));
        const person = inside[random(inside.length || 1)];
        const writers = [owner, ...inside.filter((one) => roles.get(one) === 'edit')];
        const writer = writers[random(writers.length)] ?? owner;
        const library = libraryOf(writer, vault);
        const kind = random(8);
        done.push(String(kind));
        if (kind <= 1) {
          const file = await new Files(library).upload(50 + random(200));
          await library.write(crypto.randomUUID(), 0, {
            keyVersion,
            record: recordOf(40 + random(200)),
            fileIds: random(2) ? [file] : [],
          });
        } else if (kind === 2) {
          const found = (await library.page()).products.filter((one) => one.record !== null);
          const target = found[random(found.length || 1)];
          if (target) {
            if (target.deletedAt === null) {
              await library.write(target.id, target.version, { keyVersion, deleted: true });
            } else {
              const purged = await owner.browser.post(
                `${libraryOf(owner, vault).path(target.id)}/purge`,
                { generation: 1, version: target.version },
              );
              expect(purged.status).toBe(204);
            }
          }
        } else if (kind === 3 && person) {
          await owner.remove(person);
          out.add(person);
          keyVersion += 1;
          removals += 1;
        } else if (kind === 4 && person) {
          expect((await person.leave({ event: null }, vault)).status).toBe(204);
          out.add(person);
        } else if (kind === 5 && out.size > 0) {
          const back = [...out][random(out.size)] as Person;
          await admit(owner, back);
          out.delete(back);
          roles.set(back, 'edit');
        } else if (kind === 6 && person) {
          const role = roles.get(person) === 'edit' ? 'view' : 'edit';
          await owner.setRole(person, role);
          roles.set(person, role);
        } else if (kind === 7 && (await owner.shared()).needsNewKey) {
          await owner.remove();
          keyVersion += 1;
          removals += 1;
        }
        try {
          await expectConsistent();
        } catch (error) {
          throw new Error(`操作の並び ${done.join('')}`, { cause: error });
        }
      }
      expect((await owner.shared()).previousKeys).toHaveLength(removals);
      expect((await owner.shared()).members).toHaveLength(1 + people.length - out.size);
    },
    60_000,
  );
});
