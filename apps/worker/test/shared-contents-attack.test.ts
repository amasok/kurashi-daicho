// 共有の保管庫の中身を壊しにいく。確かめてから書くまでの間に、役割やオーナーが変わる (docs/stage-5.md)
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { dump, expectError } from './support/client.ts';
import { Files } from './support/files.ts';
import { admit, type Person, setUp } from './support/household.ts';
import { beforeBatch } from './support/interrupt.ts';
import { expectExactUsage, Library } from './support/library.ts';

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const lower = (person: Person) =>
  run("UPDATE household_members SET role = 'view' WHERE account_id = ?", person.id);
const end = (person: Person) =>
  run('UPDATE household_members SET ended_at = 1 WHERE account_id = ?', person.id);

async function withEditors() {
  const { server, owner, guest, others } = await setUp(3);
  const [third] = others;
  if (!third) throw new Error('unexpected');
  const { id } = await owner.create();
  await admit(owner, guest);
  await admit(owner, third);
  const of = (person: Person) => {
    const library = new Library(person.browser, id);
    return { person, library, files: new Files(library) };
  };
  return { server, owner: of(owner), guest: of(guest), third: of(third) };
}

type Member = Awaited<ReturnType<typeof withEditors>>['owner'];

async function deletedBy({ library }: Member): Promise<string> {
  const id = await library.add();
  await library.write(id, 1, { deleted: true });
  return id;
}

/** 製品から外れた (30 日は残る) ファイル */
async function detachedBy({ library, files }: Member): Promise<string> {
  const file = await files.upload();
  const product = await library.add({ fileIds: [file] });
  await library.write(product, 1);
  return file;
}

describe('確かめてから消すまでに、できることが変わる', () => {
  it.each([
    ['見るだけに下げられた', lower, 403, 'view_only'],
    ['外された', end, 404, 'not_found'],
  ] as const)('記録を消す途中で%sら、1 行も書かない', async (_, change, status, code) => {
    const { server, guest } = await withEditors();
    const product = await deletedBy(guest);
    const interrupted = beforeBatch(server, /update "storage_usage"/i, () => change(guest.person));
    const response = await guest.library.purge(product, 2);
    const after = interrupted();
    await expectError(response, status, code);
    expect(await dump()).toBe(after);
  });

  it('オーナーでなくなった直後は、ほかの人の記録を消せない', async () => {
    const { server, owner, guest } = await withEditors();
    const product = await deletedBy(guest);
    const interrupted = beforeBatch(server, /update "storage_usage"/i, () =>
      run('UPDATE households SET manager_id = ?', guest.person.id),
    );
    const response = await owner.library.purge(product, 2);
    const after = interrupted();
    await expectError(response, 403, 'not_creator');
    expect(await dump()).toBe(after);
    await expectExactUsage();
  });

  it.each([
    ['見るだけに下げられた', lower, 403, 'view_only'],
    ['外された', end, 404, 'not_found'],
  ] as const)('書類を消す途中で%sら、消さない', async (_, change, status, code) => {
    const { server, guest } = await withEditors();
    const file = await detachedBy(guest);
    const interrupted = beforeBatch(server, /update "files"/i, () => change(guest.person));
    const response = await guest.files.remove(file);
    const after = interrupted();
    await expectError(response, status, code);
    expect(await dump()).toBe(after);
  });

  it('オーナーでなくなった直後は、ほかの人の書類を消せない', async () => {
    const { server, owner, guest } = await withEditors();
    const file = await detachedBy(guest);
    const interrupted = beforeBatch(server, /update "files"/i, () =>
      run('UPDATE households SET manager_id = ?', guest.person.id),
    );
    const response = await owner.files.remove(file);
    const after = interrupted();
    await expectError(response, 403, 'not_creator');
    expect(await dump()).toBe(after);
  });
});

describe('送り直しと、見るだけの人', () => {
  it('見るだけの人は、自分が入れた記録も書類も消せない', async () => {
    const { guest } = await withEditors();
    const product = await deletedBy(guest);
    const file = await detachedBy(guest);
    await lower(guest.person);
    const before = await dump();
    await expectError(await guest.library.purge(product, 2), 403, 'view_only');
    await expectError(await guest.files.remove(file), 403, 'view_only');
    expect(await dump()).toBe(before);
  });

  it('消せた後の送り直しは、下げられても消せたと返し、何も書かない。外された人には教えない', async () => {
    const { owner, guest, third } = await withEditors();
    const product = await deletedBy(guest);
    expect((await guest.library.purge(product, 2)).status).toBe(204);
    await lower(guest.person);
    await end(third.person);
    const before = await dump();
    expect((await guest.library.purge(product, 2)).status).toBe(204);
    await expectError(await third.library.purge(product, 2), 404, 'not_found');
    expect((await owner.library.purge(product, 2)).status).toBe(204);
    expect(await dump()).toBe(before);
    await expectExactUsage();
  });
});
