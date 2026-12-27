import { describe, expect, it } from 'vitest';
import { exchangeWrappingKeyFromAccountKey, notesKeyFromAccountKey } from './derive.ts';
import { knownPublicKeys } from './household-known-values.ts';
import {
  type HouseholdNotes,
  type NotesContext,
  openInviteSecret,
  openNotes,
  sealInviteSecret,
  sealNotes,
} from './notes.ts';
import type { AccountKey, InviteSecret } from './secrets.ts';
import { flip, sequence } from './test-support.ts';

const context: NotesContext = { vault: 'vault-1', account: 'account-1', version: 2 };
const first = { account: 'account-1', publicKey: knownPublicKeys.manager };
const second = { account: 'account-2', publicKey: knownPublicKeys.member };
const notesKey = (from = 0) => notesKeyFromAccountKey(sequence(32, from) as AccountKey);

describe('控え', () => {
  it.each<[string, HouseholdNotes]>([
    ['メンバー', { managers: [{ ...first, term: 1 }] }],
    ['オーナー', { managers: [{ ...first, term: 1 }], members: [second] }],
    [
      '名前もあるオーナー',
      {
        managers: [{ ...first, term: 1 }],
        members: [{ ...second, name: 'そら', isInvited: true }],
      },
    ],
    ['招いた人の名前もあるメンバー', { managers: [{ ...second, term: 1, name: 'あおい' }] }],
    ['1 人だけの共有の保管庫のオーナー', { managers: [{ ...first, term: 1 }], members: [] }],
    [
      '引き継いで、また前の人に引き継いだ後',
      {
        managers: [
          { ...first, term: 1, lastKeyVersion: 3 },
          { ...second, term: 2, lastKeyVersion: 3 },
          { ...first, term: 1001 },
        ],
      },
    ],
  ])('%s の控えを、置いて戻す', async (_, notes) => {
    const key = await notesKey();
    expect(await openNotes(key, context, await sealNotes(key, context, notes))).toEqual(notes);
  });

  it.each<[string, HouseholdNotes]>([
    ['オーナーがいない', { managers: [] }],
    [
      'いまのオーナーが 2 人いる',
      {
        managers: [
          { ...first, term: 1 },
          { ...second, term: 2 },
        ],
      },
    ],
    ['いまのオーナーがいない', { managers: [{ ...first, term: 1, lastKeyVersion: 1 }] }],
    [
      '代が進まない',
      {
        managers: [
          { ...first, term: 2, lastKeyVersion: 1 },
          { ...second, term: 2 },
        ],
      },
    ],
    [
      '鍵の版が戻る',
      {
        managers: [
          { ...first, term: 1, lastKeyVersion: 3 },
          { ...second, term: 2, lastKeyVersion: 2 },
          { ...first, term: 3 },
        ],
      },
    ],
    ['同じ人が 2 度ある', { managers: [{ ...first, term: 1 }], members: [second, second] }],
    [
      '同じ人に違う公開鍵がある',
      {
        managers: [{ ...first, term: 1 }],
        members: [{ ...first, publicKey: second.publicKey }],
      },
    ],
    ['代が 0', { managers: [{ ...first, term: 0 }] }],
  ])('%s控えは作らない', async (_, notes) => {
    await expect(sealNotes(await notesKey(), context, notes)).rejects.toThrow('invalid-input');
  });

  it('持ち主・保管庫・版・AK のどれが違っても断る', async () => {
    const key = await notesKey();
    const sealed = await sealNotes(key, context, { managers: [{ ...first, term: 1 }] });
    for (const attempt of [
      () => openNotes(key, { ...context, account: 'account-2' }, sealed),
      () => openNotes(key, { ...context, vault: 'vault-2' }, sealed),
      () => openNotes(key, { ...context, version: 1 }, sealed),
      async () => openNotes(await notesKey(1), context, sealed),
      () => openNotes(key, context, flip(sealed, 40)),
    ]) {
      await expect(attempt()).rejects.toThrow('decryption-failed');
    }
  });

  it('同じ AK の、秘密鍵を包む鍵では開けない', async () => {
    const sealed = await sealNotes(await notesKey(), context, {
      managers: [{ ...first, term: 1 }],
    });
    const { key } = await exchangeWrappingKeyFromAccountKey(sequence(32) as AccountKey);
    await expect(openNotes({ kind: 'notes', key }, context, sealed)).rejects.toThrow(
      'decryption-failed',
    );
  });
});

describe('控えに置く招待の秘密', () => {
  const place = { vault: 'vault-1', invite: 'invite-1' };
  const secret = sequence(32, 7) as InviteSecret;

  it('本人だけが、同じ招待のものとして戻せる', async () => {
    const key = await notesKey();
    const sealed = await sealInviteSecret(key, place, secret);
    expect(await openInviteSecret(key, place, sealed)).toEqual(secret);
    for (const attempt of [
      () => openInviteSecret(key, { ...place, invite: 'invite-2' }, sealed),
      () => openInviteSecret(key, { ...place, vault: 'vault-2' }, sealed),
      async () => openInviteSecret(await notesKey(1), place, sealed),
      () => openInviteSecret(key, place, flip(sealed, 20)),
    ]) {
      await expect(attempt()).rejects.toThrow('decryption-failed');
    }
  });

  it('控えを招待の秘密として、招待の秘密を控えとして開かない', async () => {
    const key = await notesKey();
    const id = { vault: 'vault-1', account: 'invite-1', version: 1 };
    await expect(openNotes(key, id, await sealInviteSecret(key, place, secret))).rejects.toThrow(
      'decryption-failed',
    );
    await expect(
      openInviteSecret(key, place, await sealNotes(key, id, { managers: [{ ...first, term: 1 }] })),
    ).rejects.toThrow('invalid-input');
  });

  it('32 バイトでない秘密は置かない', async () => {
    await expect(
      sealInviteSecret(await notesKey(), place, sequence(16) as InviteSecret),
    ).rejects.toThrow('invalid-input');
  });
});
