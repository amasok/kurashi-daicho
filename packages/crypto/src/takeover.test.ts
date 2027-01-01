// オーナーの引き継ぎ (docs/takeover.md)。名簿に書いた「あとを頼む人」と、その人が作る伝言。名前は架空のもの
import { describe, expect, it } from 'vitest';
import { type Bytes, sha256 } from './bytes.ts';
import { decodeContent, encodeContent, toContact, toList } from './content.ts';
import { exchangeWrappingKeyFromAccountKey } from './derive.ts';
import {
  createExchangeKeyPair,
  type ExchangeKeyPair,
  handoverKeyFor,
  handoverKeyFrom,
  rosterSealKeyFor,
  rosterSealKeyFrom,
} from './exchange.ts';
import {
  openHandover,
  openTakeover,
  sealHandover,
  sealTakeover,
  type TakeoverProof,
} from './handover.ts';
import type { NotedMember } from './notes.ts';
import { recordAdditionalData, recordKeyFromVaultKey } from './record.ts';
import { openRoster, type Roster, sealRoster, type Successor } from './roster.ts';
import { open, seal } from './seal.ts';
import { type AccountKey, generateVaultKey, importVaultKey } from './secrets.ts';
import { flip, sequence } from './test-support.ts';

const create = async (account: string): Promise<ExchangeKeyPair> =>
  (
    await createExchangeKeyPair(
      await exchangeWrappingKeyFromAccountKey(sequence(32) as AccountKey),
      account,
    )
  ).keyPair;
const newKey = async () => recordKeyFromVaultKey(await importVaultKey(generateVaultKey()));

const PLACE = { vault: 'vault-1', keyVersion: 5, term: 1, version: 3 };
const INVALID = 'invalid-input';
const FAILED = 'decryption-failed';

/** old がいまのオーナー、heir があとを頼む人、other はほかのメンバー */
async function family(nameOf: (account: string) => string | undefined = (it) => `${it} さん`) {
  const [old, heir, other] = await Promise.all(['old', 'heir', 'other'].map(create));
  if (!old || !heir || !other) throw new Error('鍵の組がない');
  const pairs = { old, heir, other };
  const members = Object.entries(pairs).map(([account, { publicKey }]): NotedMember => {
    const name = nameOf(account);
    return { account, publicKey, ...(name !== undefined && { name }) };
  });
  const successor: Successor = { account: 'heir', publicKey: heir.publicKey, name: 'そら' };
  const key = await newKey();
  const owner = { account: 'old', keyPair: old };
  return { pairs, members, successor, key, owner };
}
type Family = Awaited<ReturnType<typeof family>>;
type Name = keyof Family['pairs'];

const sealOf = (seals: readonly { account: string; seal: Bytes }[], account: string): Bytes => {
  const found = seals.find((one) => one.account === account);
  if (!found) throw new Error('印がない');
  return found.seal;
};

/** その人が名簿を開く */
async function read(
  { pairs, key }: Pick<Family, 'pairs' | 'key'>,
  account: Name,
  { roster, seals }: Awaited<ReturnType<typeof sealRoster>>,
): Promise<Roster> {
  return openRoster(
    key,
    await rosterSealKeyFrom(pairs.old.publicKey, pairs[account]),
    { ...PLACE, recipient: account },
    { roster, seal: sealOf(seals, account) },
  );
}

const plain = ({ key }: Family, roster: Bytes) =>
  open(
    key.key,
    recordAdditionalData({
      ...{ vault: 'vault-1', keyVersion: 5, type: 'household-roster', id: 'vault-1', version: 3 },
    }),
    roster,
  );

describe('あとを頼む人を書いた名簿', () => {
  it('オーナー自身も含めた全員が、選んだ人と、確かめたときの名前を読む', async () => {
    const all = await family();
    const sealed = await sealRoster(all.key, all.owner, PLACE, all.members, all.successor);
    expect(sealed.seals.map(({ account }) => account)).toEqual(['old', 'heir', 'other']);
    for (const account of ['old', 'heir', 'other'] as const) {
      const { members, successor } = await read(all, account, sealed);
      expect(successor).toEqual(all.successor);
      expect(members.map(({ name }) => name)).toEqual(['old さん', 'そら', 'other さん']);
    }
  });

  it('選んでいなければ、中身も印も前の版と同じ', async () => {
    const all = await family();
    const { roster, seals } = await sealRoster(all.key, all.owner, PLACE, all.members);
    expect(seals.map(({ account }) => account)).toEqual(['heir', 'other']);
    const content = decodeContent(await plain(all, roster)) as { members: object[] };
    expect(Object.keys(content)).toEqual(['format', 'members']);
    expect(content.members.map(Object.keys)).toEqual(Array(3).fill(['account', 'publicKey']));
  });

  it('1 つ前の画面の読み方は、足した項目を読み飛ばす', async () => {
    const all = await family();
    const { roster } = await sealRoster(all.key, all.owner, PLACE, all.members, all.successor);
    // 足す前の openRoster がしていた読み方
    const members = toList(decodeContent(await plain(all, roster)).members, toContact);
    expect(members).toEqual(all.members.map(({ account, publicKey }) => ({ account, publicKey })));
  });

  it('後の版の VK で包み直した名簿と、鍵の版のない名簿を断る', async () => {
    const all = await family();
    const { roster, seals } = await sealRoster(
      all.key,
      all.owner,
      PLACE,
      all.members,
      all.successor,
    );
    const content = await plain(all, roster);
    const later = { ...PLACE, keyVersion: 6 };
    const wrapped = await seal(
      all.key.key,
      recordAdditionalData({
        ...{ vault: 'vault-1', keyVersion: 6, type: 'household-roster', id: 'vault-1', version: 3 },
      }),
      content,
    );
    const sealKey = await rosterSealKeyFrom(all.pairs.old.publicKey, all.pairs.other);
    const own = { roster: wrapped, seal: sealOf(seals, 'other') };
    await expect(
      openRoster(all.key, sealKey, { ...later, recipient: 'other' }, own),
    ).rejects.toThrow(INVALID);
    // 鍵の版を書く前の名簿。正しい印が付いていても使わない
    const { keyVersion, ...old } = decodeContent(content);
    expect(keyVersion).toBe(5);
    const bytes = encodeContent(old);
    const unbound = await seal(
      all.key.key,
      recordAdditionalData({
        ...{ vault: 'vault-1', keyVersion: 5, type: 'household-roster', id: 'vault-1', version: 3 },
      }),
      bytes,
    );
    const mark = await seal(
      (await rosterSealKeyFor(all.pairs.old, all.pairs.other.publicKey)).key,
      recordAdditionalData({
        ...{ vault: 'vault-1', keyVersion: 1, type: 'household-roster-seal', id: 'other' },
        version: 3,
      }),
      await sha256(bytes),
    );
    await expect(
      openRoster(
        all.key,
        sealKey,
        { ...PLACE, recipient: 'other' },
        { roster: unbound, seal: mark },
      ),
    ).rejects.toThrow(INVALID);
  });

  it('開いた名簿の人を、次の名簿に書き写せる', async () => {
    const all = await family();
    const first = await sealRoster(all.key, all.owner, PLACE, all.members, all.successor);
    const { successor } = await read(all, 'old', first);
    // 控えから名前が落ちていても、選んだ人の名前は続く
    const nameless = all.members.map(({ account, publicKey }) => ({ account, publicKey }));
    const next = await sealRoster(all.key, all.owner, PLACE, nameless, successor);
    expect((await read(all, 'other', next)).successor).toEqual(all.successor);
  });

  it.each([
    ['長い名前', 'そ'.repeat(40), 'そ'.repeat(16)],
    ['切る所が絵文字の途中', `${'そ'.repeat(15)}🍵${'そ'.repeat(20)}`, 'そ'.repeat(15)],
  ])('8 人で大きさを超えるときは、名前を 16 文字に切る: %s', async (_, name, short) => {
    const { owner, key, pairs, members, successor } = await family();
    const ids = Array.from({ length: 8 }, () => crypto.randomUUID());
    const eight = ids.map((account, index) => ({
      ...{ account, name },
      publicKey: (members[index % 3] as NotedMember).publicKey,
    }));
    const [first, second] = ids as [string, string];
    const sealed = await sealRoster(key, { ...owner, account: first }, PLACE, eight, {
      ...successor,
      account: second,
      name,
    });
    expect(sealed.roster.length).toBeLessThanOrEqual(2048 + 29);
    const opened = await openRoster(
      key,
      await rosterSealKeyFrom(pairs.old.publicKey, pairs.heir),
      { ...PLACE, recipient: second },
      { roster: sealed.roster, seal: sealOf(sealed.seals, second) },
    );
    expect(opened.members.map((member) => member.name)).toEqual(Array(8).fill(short));
    expect(opened.successor?.name).toBe(short);
  });

  it('選べないのは、オーナー自身・名簿にいない人・公開鍵の違う人・招待中の人・名前のない人', async () => {
    const all = await family();
    const { owner, key, members, successor, pairs } = all;
    const invited = members.map((member) => ({ ...member, isInvited: true as const }));
    for (const [list, chosen] of [
      [members, { account: 'old', publicKey: pairs.old.publicKey, name: 'x' }],
      [members, { ...successor, account: 'stranger' }],
      [members, { ...successor, publicKey: pairs.other.publicKey }],
      [invited, successor],
      [members, { ...successor, name: '' }],
    ] as const) {
      await expect(sealRoster(key, owner, PLACE, list, chosen)).rejects.toThrow(INVALID);
    }
  });
});

const roster = { term: PLACE.term, version: PLACE.version };
const contextFor = (recipient: string) => ({
  ...{ vault: 'vault-1', recipient, term: 2, keyVersion: 5, roster },
});

/** heir が、その人に作る伝言と、サーバーが写した名簿 */
async function proofFor(
  all: Family,
  recipient: Name,
  { from = 'heir', manager = all.successor }: { from?: Name; manager?: Successor } = {},
): Promise<TakeoverProof> {
  const { pairs, key, owner, members, successor } = all;
  const sealed = await sealRoster(key, owner, PLACE, members, successor);
  return {
    message: await sealTakeover(
      await handoverKeyFor(pairs[from], pairs[recipient].publicKey),
      contextFor(recipient),
      manager,
      members,
    ),
    roster: sealed.roster,
    seal: sealOf(sealed.seals, recipient),
  };
}
const formerOf = ({ pairs }: Family) => ({ publicKey: pairs.old.publicKey, term: 1 });

describe('引き継ぎの伝言', () => {
  it('全員が、前のオーナーの選んだ人を新しいオーナーとして受け取る', async () => {
    const all = await family();
    for (const account of ['old', 'heir', 'other'] as const) {
      const opened = await openTakeover(
        all.key,
        formerOf(all),
        all.pairs[account],
        contextFor(account),
        await proofFor(all, account),
      );
      expect(opened).toEqual({
        manager: all.successor,
        ...(account === 'heir' && { members: all.members }),
      });
    }
  });

  it('伝言から落ちた名前は、名簿から補う', async () => {
    const all = await family();
    const nameless = all.members.map(({ account, publicKey }) => ({ account, publicKey }));
    const message = await sealTakeover(
      await handoverKeyFor(all.pairs.heir, all.pairs.heir.publicKey),
      contextFor('heir'),
      all.successor,
      nameless,
    );
    const { members } = await openTakeover(
      all.key,
      formerOf(all),
      all.pairs.heir,
      contextFor('heir'),
      { ...(await proofFor(all, 'heir')), message },
    );
    expect(members?.map(({ name }) => name)).toEqual(['old さん', 'そら', 'other さん']);
  });

  it.each<[string, object]>([
    ['保管庫', { vault: 'vault-2' }],
    ['受け取る人', { recipient: 'old' }],
    ['代', { term: 3 }],
    ['鍵の版', { keyVersion: 6 }],
    ['名簿の版', { roster: { ...roster, version: 4 } }],
  ])('%s を替えると断る', async (_, change) => {
    const all = await family();
    const proof = await proofFor(all, 'other');
    await expect(
      openTakeover(
        ...([all.key, formerOf(all), all.pairs.other] as const),
        { ...contextFor('other'), ...change },
        proof,
      ),
    ).rejects.toThrow(FAILED);
  });

  it('名簿・印・伝言・VK・前のオーナーの公開鍵を 1 つずつ替えると断る', async () => {
    const all = await family();
    const proof = await proofFor(all, 'other');
    const context = contextFor('other');
    const attempt = (
      changed: Partial<TakeoverProof>,
      key = all.key,
      former = formerOf(all),
    ): Promise<unknown> =>
      openTakeover(key, former, all.pairs.other, context, { ...proof, ...changed });
    await expect(attempt({})).resolves.toBeDefined();
    await expect(attempt({ roster: flip(proof.roster, 60) })).rejects.toThrow(FAILED);
    await expect(attempt({ seal: flip(proof.seal, 20) })).rejects.toThrow(FAILED);
    await expect(attempt({ message: flip(proof.message, 60) })).rejects.toThrow(FAILED);
    await expect(attempt({}, await newKey())).rejects.toThrow(FAILED);
    const heir = { ...formerOf(all), publicKey: all.pairs.heir.publicKey };
    await expect(attempt({}, all.key, heir)).rejects.toThrow(FAILED);
  });

  it('いまのオーナーの代の名簿でなければ断る。代が進んでいない伝言も断る', async () => {
    const all = await family();
    const proof = await proofFor(all, 'other');
    const [own, former] = [all.pairs.other, formerOf(all)];
    for (const [term, next] of [
      [2, 3],
      [2, 2],
      [1, 1],
    ] as const) {
      await expect(
        openTakeover(
          ...([all.key, { ...former, term }, own] as const),
          { ...contextFor('other'), term: next },
          proof,
        ),
      ).rejects.toThrow(INVALID);
    }
  });

  it('選ばれていないメンバーが作った伝言を断る。自分で印を付けた名簿を添えても同じ', async () => {
    const all = await family();
    const { pairs, key, members } = all;
    const other = { account: 'other', publicKey: pairs.other.publicKey, name: 'other さん' };
    const open = (proof: TakeoverProof) =>
      openTakeover(key, formerOf(all), pairs.old, contextFor('old'), proof);
    // 伝言を作ったのも、新しいオーナーも、選ばれていない人
    const proof = await proofFor(all, 'old', { from: 'other', manager: other });
    await expect(open(proof)).rejects.toThrow(FAILED);
    // 選ばれた人が、別の人をオーナーにする
    const passed = await proofFor(all, 'old', { manager: other });
    await expect(open(passed)).rejects.toThrow(INVALID);
    const forged = await sealRoster(
      key,
      { account: 'heir', keyPair: pairs.heir },
      PLACE,
      members,
      other,
    );
    await expect(
      open({ ...proof, roster: forged.roster, seal: sealOf(forged.seals, 'old') }),
    ).rejects.toThrow(FAILED);
  });

  it('だれも選んでいない名簿では替われない', async () => {
    const all = await family();
    const { roster: unchosen, seals } = await sealRoster(all.key, all.owner, PLACE, all.members);
    const proof = { ...(await proofFor(all, 'other')), roster: unchosen };
    await expect(
      openTakeover(all.key, formerOf(all), all.pairs.other, contextFor('other'), {
        ...proof,
        seal: sealOf(seals, 'other'),
      }),
    ).rejects.toThrow(INVALID);
  });

  it('譲る伝言と取り違えて開けない', async () => {
    const all = await family();
    const { pairs, successor, members, key } = all;
    const context = { vault: 'vault-1', recipient: 'other', term: 2, keyVersion: 5 };
    const sender = await handoverKeyFor(pairs.heir, pairs.other.publicKey);
    const receiver = await handoverKeyFrom(pairs.heir.publicKey, pairs.other);
    const proof = await proofFor(all, 'other');
    await expect(openHandover(receiver, context, proof.message)).rejects.toThrow(FAILED);
    const message = await sealHandover(sender, context, successor, members);
    await expect(
      openTakeover(key, formerOf(all), pairs.other, contextFor('other'), { ...proof, message }),
    ).rejects.toThrow(FAILED);
  });
});
