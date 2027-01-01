// 共有の保管庫の中身: 見るだけの守り、入れた人、名前と人の控え (docs/stage-5.md)。製品も人も架空のもの
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { usageOf } from '../src/contexts/library/application/lists.ts';
import type { ProductState } from '../src/contexts/library/application/ports.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import type { VaultPerson } from '../src/contexts/library/application/profile.ts';
import {
  canErase,
  creatorOf,
  type VaultChoice,
  writableVaults,
} from '../src/contexts/library/application/state.ts';
import {
  isNameShared,
  personText as knownText,
  vaultTitle as householdTitle,
} from '../src/contexts/household/ui/messages.ts';
import type { Library, LibraryAccount, VaultAccess } from '../src/contexts/library/index.ts';
import {
  creatorText,
  vaultChoiceText,
  vaultName,
  vaultTitle,
  viewersText,
  viewOnlyText,
} from '../src/contexts/library/ui/messages.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, input, sealJson } from './support/library.ts';

const newKey = () => importVaultKey(generateVaultKey());
const person = (accountId: string, name: string | null, part: Partial<VaultPerson> = {}) => ({
  ...{ accountId, name, isOwner: false, canChange: true, isSelf: false, joinedAt: 1 },
  ...part,
});
const AOI = person('aoi', 'あおい', { isOwner: true });
const SORA = person('sora', 'そら', { isSelf: true, joinedAt: 2 });
const UMI = person('umi', 'うみ', { joinedAt: 3 });
const ACCESS: VaultAccess = {
  ...{ paused: false, canChange: true, isOwned: false, name: 'みどり家' },
  people: [AOI, SORA, UMI],
};

let mine: FakeLibraryServer;
let shared: FakeLibraryServer;
let device: FakeDevice;
let personal: OpenedVault;
let household: OpenedVault;
let account: LibraryAccount;
let library: Library;

const tab = () => {
  const serverOf = (vaultId: string) => (vaultId === household.id ? shared : mine);
  return device.tab({
    api: {
      ...mine.api,
      list: (vaultId, ...rest) => serverOf(vaultId).api.list(vaultId, ...rest),
      put: (vaultId, ...rest) => serverOf(vaultId).api.put(vaultId, ...rest),
      purge: (vaultId, ...rest) => serverOf(vaultId).api.purge(vaultId, ...rest),
    },
  });
};

beforeEach(async () => {
  [mine, shared] = [new FakeLibraryServer(), new FakeLibraryServer()];
  personal = { id: crypto.randomUUID(), keyVersion: 1, key: await newKey() };
  household = { id: crypto.randomUUID(), keyVersion: 1, key: await newKey() };
  account = { accountId: 'sora', remembered: true, vaults: [personal, household] };
  device = new FakeDevice(mine, ['sora']);
  library = tab();
});

/** 共有の保管庫に、だれかが入れた */
async function place(createdBy: string, part: object = {}, state: Partial<ProductState> = {}) {
  const id = crypto.randomUUID();
  const json = JSON.stringify({
    ...{ format: 1, name: '架空の炊飯器', warranties: [], documents: [], editedAt: 1 },
    ...part,
  });
  const record = await sealJson({ ...account, vaults: [household] }, id, 1, json);
  shared.place({
    ...{ id, version: 1, changedAt: shared.time, keyVersion: 1, record, deletedAt: null },
    createdBy,
    ...state,
  } as ProductState);
  return id;
}
const follow = (part: Partial<VaultAccess> = {}) => {
  library.follow(new Map([[household.id, { ...ACCESS, ...part }]]));
};
async function open(next = account) {
  library.open(next);
  await library.sync();
  await device.idle();
}
const entryOf = (id: string) =>
  library.state().entries.find((entry) => entry.id === id) ?? expect.fail('製品がない');
const holder = () =>
  library.state().vaults.find(({ id }) => id === household.id) ?? expect.fail('保管庫がない');

describe('見るだけの保管庫', () => {
  it('足す・直す・消す・戻すを、サーバーに送る前に断る。ほかの保管庫には書ける', async () => {
    const [id, gone] = [await place('aoi'), await place('aoi', { deletedAt: 1 }, { deletedAt: 1 })];
    follow({ canChange: false });
    await open();
    const entry = entryOf(id);
    const editor = library.edit(id);
    expect(await editor.save({ ...toInput(editor.start), model: 'X' })).toMatchObject({
      status: 'failed',
      problem: 'view-only',
    });
    expect(await library.edit().save(input(), undefined, household.id)).toMatchObject({
      problem: 'view-only',
    });
    expect(await library.remove(entry)).toBe('view-only');
    expect(await library.dispose(entry, null)).toBe('view-only');
    expect(await library.restore(entryOf(gone))).toBe('view-only');
    expect(await library.purge(entryOf(gone))).toBe('view-only');
    await device.idle();
    expect([shared.sent.length, library.state().unsent]).toEqual([0, 0]);
    expect(await library.edit().save(input(), undefined, personal.id)).toMatchObject({
      status: 'saved',
    });
  });

  it('登録先には出さず、絞り込みには残す', async () => {
    follow({ canChange: false });
    await open();
    expect(library.state().vaults.map(({ id }) => id)).toEqual([personal.id, household.id]);
    expect(writableVaults(library.state().vaults).map(({ id }) => id)).toEqual([personal.id]);
  });

  it('重なった変更は、残すほうを選ばせず、自分だけの保管庫へ入れるか捨てるかにする', async () => {
    const id = await place('aoi', { model: 'A' });
    follow();
    await open();
    shared.offline = true;
    const editor = library.edit(id);
    await editor.save({ ...toInput(editor.start), model: 'B' });
    await device.idle();
    shared.offline = false;
    const json = { format: 1, name: '架空の炊飯器', warranties: [], documents: [], editedAt: 2 };
    await shared.write(
      { ...account, vaults: [household] },
      id,
      2,
      JSON.stringify({ ...json, model: 'C' }),
    );
    await library.sync();
    await device.idle();
    expect(entryOf(id).waiting?.step).toBe('choose');
    follow({ canChange: false });
    const { waiting } = entryOf(id);
    expect(waiting).toMatchObject({ step: 'refused', reason: 'view-only' });
    expect(await library.takeOut(id, waiting?.seen ?? '')).toBeNull();
    await device.idle();
    expect(entryOf(id)).toMatchObject({ waiting: null, product: { model: 'C' } });
    expect(mine.products.size).toBe(1);
  });
});

describe('「見るだけ」に下げられる前からの変更', () => {
  it('別の理由で断られていても、自分だけの保管庫に入れられる。戻れば、元の理由に戻る', async () => {
    const id = await place('aoi');
    follow();
    await open();
    shared.fail('put', 'storage-full');
    const editor = library.edit(id);
    await editor.save({ ...toInput(editor.start), model: 'B' });
    await device.idle();
    expect(entryOf(id).waiting).toMatchObject({ step: 'refused', reason: 'storage-full' });
    follow({ canChange: false });
    const { waiting } = entryOf(id);
    expect(waiting).toMatchObject({ step: 'refused', reason: 'view-only' });
    follow();
    expect(entryOf(id).waiting).toMatchObject({ step: 'refused', reason: 'storage-full' });
    follow({ canChange: false });
    expect(await library.takeOut(id, waiting?.seen ?? '')).toBeNull();
    await device.idle();
    expect([shared.products.size, mine.products.size]).toEqual([1, 1]);
  });

  it('なくなった記録を、見るだけの保管庫に登録し直さない', async () => {
    const id = await place('aoi');
    follow();
    await open();
    shared.offline = true;
    const editor = library.edit(id);
    await editor.save({ ...toInput(editor.start), model: 'B' });
    await device.idle();
    shared.offline = false;
    shared.place({ id, version: 3, changedAt: shared.time, record: null });
    await library.sync();
    await device.idle();
    const { waiting } = entryOf(id);
    expect(waiting?.step).toBe('gone');
    follow({ canChange: false });
    const before = device.store.pending().map(({ revision }) => revision);
    expect(await library.registerAgain(id, waiting?.seen ?? '')).toBe('view-only');
    expect(await library.choose(id, waiting?.seen ?? '', {})).toBe('view-only');
    expect(device.store.pending().map(({ revision }) => revision)).toEqual(before);
  });
});

describe('名前と人の控え', () => {
  it('つながらずに開き直しても、名前と見るだけが分かり、端末には読める形で置かない', async () => {
    await place('aoi');
    await open();
    follow({ canChange: false });
    await device.idle();
    await expect.poll(() => profiles().length).toBe(1);
    const held = new TextDecoder().decode(profiles()[0]?.content);
    expect(held).not.toContain('みどり家');
    library.close();
    library = tab();
    shared.offline = mine.offline = true;
    library.open(account);
    await expect.poll(() => library.state().status).toBe('open');
    expect(holder()).toMatchObject({ canChange: false, name: 'みどり家', people: ACCESS.people });
  });

  it('聞いた様子が控えと違えば、聞いたほうを使う', async () => {
    await open();
    follow({ name: '前の名前' });
    await expect.poll(() => profiles().length).toBe(1);
    library.close();
    library = tab();
    follow({ name: '新しい名前' });
    await open();
    expect(holder().name).toBe('新しい名前');
  });

  it('別の人が開いたら、前の人に見えた名前とできることを使わない', async () => {
    follow({ canChange: false });
    await open();
    expect(holder().name).toBe('みどり家');
    await open({ ...account, accountId: 'umi', remembered: false });
    expect(holder()).toMatchObject({ name: null, people: [], canChange: true });
  });

  it('読めない控えは、ないものとして扱う', async () => {
    await open();
    follow();
    await expect.poll(() => profiles().length).toBe(1);
    const [found] = profiles();
    if (found?.content[20] === undefined) return expect.fail('控えがない');
    found.content[20] ^= 1;
    library.close();
    library = tab();
    shared.offline = mine.offline = true;
    library.open(account);
    await expect.poll(() => library.state().status).toBe('open');
    expect(holder()).toMatchObject({ name: null, canChange: true });
  });

  const profiles = () =>
    [...device.store.vaults.values()].flatMap(({ profile }) => (profile ? [profile] : []));
});

describe('入れた人', () => {
  it('直して受け取る前も、入れた人が変わらない', async () => {
    const id = await place('aoi');
    follow();
    await open();
    expect(entryOf(id).createdBy).toBe('aoi');
    const editor = library.edit(id);
    await editor.save({ ...toInput(editor.start), model: 'B' });
    await device.idle();
    expect(entryOf(id)).toMatchObject({ waiting: null, createdBy: 'aoi' });
  });

  it('入れた人が届いていない控えを、自分のものとみなさない', async () => {
    const id = await place('aoi', {}, { createdBy: undefined });
    follow();
    await open();
    expect(entryOf(id).createdBy).toBeUndefined();
    expect(creatorOf(entryOf(id), holder())).toBeNull();
  });

  const vault: VaultChoice = { id: 'v', isPersonal: false, ...ACCESS };
  it('もういなければオーナー、いなければ先に参加した編集できる人とみなす', () => {
    expect(creatorOf({ createdBy: 'umi' }, vault)).toBe(UMI);
    expect(creatorOf({ createdBy: null }, vault)).toBe(SORA);
    expect(creatorOf({ createdBy: 'left' }, vault)).toBe(AOI);
    const viewer = person('riku', 'りく', { canChange: false });
    expect(creatorOf({ createdBy: 'left' }, { people: [viewer, SORA, UMI] })).toBe(SORA);
    expect(creatorOf({ createdBy: 'left' }, { people: [viewer] })).toBe(viewer);
    expect(creatorOf({ createdBy: 'left' }, { people: [] })).toBeNull();
  });

  it('すぐに完全に消せるのは、オーナーと入れた本人だけ', () => {
    expect(canErase({ createdBy: 'sora' }, vault)).toBe(true);
    expect(canErase({ createdBy: 'aoi' }, vault)).toBe(false);
    expect(canErase({ createdBy: 'aoi' }, { ...vault, isOwned: true })).toBe(true);
    expect(canErase({ createdBy: 'sora' }, { ...vault, canChange: false })).toBe(false);
    expect(canErase({ createdBy: null }, { ...vault, isPersonal: true, people: [] })).toBe(true);
  });
});

describe('文', () => {
  const vault: VaultChoice = { id: 'v', isPersonal: false, ...ACCESS };
  const own: VaultChoice = { ...vault, isPersonal: true, name: null, people: [] };

  it('保管庫の名前に、だれかに見えるかを添える。「自分」と名付けた共有の保管庫も見分ける', () => {
    expect([own, vault].map(vaultName)).toEqual(['自分', 'みどり家']);
    expect([own, vault].map(vaultChoiceText)).toEqual(['自分（あなただけ）', 'みどり家（共有）']);
    expect(vaultName({ ...vault, name: '自分' })).toBe('自分（共有）');
    expect(vaultChoiceText({ ...vault, name: '自分' })).toBe('自分（共有）');
    expect(vaultName({ ...vault, name: '自分\u200b' })).toMatch(/（共有）$/);
    expect(['自分', '自分\u3164', 'みどり家'].map((name) => householdTitle({ name }))).toEqual([
      '自分（共有）の保管庫',
      '自分（共有）の保管庫',
      'みどり家の保管庫',
    ]);
    expect([own, vault].map(vaultTitle)).toEqual(['自分の保管庫', 'みどり家の保管庫']);
    expect(vaultTitle({ ...vault, name: null })).toBe('共有の保管庫');
  });

  it('見られる人を、自分、オーナー、ほかの人の順に出す', () => {
    expect(viewersText(own)).toBe('見られる人：あなただけ');
    expect(viewersText(vault)).toBe('見られる人：あなた、あおい、うみ');
    expect(viewersText({ ...vault, people: [] })).toBe('見られる人は、つながると出ます');
    const same = [AOI, SORA, { ...UMI, name: 'あおい', joinedAt: Date.UTC(2026, 0, 2, 3) }];
    expect(viewersText({ ...vault, people: same })).toContain('あおい（2026年1月2日に参加）');
  });

  it.each(['\u200B', '\u2060', '\u3164'])(
    '見えない文字 (%j) を足した同じ名前にも、日付を添える。名前そのものは変えない',
    (unseen) => {
      const at = Date.UTC(2026, 0, 2, 3);
      const fake = `あおい${unseen}`;
      const people = [AOI, SORA, { ...UMI, name: fake, joinedAt: at }];
      expect(viewersText({ ...vault, people })).toContain(`${fake}（2026年1月2日に参加）`);
      expect(viewersText({ ...vault, people })).toMatch(/、あおい（.*に参加）、/);

      const known = (accountId: string, name: string) => ({ accountId, name, confirmedAt: at });
      const both = [known('aoi', 'あおい'), known('umi', fake)];
      for (const one of both) expect(knownText(one, both)).toMatch(/に確かめました）$/);

      const member = (accountId: string, name: string, confirmedName: string | null) =>
        ({ accountId, name, confirmedName }) as Parameters<typeof isNameShared>[1][number];
      const shared = (...members: ReturnType<typeof member>[]) =>
        members.map((one) => isNameShared(one, members));
      expect(shared(member('aoi', 'あおい', null), member('umi', fake, null))).toEqual([
        true,
        true,
      ]);
      expect(shared(member('aoi', 'そら', 'あおい'), member('umi', 'うみ', fake))).toEqual([
        true,
        true,
      ]);
      expect(shared(member('aoi', 'あおい', null), member('umi', 'うみ', null))).toEqual([
        false,
        false,
      ]);
    },
  );

  it('「あなた」と名乗る人を、自分と見分けられる', () => {
    const people = [AOI, SORA, { ...UMI, name: 'あなた', joinedAt: Date.UTC(2026, 0, 2, 3) }];
    expect(creatorText({ createdBy: 'umi' }, { ...vault, people })).toBe(
      'あなた（2026年1月2日に参加）',
    );
  });

  it('入れた人と、頼む相手を出す', () => {
    expect(creatorText({ createdBy: 'aoi' }, vault)).toBe('あおい');
    expect(creatorText({ createdBy: null }, vault)).toBe('あなた');
    expect(viewOnlyText(vault)).toBe(
      'この保管庫は「見るだけ」です。直したいときは、オーナーのあおいさんに頼んでください。',
    );
    expect(viewOnlyText({ people: [SORA] })).toBe('この保管庫は「見るだけ」です。');
  });
});

it('使っている量に、消したものと書類の大きさを入れる', async () => {
  const file = {
    ...{ id: crypto.randomUUID(), key: 'A'.repeat(43), type: 'jpeg' },
    ...{ size: 1500, pages: 1 },
  };
  const document = { id: crypto.randomUUID(), type: 'other', name: '紙', files: [file] };
  await place('aoi', { documents: [document] });
  await place('aoi', { deletedAt: 1 }, { deletedAt: 1 });
  await open();
  const { entries } = library.state();
  expect(usageOf(entries)).toEqual({ products: 2, files: 1, bytes: 1500 });
});
