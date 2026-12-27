import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  directInviteKeyFor,
  importVaultKey,
  inviteKeyFromSecret,
  notesKeyFromAccountKey,
  recordKeyFromVaultKey,
  sealContacts,
  sealDirectInvite,
  sealInvite,
  sealNotes,
  sealRoster,
  sharedWrappingKeyFromAccountKey,
  wrapSecret,
} from './index.ts';
import {
  KNOWN_HEX,
  knownAccountKey,
  knownInviteSecret,
  knownKeyPairs,
  knownPublicKeys,
  knownVaultKey,
} from './household-known-values.ts';
import { openSharedKnownValues, SHARED_EXPECTED, SHARED_KNOWN_HEX } from './shared-known-values.ts';
import { toHex } from './test-support.ts';

const manager = { account: 'account-manager', publicKey: knownPublicKeys.manager };
const member = { account: 'account-member', publicKey: knownPublicKeys.member };
const inviteContext = { vault: 'vault-1', keyVersion: 3, invite: 'invite-1' };

afterEach(() => vi.restoreAllMocks());

/** IV を既知の値と同じにする。鍵を作る前に呼ばない */
function fixIv() {
  vi.spyOn(crypto, 'getRandomValues').mockImplementation((array) => {
    (array as Uint8Array).fill(0xa5);
    return array;
  });
}

describe('既知の値', () => {
  it('別の実装で作ったものをすべて開ける', async () => {
    expect(await openSharedKnownValues()).toEqual(SHARED_EXPECTED);
  });

  it('作るものも、1 バイトも変わらない', async () => {
    const pairs = await knownKeyPairs();
    const notesKey = await notesKeyFromAccountKey(knownAccountKey());
    const directInviteKey = await directInviteKeyFor(pairs.manager, member.publicKey);
    const recordKey = await recordKeyFromVaultKey(await importVaultKey(knownVaultKey()));
    fixIv();
    const { roster, seals } = await sealRoster(
      recordKey,
      { account: 'account-manager', keyPair: pairs.manager },
      { vault: 'vault-1', keyVersion: 3, term: 2, version: 4 },
      [manager, member],
    );
    expect(seals.map(({ account }) => account)).toEqual(['account-member']);
    const sealed = {
      shared: await wrapSecret(
        await sharedWrappingKeyFromAccountKey(knownAccountKey()),
        { account: 'account-member', target: 'vault-1', version: 3 },
        knownVaultKey(),
      ),
      inviteWithRole: await sealInvite(
        await inviteKeyFromSecret(knownInviteSecret()),
        inviteContext,
        { household: 'みどり荘', manager: { ...manager, name: 'あおい', term: 1 }, role: 'view' },
      ),
      notesWithInvited: await sealNotes(
        notesKey,
        { vault: 'vault-1', account: 'account-manager', version: 2 },
        { managers: [{ ...manager, term: 1 }], members: [{ ...member, isInvited: true }] },
      ),
      contacts: await sealContacts(
        notesKey,
        { vault: 'vault-own', account: 'account-manager', version: 2 },
        [{ ...member, name: 'そら', confirmedAt: 1_800_000_000_000 }],
      ),
      directInvite: await sealDirectInvite(
        directInviteKey,
        { ...inviteContext, manager: 'account-manager', recipient: 'account-member' },
        {
          household: 'みどり荘',
          manager: { name: 'あおい', term: 1 },
          role: 'edit',
          expiresAt: 1_800_000_000_000,
        },
      ),
      roster,
      rosterSeal: seals[0]?.seal ?? new Uint8Array(),
    };
    expect(
      Object.fromEntries(Object.entries(sealed).map(([name, bytes]) => [name, toHex(bytes)])),
    ).toEqual(SHARED_KNOWN_HEX);
  });

  it('権限と「招待中」がなければ、前の招待と控えの形のまま', async () => {
    const notesKey = await notesKeyFromAccountKey(knownAccountKey());
    const inviteKey = await inviteKeyFromSecret(knownInviteSecret());
    fixIv();
    const invite = await sealInvite(inviteKey, inviteContext, {
      household: 'みどり家',
      manager: { ...manager, name: 'あおい', term: 1 },
    });
    expect(toHex(invite)).toBe(KNOWN_HEX.invite);
    const notes = await sealNotes(
      notesKey,
      { vault: 'vault-1', account: 'account-manager', version: 2 },
      { managers: [{ ...manager, term: 1 }], members: [member] },
    );
    expect(toHex(notes)).toBe(KNOWN_HEX.managerNotes);
  });
});
