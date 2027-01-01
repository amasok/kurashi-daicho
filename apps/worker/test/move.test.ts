// 記録を別の保管庫へ移す API (docs/stage-5.md の「保管庫の間で移す」)
import { listProductsResponseSchema, type MoveProductRequest } from '@torisetsu/contract/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { count, dump, expectError } from './support/client.ts';
import { expectCovered, Files } from './support/files.ts';
import { admit, type Person, setUp } from './support/household.ts';
import { beforeBatch } from './support/interrupt.ts';
import { expectExactUsage, Library, recordOf, setUsage } from './support/library.ts';
import { meteredD1 } from './support/metered.ts';
import { DAY } from './support/reset.ts';

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const newEvent = () => ({ id: crypto.randomUUID(), keyVersion: 1, content: recordOf(60) });

/** オーナーと編集できる 2 人が入った保管庫と、それぞれの自分だけの保管庫 */
async function withVaults(overrides: Parameters<typeof setUp>[1] = {}) {
  const { server, owner, guest, others } = await setUp(3, overrides);
  const [third] = others;
  if (!third) throw new Error('unexpected');
  const { id } = await owner.create();
  await admit(owner, guest);
  await admit(owner, third);
  const of = (person: Person) => {
    const [shared, own] = [
      new Library(person.browser, id),
      new Library(person.browser, person.account),
    ];
    return {
      person,
      id: person.id,
      shared,
      own,
      files: new Files(shared),
      ownFiles: new Files(own),
    };
  };
  return { server, vault: id, owner: of(owner), guest: of(guest), third: of(third) };
}

type Member = Awaited<ReturnType<typeof withVaults>>['owner'];

const setRole = (person: Member, role: 'view' | 'edit') =>
  run('UPDATE household_members SET role = ? WHERE account_id = ?', role, person.id);

const expectExact = async () => {
  await expectExactUsage();
  await expectCovered();
};

/** 共有から、本人の自分だけの保管庫へ移す */
function takeOut(member: Member, product: string, version = 1, event = newEvent()) {
  const body = member.shared.newMove(member.own, version, { event });
  return { body, send: () => member.shared.move(product, body) };
}

const fileRow = (id: string) => env.DB.prepare('SELECT * FROM files WHERE id = ?').bind(id).first();

describe('移す', () => {
  it('移した先に版 1 で出て、元は消した印になる。書類も使用量も、ちょうど 1 つ分だけ残る', async () => {
    const { guest, vault } = await withVaults();
    const [kept, dropped] = [await guest.ownFiles.upload(300), await guest.ownFiles.upload(200)];
    const product = await guest.own.add({ fileIds: [kept, dropped] });
    await guest.own.write(product, 1, { fileIds: [kept] });
    const before = await fileRow(dropped);
    const record = recordOf(140);
    const body = guest.own.newMove(guest.shared, 2, { to: { record } });

    expect((await guest.own.move(product, body)).status).toBe(204);

    const { productId } = body.to;
    expect(await guest.shared.find(productId)).toMatchObject({
      version: 1,
      keyVersion: 1,
      record,
      deletedAt: null,
      createdBy: guest.id,
    });
    expect(await guest.own.find(product)).toMatchObject({ version: 3, record: null });
    expect(await fileRow(kept)).toMatchObject({
      vault_id: vault,
      product_id: productId,
      state: 'attached',
    });
    // 外した書類も移り、消す日は変わらない
    expect(await fileRow(dropped)).toEqual({ ...before, vault_id: vault, product_id: productId });
    expect((await guest.files.read(kept)).status).toBe(200);
    expect(await count('household_events', "kind = 'moved-out'")).toBe(0);
    await expectExact();
    // 続けて直せて、外した書類も戻せる
    await guest.shared.write(productId, 1, { fileIds: [kept, dropped] });
    await expectExact();
  });

  it('送り直しは、何も書かずに成功になる。権限を下げられた後でも同じ', async () => {
    const { guest } = await withVaults();
    const product = await guest.shared.add({ fileIds: [await guest.files.upload()] });
    const { send, body } = takeOut(guest, product);
    expect((await send()).status).toBe(204);
    const before = await dump();
    // 置いてあるのは前に送った暗号文なので、いま送ったものを使わないように伝える
    const resent = await send();
    expect([resent.status, await resent.json()]).toEqual([200, { alreadyMoved: true }]);
    await setRole(guest, 'view');
    const lowered = await dump();
    expect((await send()).status).toBe(200);
    expect(await dump()).toBe(lowered);
    await setRole(guest, 'edit');
    expect(await dump()).toBe(before);
    // 別の移した先なら、もうないので断る
    const other = { ...body, to: { ...body.to, productId: crypto.randomUUID() } };
    await expectError(await guest.shared.move(product, other), 409, 'version_conflict');
    expect(await dump()).toBe(before);
  });

  it('同じ記録を 2 つの行き先へ同時に移しても、片方だけになる', async () => {
    const { guest } = await withVaults();
    const product = await guest.shared.add();
    const responses = await Promise.all(
      [takeOut(guest, product), takeOut(guest, product), takeOut(guest, product)].map(({ send }) =>
        send(),
      ),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 409, 409]);
    expect(await count('products', 'record IS NOT NULL')).toBe(1);
    expect(await count('household_events', "kind = 'moved-out'")).toBe(1);
    await expectExact();
  });

  it('確かめてから書くまでに、ほかの人が直していたら断り、直した中身は残る', async () => {
    const { server, owner, guest } = await withVaults();
    const product = await guest.shared.add();
    const edited = recordOf(90);
    const after = beforeBatch(server, /product_moves/, () =>
      owner.shared.write(product, 1, { record: edited }),
    );
    await expectError(await takeOut(guest, product).send(), 409, 'version_conflict');
    expect(await dump()).toBe(after());
    expect(await owner.shared.find(product)).toMatchObject({ version: 2, record: edited });
  });

  it('移した後に、元へ遅れて届いた編集は、版が違うと断る', async () => {
    const { owner, guest } = await withVaults();
    const product = await guest.shared.add();
    expect((await takeOut(guest, product).send()).status).toBe(204);
    const before = await dump();
    await expectError(await owner.shared.put(product, 1), 409, 'version_conflict');
    await expectError(await owner.shared.put(product, 2), 409, 'version_conflict');
    expect(await dump()).toBe(before);
  });

  it('消したものと、完全に消したものは移せない', async () => {
    const { guest } = await withVaults();
    const product = await guest.own.add();
    await guest.own.write(product, 1, { deleted: true });
    const move = (version: number) =>
      guest.own.move(product, guest.own.newMove(guest.shared, version));
    await expectError(await move(2), 409, 'version_conflict');
    expect((await guest.own.purge(product, 2)).status).toBe(204);
    await expectError(await move(3), 409, 'version_conflict');
    expect(await count('product_moves')).toBe(0);
  });
});

describe('移した先を返す', () => {
  it('共有の保管庫ではいつも返す。自分だけの保管庫では、頼まれたときだけ返す', async () => {
    const { guest, vault } = await withVaults();
    const [mine, ours] = [await guest.own.add(), await guest.shared.add()];
    const into = guest.own.newMove(guest.shared);
    expect((await guest.own.move(mine, into)).status).toBe(204);
    const out = takeOut(guest, ours);
    expect((await out.send()).status).toBe(204);

    expect(await guest.shared.find(ours)).toMatchObject({
      record: null,
      movedTo: { vaultId: guest.own.vaultId, productId: out.body.to.productId },
    });
    expect(await guest.own.find(mine)).not.toHaveProperty('movedTo');
    const asked = await guest.own.page(0, '&moves=1');
    expect(asked.products.find(({ id }) => id === mine)).toMatchObject({
      movedTo: { vaultId: vault, productId: into.to.productId },
    });
    const path = `/api/library/vaults/${guest.own.vaultId}/products`;
    await expectError(await guest.person.browser.get(`${path}?moves=2`), 400, 'invalid_request');
    // ただ消したものには付かない
    const purged = await guest.own.add();
    await guest.own.write(purged, 1, { deleted: true });
    await guest.own.purge(purged, 2);
    const response = await guest.person.browser.get(`${path}?after=0&moves=1`);
    const { products } = listProductsResponseSchema.parse(await response.json());
    expect(products.find(({ id }) => id === purged)).not.toHaveProperty('movedTo');
  });

  it('移した先を開けない人には返さず、完全に消したものと同じに見せる', async () => {
    const { owner, guest, third } = await withVaults();
    const [ours, purged] = [await guest.shared.add(), await guest.shared.add()];
    await setRole(third, 'view');
    const { send, body } = takeOut(guest, ours);
    expect((await send()).status).toBe(204);
    await guest.shared.write(purged, 1, { deleted: true });
    await guest.shared.purge(purged, 2);

    for (const { shared } of [owner, third]) {
      for (const query of ['', '&moves=1']) {
        const { products } = await shared.page(0, query);
        const [moved, gone] = [ours, purged].map((id) => products.find((it) => it.id === id));
        expect(moved).toMatchObject({ id: ours, version: 2, record: null });
        expect(Object.keys(moved ?? {})).toEqual(Object.keys(gone ?? {}));
        expect(JSON.stringify(products)).not.toContain(body.to.vaultId);
        expect(JSON.stringify(products)).not.toContain(body.to.productId);
      }
    }
    expect(await guest.shared.find(ours)).toHaveProperty('movedTo', {
      vaultId: guest.own.vaultId,
      productId: body.to.productId,
    });
  });

  it('別の共有の保管庫へ移したものは、そこにいま入っている人にだけ返す。見るだけの人にも返す', async () => {
    const { owner, guest, third } = await withVaults();
    const ours = await owner.shared.add();
    const { id: club } = await owner.person.create();
    await admit(owner.person, guest.person, 'view');
    const to = new Library(owner.person.browser, club);
    const body = owner.shared.newMove(to, 1, { event: newEvent() });
    expect((await owner.shared.move(ours, body)).status).toBe(204);

    const movedTo = { vaultId: club, productId: body.to.productId };
    expect(await owner.shared.find(ours)).toHaveProperty('movedTo', movedTo);
    expect(await guest.shared.find(ours)).toHaveProperty('movedTo', movedTo);
    expect(await third.shared.find(ours)).not.toHaveProperty('movedTo');
    await run(
      'UPDATE household_members SET ended_at = 1 WHERE vault_id = ? AND account_id = ?',
      club,
      guest.id,
    );
    expect(await guest.shared.find(ours)).not.toHaveProperty('movedTo');
  });

  it.each([
    ['開けない、自分だけの保管庫', false],
    ['開ける、共有の保管庫', true],
  ])('読む行は、移した先が%sでも、移したもの 1 つにつき 4 行まで', async (_, isOpen) => {
    const { DB, read } = meteredD1(env.DB);
    const { owner, guest } = await withVaults({ DB });
    const ids = await Promise.all([1, 2, 3, 4].map(() => guest.shared.add()));
    const rowsOf = async () => {
      const before = read();
      await owner.shared.page();
      return read() - before;
    };
    for (const id of ids) {
      await guest.shared.write(id, 1, { deleted: true });
    }
    for (const id of ids.slice(2)) await guest.shared.purge(id, 2);
    const to = isOpen ? (await owner.person.create()).id : guest.own.vaultId;
    const purged = await rowsOf();
    for (const id of ids.slice(0, 2)) {
      await run('UPDATE products SET record = NULL WHERE id = ?', id);
      await run(
        'INSERT INTO product_moves VALUES (?, ?, ?, ?)',
        guest.shared.vaultId,
        id,
        to,
        crypto.randomUUID(),
      );
    }
    expect((await rowsOf()) - purged).toBeLessThanOrEqual(2 * 4);
  });
});

describe('共有の保管庫から移せる人', () => {
  it('入れた人とオーナーだけ。オーナーがいなければ、編集できる人ならだれでも移せる', async () => {
    const { owner, guest, third, vault } = await withVaults();
    const add = () => guest.shared.add();
    const [first, second, last] = [await add(), await add(), await add()];
    const byOwner = await owner.shared.add();
    const before = await dump();
    await expectError(await takeOut(third, first).send(), 403, 'not_creator');
    await expectError(await takeOut(guest, byOwner).send(), 403, 'not_creator');
    expect(await dump()).toBe(before);
    expect((await takeOut(guest, first).send()).status).toBe(204);
    expect((await takeOut(owner, second).send()).status).toBe(204);
    await expectExact();

    await run('UPDATE households SET manager_id = NULL WHERE vault_id = ?', vault);
    await setRole(third, 'view');
    await expectError(await takeOut(third, last).send(), 403, 'view_only');
    await setRole(third, 'edit');
    await run('UPDATE households SET check_due = 1 WHERE vault_id = ?', vault);
    await expectError(await takeOut(third, last).send(), 404, 'not_found');
    await run('UPDATE households SET check_due = 0 WHERE vault_id = ?', vault);
    expect((await takeOut(third, last).send()).status).toBe(204);
    await expectExact();
  });

  it('ほかの人の書類が付いていれば、オーナーだけ。移した人の分に数え直す', async () => {
    const { owner, guest, third } = await withVaults();
    const [mine, theirs] = [await guest.files.upload(300), await third.files.upload(500)];
    const product = await guest.shared.add({ fileIds: [mine] });
    await third.shared.write(product, 1, { fileIds: [mine, theirs] });
    // 外して 30 日以内のものも数える
    await third.shared.write(product, 2, { fileIds: [mine] });
    const before = await dump();
    await expectError(await takeOut(guest, product, 3).send(), 403, 'others_files');
    expect(await dump()).toBe(before);
    const { send, body } = takeOut(owner, product, 3);
    expect((await send()).status).toBe(204);
    expect(await fileRow(theirs)).toMatchObject({
      created_by: owner.id,
      vault_id: owner.own.vaultId,
      product_id: body.to.productId,
      state: 'detached',
    });
    await expectExact();
    // 元の人は、もう読めない
    expect((await guest.files.read(mine)).status).toBe(404);
  });

  it('見るだけの人・外された人・ほかの保管庫のオーナーが直に呼んでも、何も変わらない', async () => {
    const { owner, guest, third } = await withVaults();
    const product = await guest.shared.add();
    const mine = await guest.own.add();
    const privately = await third.own.add();
    await setRole(guest, 'view');
    await run('UPDATE household_members SET ended_at = 1 WHERE account_id = ?', third.id);
    const before = await dump();
    await expectError(await takeOut(guest, product).send(), 403, 'view_only');
    await expectError(await takeOut(third, product).send(), 404, 'not_found');
    // 書けない保管庫へは、入れられない
    const into = (from: Member, id: string, to: Library) => from.own.move(id, from.own.newMove(to));
    await expectError(await into(guest, mine, guest.shared), 403, 'destination_unavailable');
    await expectError(await into(third, privately, third.shared), 403, 'destination_unavailable');
    // ほかの人の、自分だけの保管庫から取ることも、そこへ入れることもできない
    const stolen = new Library(owner.person.browser, guest.own.vaultId);
    await expectError(await stolen.move(mine, stolen.newMove(owner.own)), 404, 'not_found');
    const byOwner = owner.shared.newMove(stolen, 1, { event: newEvent() });
    await expectError(await owner.shared.move(product, byOwner), 403, 'destination_unavailable');
    expect(await dump()).toBe(before);
  });
});

describe('断る', () => {
  it('知らせの有無・同じ保管庫・使われている ID・知らない項目', async () => {
    const { guest } = await withVaults();
    const [mine, ours] = [await guest.own.add(), await guest.shared.add()];
    const before = await dump();
    const invalid = async (from: Library, id: string, body: MoveProductRequest) => {
      await expectError(await from.move(id, body), 400, 'invalid_request');
    };
    await invalid(guest.shared, ours, guest.shared.newMove(guest.own));
    await invalid(guest.own, mine, guest.own.newMove(guest.shared, 1, { event: newEvent() }));
    await invalid(guest.own, mine, guest.own.newMove(guest.own));
    // すでにある記録を、上書きできない
    await invalid(guest.own, mine, guest.own.newMove(guest.shared, 1, { to: { productId: ours } }));
    await invalid(guest.own, mine, {
      ...guest.own.newMove(guest.shared),
      extra: 1,
    } as MoveProductRequest);
    expect(await dump()).toBe(before);
  });

  it('世代と、どちらかの保管庫の鍵の版が違う', async () => {
    const { guest } = await withVaults();
    const [mine, ours] = [await guest.own.add(), await guest.shared.add()];
    const before = await dump();
    const { own, shared } = guest;
    await expectError(
      await own.move(mine, own.newMove(shared, 1, { generation: 2 })),
      409,
      'generation_changed',
    );
    await expectError(
      await own.move(mine, own.newMove(shared, 1, { to: { keyVersion: 2 } })),
      409,
      'vault_key_changed',
    );
    await expectError(
      await takeOut(guest, ours, 1, { ...newEvent(), keyVersion: 2 }).send(),
      409,
      'vault_key_changed',
    );
    expect(await dump()).toBe(before);
  });

  it('移す先の 2,000 個・記録 20 MB・ファイル 1 GB と 5,000 個・1 日の回数', async () => {
    const { owner, guest, vault } = await withVaults();
    const file = await guest.files.upload(500);
    const product = await guest.shared.add({ fileIds: [file] });
    const refused = async (error: string, status = 409) => {
      const before = await dump();
      const { shared, own } = owner;
      const body = shared.newMove(own, 1, { event: newEvent() });
      await expectError(await shared.move(product, body), status, error);
      expect(await dump()).toBe(before);
    };
    await run('INSERT OR REPLACE INTO product_counts VALUES (?, 2000)', owner.own.vaultId);
    await refused('product_limit_reached');
    await run('UPDATE product_counts SET products = 1999 WHERE vault_id = ?', owner.own.vaultId);

    const { accountId } = owner.person.account.request;
    await setUsage(accountId, 20_000_000 - 99);
    await refused('record_storage_full');
    const setFiles = (bytes: number, files: number) =>
      run(
        'INSERT OR REPLACE INTO storage_usage (scope, record_bytes, file_bytes, files) VALUES (?, 0, ?, ?)',
        accountId,
        bytes,
        files,
      );
    await setFiles(1_000_000_000 - 499, 1);
    await refused('file_storage_full');
    await setFiles(0, 5_000);
    await refused('file_storage_full');
    await setFiles(1_000_000_000 - 500, 4_999);

    // 2 回と、ファイル 2 個ごとに 1 回
    const limit = Number(env.LIBRARY_WRITE_DAILY_LIMIT);
    await run('UPDATE product_write_counts SET writes = ?', limit - 2);
    await refused('daily_limit_reached', 429);
    await run('UPDATE product_write_counts SET writes = ?', limit - 3);
    const body = owner.shared.newMove(owner.own, 1, { event: newEvent() });
    expect((await owner.shared.move(product, body)).status).toBe(204);
    const counted = await env.DB.prepare('SELECT writes FROM product_write_counts').first('writes');
    expect(counted).toBe(limit);
    expect(vault).not.toBe(owner.own.vaultId);
  });

  it('上限に達していても、自分が入れたものは移せる', async () => {
    const { guest } = await withVaults();
    const product = await guest.shared.add({ fileIds: [await guest.files.upload()] });
    await run(
      'UPDATE storage_usage SET record_bytes = 20000000, file_bytes = 1000000000, files = 5000 WHERE scope = ?',
      guest.id,
    );
    expect((await takeOut(guest, product).send()).status).toBe(204);
  });
});

describe('知らせ', () => {
  it('共有から外へ移すと、移した人の名前で、元の保管庫の全員に知らせる', async () => {
    const { owner, guest, third } = await withVaults();
    const product = await guest.shared.add();
    const event = newEvent();
    expect((await takeOut(owner, product, 1, event).send()).status).toBe(204);
    const events = await third.person.events(0, third.shared.vaultId);
    expect(events.find(({ kind }) => kind === 'moved-out')).toMatchObject({
      id: event.id,
      kind: 'moved-out',
      accountId: owner.id,
      keyVersion: 1,
      content: event.content,
    });
  });
});

it('1 回で書く行は 16 行と、ファイル 1 つにつき 3 行まで。1 文に渡す値は 100 個まで', async () => {
  const { DB, written, mostValues } = meteredD1(env.DB);
  const { owner, guest, third, server } = await withVaults({ DB });
  const rowsOf = async (action: () => Promise<Response>, status = 204) => {
    const before = written();
    expect((await action()).status).toBe(status);
    return written() - before;
  };
  // 使用量と回数の行がもうある、2 回目以降で数える
  await owner.own.add();
  const plain = await rowsOf(takeOut(owner, await guest.shared.add()).send);
  const mixed = [
    await guest.files.upload(),
    await third.files.upload(),
    await owner.files.upload(),
    await guest.files.upload(),
  ];
  const product = await guest.shared.add({ fileIds: mixed });
  const { send } = takeOut(owner, product);
  const withFiles = await rowsOf(send);
  expect([plain, withFiles]).toEqual([11, 20]);
  expect(await rowsOf(send, 200)).toBe(0);
  expect(mostValues()).toBeLessThanOrEqual(100);
  expect(server.time).toBeGreaterThan(DAY);
});

it('足す・直す・消す・移すを無作為に繰り返しても、数えた使用量が残っているものと同じ', async () => {
  const { owner, guest, third } = await withVaults();
  let seed = 20_261_228;
  const pick = (size: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((seed / 2_147_483_648) * size);
  };
  interface Live {
    readonly at: 'shared' | 'own';
    readonly owner: Member;
    readonly id: string;
    version: number;
    fileIds: string[];
  }
  let live: Live[] = [];
  const members = [owner, guest, third];
  const choose = <T>(items: readonly T[]) => items[pick(items.length)] as T;
  let moves = 0;
  for (let step = 0; step < 90; step++) {
    const member = choose(members);
    const at = choose(['shared', 'own'] as const);
    const usable = live.filter((one) => one.at === 'shared' || one.owner === member);
    const target = usable.length > 0 ? choose(usable) : undefined;
    if (!target || pick(4) === 0) {
      const files = at === 'shared' ? member.files : member.ownFiles;
      const fileIds = await Promise.all(
        Array.from({ length: pick(3) }, () => files.upload(30 + pick(300))),
      );
      const id = await member[at].add({ fileIds, record: recordOf(30 + pick(200)) });
      live.push({ at, owner: member, id, version: 1, fileIds });
    } else if (pick(3) === 0) {
      const added = await (target.at === 'shared' ? member.files : member.ownFiles).upload(50);
      target.fileIds = [...target.fileIds.slice(pick(2)), added];
      target.version = await member[target.at].write(target.id, target.version, {
        fileIds: target.fileIds,
        record: recordOf(30 + pick(200)),
      });
    } else {
      const next = target.at === 'shared' ? 'own' : 'shared';
      const body = member[target.at].newMove(member[next], target.version, {
        to: { record: recordOf(30 + pick(200)) },
        event: target.at === 'shared' ? newEvent() : null,
      });
      const { status } = await member[target.at].move(target.id, body);
      expect([204, 403]).toContain(status);
      if (status === 204) {
        moves++;
        live = live.filter((one) => one !== target);
        live.push({ ...target, at: next, owner: member, id: body.to.productId, version: 1 });
      }
    }
    if (step % 15 === 0) await expectExact();
  }
  await expectExact();
  expect(moves).toBeGreaterThan(20);
  expect(await count('products', 'record IS NOT NULL')).toBe(live.length);
}, 60_000);
