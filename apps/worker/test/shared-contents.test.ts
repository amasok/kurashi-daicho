// 共有の保管庫の中身。入れた人と、すぐに完全に消せる人 (docs/stage-5.md の「権限」)
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { dump, expectError } from './support/client.ts';
import { expectCovered, Files } from './support/files.ts';
import { admit, type Person, setUp } from './support/household.ts';
import { beforeBatch } from './support/interrupt.ts';
import { expectExactUsage, Library } from './support/library.ts';
import { meteredD1 } from './support/metered.ts';

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const setRole = (person: Person, role: 'view' | 'edit') =>
  run('UPDATE household_members SET role = ? WHERE account_id = ?', role, person.id);

/** オーナーと、編集できる 2 人が入った保管庫 */
async function withEditors(overrides: Parameters<typeof setUp>[1] = {}) {
  const { server, owner, guest, others } = await setUp(3, overrides);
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

/** 足して、「消したもの」に移す。版は 2 */
async function deletedBy({ library }: Member, fileIds: string[] = []): Promise<string> {
  const id = await library.add({ fileIds });
  await library.write(id, 1, { fileIds, deleted: true });
  return id;
}

describe('入れた人', () => {
  it('共有の保管庫だけ、入れた人を返す。ほかの人が直しても変わらない', async () => {
    const { owner, guest } = await withEditors();
    const product = await guest.library.add();
    await owner.library.write(product, 1);
    expect(await owner.library.find(product)).toMatchObject({
      version: 2,
      createdBy: guest.person.id,
    });
    const personal = new Library(guest.person.browser, guest.person.account);
    const mine = await personal.add();
    expect(await personal.find(mine)).not.toHaveProperty('createdBy');
  });
});

describe('記録をすぐに完全に消す', () => {
  it('入れた本人とオーナーだけができる。ほかの編集できる人には、1 行も書かずに断る', async () => {
    const { owner, guest, third } = await withEditors();
    const [first, second] = [await deletedBy(guest), await deletedBy(guest)];
    const byOwner = await deletedBy(owner);
    const before = await dump();
    await expectError(await third.library.purge(first, 2), 403, 'not_creator');
    await expectError(await guest.library.purge(byOwner, 2), 403, 'not_creator');
    expect(await dump()).toBe(before);
    expect((await guest.library.purge(first, 2)).status).toBe(204);
    expect((await owner.library.purge(second, 2)).status).toBe(204);
    await expectExactUsage();
    // もう消えていれば、だれが送っても、消えたと返る
    expect((await third.library.purge(first, 2)).status).toBe(204);
  });

  it('ほかの人のファイルが付いていれば、入れた本人でも断る。外して 30 日以内のものも数える', async () => {
    const { owner, guest, third } = await withEditors();
    const [mine, theirs] = [await guest.files.upload(), await third.files.upload()];
    const product = await guest.library.add({ fileIds: [mine] });
    await third.library.write(product, 1, { fileIds: [mine, theirs] });
    await guest.library.write(product, 2, { fileIds: [mine, theirs], deleted: true });
    await expectError(await guest.library.purge(product, 3), 403, 'others_files');

    await guest.library.write(product, 3, { fileIds: [mine], deleted: true });
    const before = await dump();
    await expectError(await guest.library.purge(product, 4), 403, 'others_files');
    expect(await dump()).toBe(before);

    // 付けた本人が消せば、もう数えない
    expect((await third.files.remove(theirs)).status).toBe(204);
    expect((await guest.library.purge(product, 4)).status).toBe(204);
    await expectExactUsage();
    await expectCovered();

    const other = await third.files.upload();
    const next = await deletedBy(guest);
    await third.library.write(next, 2, { fileIds: [other], deleted: true });
    expect((await owner.library.purge(next, 3)).status).toBe(204);
  });

  it('自分だけの保管庫は、今までどおり消せる', async () => {
    const { guest } = await withEditors();
    const library = new Library(guest.person.browser, guest.person.account);
    const files = new Files(library);
    const product = await library.add({ fileIds: [await files.upload()] });
    await library.write(product, 1, { deleted: true });
    expect((await library.purge(product, 2)).status).toBe(204);
  });

  it('確かめてから書くまでに、ほかの人のファイルが付いたら消さない', async () => {
    const { server, guest, third } = await withEditors();
    const theirs = await third.files.upload();
    const product = await deletedBy(guest);
    const interrupted = beforeBatch(server, /update "storage_usage"/i, () =>
      run("UPDATE files SET product_id = ?, state = 'attached' WHERE id = ?", product, theirs),
    );
    const response = await guest.library.purge(product, 2);
    const after = interrupted();
    await expectError(response, 403, 'others_files');
    expect(await dump()).toBe(after);
  });

  it('オーナーがいなくなった保管庫では、入れた本人だけが消せる', async () => {
    const { owner, guest } = await withEditors();
    const [byOwner, byGuest] = [await deletedBy(owner), await deletedBy(guest)];
    await run('UPDATE households SET manager_id = NULL');
    await expectError(await guest.library.purge(byOwner, 2), 403, 'not_creator');
    expect((await guest.library.purge(byGuest, 2)).status).toBe(204);
  });

  it('オーナーは、行の権限によらず消せる。確かめ直しの間は、ほかの人は消せない', async () => {
    const { owner, guest } = await withEditors();
    const [first, second] = [await deletedBy(guest), await deletedBy(guest)];
    await setRole(owner.person, 'view');
    await run('UPDATE households SET check_due = 1');
    await expectError(await guest.library.purge(first, 2), 404, 'not_found');
    expect((await owner.library.purge(second, 2)).status).toBe(204);
  });

  it('入れた人が抜けた後は、数え直した先の人のものになる', async () => {
    const { owner, guest, third } = await withEditors();
    const product = await deletedBy(guest);
    expect((await guest.person.leave(await guest.person.newLeave())).status).toBe(204);
    expect(await third.library.find(product)).toMatchObject({ createdBy: owner.person.id });
    await expectError(await guest.library.purge(product, 2), 404, 'not_found');
    await expectError(await third.library.purge(product, 2), 403, 'not_creator');
    expect((await owner.library.purge(product, 2)).status).toBe(204);
  });
});

describe('外した書類をすぐに完全に消す', () => {
  it('ファイルを入れた人とオーナーだけができる。記録を入れた人でも、ほかの人のものは消せない', async () => {
    const { owner, guest, third } = await withEditors();
    const [first, second] = [await third.files.upload(), await third.files.upload()];
    const product = await guest.library.add();
    await third.library.write(product, 1, { fileIds: [first, second] });
    await expectError(await guest.files.remove(first), 409, 'file_in_use');
    await guest.library.write(product, 2);
    const before = await dump();
    await expectError(await guest.files.remove(first), 403, 'not_creator');
    expect(await dump()).toBe(before);
    expect((await third.files.remove(first)).status).toBe(204);
    expect((await owner.files.remove(second)).status).toBe(204);
    // もう消していれば、消したと返る
    expect((await guest.files.remove(first)).status).toBe(204);
    await expectCovered();
  });
});

it('完全に消す・書類を消す・一覧の行は、自分だけの保管庫と同じ数だけ書く', async () => {
  const { DB, written, read, mostValues } = meteredD1(env.DB);
  const { owner, guest } = await withEditors({ DB });
  const personal = (({ browser, account }) => {
    const library = new Library(browser, account);
    return { person: guest.person, library, files: new Files(library) };
  })(guest.person);
  const rowsOf = async (member: Member) => {
    const [kept, removed] = [await member.files.upload(), await member.files.upload()];
    const product = await member.library.add({ fileIds: [kept, removed] });
    await member.library.write(product, 1, { fileIds: [kept], deleted: true });
    const start = written();
    expect((await member.files.remove(removed)).status).toBe(204);
    const middle = written();
    expect((await member.library.purge(product, 2)).status).toBe(204);
    return { file: middle - start, product: written() - middle };
  };
  const alone = await rowsOf(personal);
  expect(await rowsOf(guest)).toEqual(alone);
  expect(await rowsOf(owner)).toEqual(alone);
  // D1 が 1 つの文に渡せるのは 100 個まで
  expect(mostValues()).toBeLessThanOrEqual(100);

  const readBy = async (member: Member) => {
    const before = read();
    await member.library.page();
    return read() - before;
  };
  // 一覧の 1 回で増えるのは、保管庫とメンバーの、決まった数の行だけ
  expect((await readBy(guest)) - (await readBy(personal))).toBeLessThan(20);
});
