// 記録を別の保管庫へ移す API を、壊しにいく側 (docs/stage-5.md)。名前と製品は架空のもの
import type { MoveProductRequest } from '@torisetsu/contract/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { count, dump, expectError, ORIGIN } from './support/client.ts';
import { expectCovered, Files } from './support/files.ts';
import { admit, type Person, setUp } from './support/household.ts';
import { beforeBatch } from './support/interrupt.ts';
import { expectExactUsage, Library, recordOf } from './support/library.ts';

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const newEvent = () => ({ id: crypto.randomUUID(), keyVersion: 1, content: recordOf(60) });

async function withVaults() {
  const { server, owner, guest, others } = await setUp(3);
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
    return { person, id: person.id, shared, own, files: new Files(shared) };
  };
  return { server, vault: id, owner: of(owner), guest: of(guest), third: of(third) };
}

const expectExact = async () => {
  await expectExactUsage();
  await expectCovered();
};

/** 1 つも行を書かずに断る */
async function refused(send: () => Promise<Response>, status: number, error: string) {
  const before = await dump();
  await expectError(await send(), status, error);
  expect(await dump()).toBe(before);
}

describe('直に呼ぶ', () => {
  it('偽の ID と、元と違う置き場所では、何も書かない', async () => {
    const { owner, guest } = await withVaults();
    const [mine, ours] = [await guest.own.add(), await guest.shared.add()];
    const nowhere = new Library(guest.person.browser, crypto.randomUUID());
    // ないか、入っていない移す先
    await refused(
      () => guest.own.move(mine, guest.own.newMove(nowhere)),
      403,
      'destination_unavailable',
    );
    // ほかの人の、自分だけの保管庫
    await refused(
      () => guest.own.move(mine, guest.own.newMove(owner.own)),
      403,
      'destination_unavailable',
    );
    // 記録の ID と保管庫の食い違い (ほかの保管庫の記録を、自分の保管庫のものとして指す)
    await refused(() => guest.own.move(ours, guest.own.newMove(guest.shared)), 404, 'not_found');
    await refused(
      () => guest.own.move(crypto.randomUUID(), guest.own.newMove(guest.shared)),
      404,
      'not_found',
    );
    await refused(
      () => nowhere.move(mine, nowhere.newMove(guest.own, 1, { event: newEvent() })),
      404,
      'not_found',
    );
    await refused(
      () => guest.own.move('not-a-uuid', guest.own.newMove(guest.shared)),
      404,
      'not_found',
    );
  });

  it('形の合わない要求は、何も書かない', async () => {
    const { guest } = await withVaults();
    const mine = await guest.own.add();
    const good = guest.own.newMove(guest.shared);
    const bad: unknown[] = [
      {},
      { ...good, version: 0 },
      { ...good, version: 1.5 },
      { ...good, generation: 0 },
      { ...good, event: undefined },
      { ...good, to: { ...good.to, keyVersion: 0 } },
      { ...good, to: { ...good.to, productId: '../x' } },
      { ...good, to: { ...good.to, vaultId: "' OR 1=1 --" } },
      { ...good, to: { ...good.to, record: 'AAAA' } },
      { ...good, to: { ...good.to, createdBy: crypto.randomUUID() } },
      { ...good, event: { ...newEvent(), content: recordOf(5_000) } },
    ];
    for (const body of bad) {
      await refused(() => guest.own.move(mine, body as MoveProductRequest), 400, 'invalid_request');
    }
  });

  it('ほかのサイトからの要求と、ログインしていない要求は、何も書かない', async () => {
    const { server, guest } = await withVaults();
    const mine = await guest.own.add();
    const path = `${guest.own.path(mine)}/move`;
    const body = JSON.stringify(guest.own.newMove(guest.shared));
    const send = (origin: string) =>
      guest.person.browser.send(path, {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body,
      });
    const before = await dump();
    expect((await send('https://evil.example')).status).toBe(403);
    const { Browser } = await import('./support/client.ts');
    const anonymous = new Browser(server);
    const response = await anonymous.send(path, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body,
    });
    expect(response.status).toBe(401);
    expect(await dump()).toBe(before);
  });

  it('確かめ直しを待つ間、オーナーのほかは移せない。移す先が共有のときも書けない', async () => {
    const { guest, vault } = await withVaults();
    const [mine, ours] = [await guest.own.add(), await guest.shared.add()];
    await run('UPDATE households SET check_due = 1 WHERE vault_id = ?', vault);
    await refused(
      () => guest.own.move(mine, guest.own.newMove(guest.shared)),
      403,
      'destination_unavailable',
    );
    await refused(
      () => guest.shared.move(ours, guest.shared.newMove(guest.own, 1, { event: newEvent() })),
      404,
      'not_found',
    );
  });
});

describe('確かめてから書くまでの割り込み', () => {
  it.each([
    [
      '移した人が外された',
      (guest: string) =>
        run('UPDATE household_members SET ended_at = 1 WHERE account_id = ?', guest),
      404,
      'not_found',
    ],
    [
      '移した人が見るだけになった',
      (guest: string) =>
        run("UPDATE household_members SET role = 'view' WHERE account_id = ?", guest),
      403,
      'view_only',
    ],
  ])('%sら、1 行も書かない', async (_name, change, status, error) => {
    const { server, guest } = await withVaults();
    const product = await guest.shared.add({ fileIds: [await guest.files.upload()] });
    const after = beforeBatch(server, /product_moves/, () => change(guest.id));
    await expectError(
      await guest.shared.move(product, guest.shared.newMove(guest.own, 1, { event: newEvent() })),
      status,
      error,
    );
    expect(await dump()).toBe(after());
  });

  it('移す先で見るだけに下げられたら、1 行も書かない', async () => {
    const { server, guest } = await withVaults();
    const product = await guest.own.add();
    const after = beforeBatch(server, /product_moves/, () =>
      run("UPDATE household_members SET role = 'view' WHERE account_id = ?", guest.id),
    );
    await expectError(
      await guest.own.move(product, guest.own.newMove(guest.shared)),
      403,
      'destination_unavailable',
    );
    expect(await dump()).toBe(after());
  });

  it('ほかの人が書類を足したら移さず、書類は残る', async () => {
    const { server, guest, third } = await withVaults();
    const product = await guest.shared.add();
    const after = beforeBatch(server, /product_moves/, async () => {
      const file = await third.files.upload(70);
      await third.shared.write(product, 1, { fileIds: [file] });
    });
    const body = guest.shared.newMove(guest.own, 1, { event: newEvent() });
    await expectError(await guest.shared.move(product, body), 403, 'others_files');
    expect(await dump()).toBe(after());
    await expectExact();
  });

  it('batch の途中の文が失敗したら、何も書かず、送り直せば移る', async () => {
    const { server, guest, vault } = await withVaults();
    const product = await guest.shared.add({ fileIds: [await guest.files.upload()] });
    const event = newEvent();
    // 知らせの行が先にあると、使用量を書いた後の文が失敗する
    await run(
      "INSERT INTO household_events VALUES (?, ?, ?, 'joined', ?, 1, ?)",
      vault,
      server.time,
      event.id,
      guest.id,
      event.content,
    );
    const before = await dump();
    const body = guest.shared.newMove(guest.own, 1, { event });
    expect((await guest.shared.move(product, body)).status).toBeGreaterThanOrEqual(500);
    expect(await dump()).toBe(before);
    const retried = { ...body, event: newEvent() };
    expect((await guest.shared.move(product, retried)).status).toBe(204);
    await expectExact();
  });
});

describe('同時に呼ぶ', () => {
  it('同じ内容を同時に 3 回送ると、どれも成功して、記録も知らせも 1 つ', async () => {
    const { guest } = await withVaults();
    const product = await guest.shared.add({ fileIds: [await guest.files.upload()] });
    const body = guest.shared.newMove(guest.own, 1, { event: newEvent() });
    const responses = await Promise.all([1, 2, 3].map(() => guest.shared.move(product, body)));
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 200, 204]);
    expect(await count('products', 'record IS NOT NULL')).toBe(1);
    expect(await count('household_events', "kind = 'moved-out'")).toBe(1);
    await expectExact();
  });

  it.each(['直す', '消す'] as const)(
    '移すのと%sのを同時に呼んでも、片方だけになる',
    async (how) => {
      const { owner, guest } = await withVaults();
      const product = await guest.shared.add({ fileIds: [await guest.files.upload()] });
      const fileIds: string[] = [];
      const [moved, written] = await Promise.all([
        guest.shared.move(product, guest.shared.newMove(guest.own, 1, { event: newEvent() })),
        owner.shared.put(product, 1, { deleted: how === '消す', fileIds }),
      ]);
      expect([moved.status, written.status].filter((status) => status < 300)).toHaveLength(1);
      expect(await count('products', 'record IS NOT NULL')).toBe(1);
      await expectExact();
    },
  );

  it('2 つの記録を、残り 1 個の移す先へ同時に移すと、片方だけ入る', async () => {
    const { guest } = await withVaults();
    const [first, second] = [await guest.shared.add(), await guest.shared.add()];
    await run('INSERT OR REPLACE INTO product_counts VALUES (?, 1999)', guest.own.vaultId);
    const move = (id: string) =>
      guest.shared.move(id, guest.shared.newMove(guest.own, 1, { event: newEvent() }));
    const responses = await Promise.all([move(first), move(second)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([204, 409]);
    expect(await count('products', 'record IS NOT NULL')).toBe(2);
    const counted = await env.DB.prepare('SELECT products FROM product_counts WHERE vault_id = ?')
      .bind(guest.own.vaultId)
      .first('products');
    expect(counted).toBe(2000);
  });
});
