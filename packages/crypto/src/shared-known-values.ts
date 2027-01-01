// 段 5-5 で足した形の、既知の値。別の実装 (Node.js の OpenSSL) で作った。IV は a5 を 12 個。
// 変わったら、いまある共有の保管庫の鍵が使えなくなる。前からある形は household-known-values.ts で固定する

import {
  directInviteKeyFrom,
  importVaultKey,
  inviteKeyFromSecret,
  notesKeyFromAccountKey,
  openContacts,
  openDirectInvite,
  openInvite,
  openNotes,
  openRoster,
  recordKeyFromVaultKey,
  rosterSealKeyFrom,
  sharedWrappingKeyFromAccountKey,
  unwrapSecret,
} from './index.ts';
import {
  KNOWN_HEX,
  knownAccountKey,
  knownInviteSecret,
  knownKeyPairs,
  knownPublicKeys,
  knownVaultKey,
  withHexKeys,
} from './household-known-values.ts';
import { hex, toHex } from './test-support.ts';

const VAULT = 'vault-1';
const EXPIRES_AT = 1_800_000_000_000;

export const SHARED_KNOWN_HEX = {
  shared:
    '01a5a5a5a5a5a5a5a5a5a5a5a537ef2eaa8b38afe13758c54d7b60dab01bb61afbebe92950ef1b48d27d5776c65e4ac24b2670dde58439e7e8104f639c',
  inviteWithRole:
    '01a5a5a5a5a5a5a5a5a5a5a5a573943c1b0f48ef1758de876193c55c3e63db2187b68d3aac4447401f9669073181c051bf3d9f89aa179a2ccb1796666cc26c057d59c1ec7cccc046da97994388b8ea93fec79fb2c7572665170a43d9be1e512862d9cec04775b3ad3f82ab03d56b79e287f48c8ed4a37ae57b0887b090b6f3a0a5e478564ff389e1520610ab0e1e48d13c1940d6fdd5296026efa5f21851771878bf05bd86aa477879a36112206010cf9aefb7e4593164267f349742e39b519a30490338827f213904158849d95a4c92905a8e4b56dd8d27e626f49d9912a81455afed3594050a24a57e404936ae96a24e6c5d0145928491876d54e8fd7b71dcab7a1c4e5fcfd959c69f5e5073f6',
  notesWithInvited:
    '01a5a5a5a5a5a5a5a5a5a5a5a50bdd21e5b4db50e49327f67e614954c6779ab74e70e98f77c298e23aa3e7ce52886053f57b704253637592fb23f0b8245688f5e691819eaf1a6996aa1b48dbb0f3fe44d96f7d92728ba20a56953823e006dba409142ab3b2f6bf556f330916b98ca7648f29eb6aebd93e911425145e696fc6727b91caa01a493b270d2fe57bee143debb5faeccb1e6d8f2a24f88c4fc72a7138d2f2924eb33e70b75ee41fc2436a59bbc9a71bbd1e92a4b60d9a92c07ed9612b8dfd752206f5624092d047b77fdc2b51b4fe2a2123e8d8e254b18841d63a371e1e415a41ffb6a9105615488fd8d7e0d4ccdaa517659d0b1840894c7ef23dda98da9f606da97c700f0e85391662e11f3f3706873923d8992279e35aab57be70ac7fc234425f8dbdffedab12d416604d84a6b07e2d3df5996a28f3b38b9127309afe425ba3e6d9c58ac30a43b9a2efeb91914ec63507623aa1e538189031593aaef9069c',
  contacts:
    '01a5a5a5a5a5a5a5a5a5a5a5a50bdd21e5b4db50e49327f67e61475ac6629cb14870e98f77c298e23aa3e7ce52886053f57b704253637592fb23f4bb27549fa5e89fd39bb8146c9c82355480a8eb9e43a81e428b53a9fa1e6b841e0491018baa01040dbbb9fe8b36150f360a82e9ef4ac93ce157cdae17b30551103c7845c97b3fa3c8fb25603d231133f6038d5a0bccdb90e7f13359b01126cae841e135124ac4d2ba5ee0557eb912f117d50c7241693567d41dfad5e5f60b878f842df0776c88df626f49aa2e5298c216e42c836e0ff0e33a1933c514e58bacce3d179aa599703d2b0b36',
  directInvite:
    '01a5a5a5a5a5a5a5a5a5a5a5a5ea53d16d0a4911f830aefc74db903d51a211802835dd2e849863393675b4947ddb0d3b43cb52f01615e40a4c8148e3ea1faa2f95e004cf597d34ae8a7526346e95114c5816870734dcaa36c0600f6b565de3de59917cfd3d2581f2ae6266eedacb144786eb24f4b87d1620e2a41264b76a788b8c65f8bf0404f1b1c5e4fbb14ba11f6be6cd7abcf2f8a82edff6702f70219f79024382ddbf151fba6f4a84310c8535302527ca01af726b4330cd3b5a5e83407fed73a50d00149b9f84d485898973c3954cc2fd231b928719a910a632684b9f',
  roster:
    '01a5a5a5a5a5a5a5a5a5a5a5a50642b70e72cfbea0934205c966b161eebeb39c49fa5ab81e63bf184626434d7e9339525571f8f1cdbae6a07dd73fabb849093f6077da743b61eef8c27c907839325bf7a6aea6ff14cbb76402fb867bcb72604fe7137899460271c8c3a2e74f77367abe9d7b8e6adf1c12cb9ff26e099b1432fc0115530573bb70f95015548a8f27f9cd5b59fac7d94954a0d6dc2d88a00017ef7125be0ac6aedc82c1bb46ed80e4669f8b624e8499f226e0dc1bd0b7cd8494e19e509b58f9c95c5d4c0edb2bd77e46765f9145e4ce3f5feeb9c3a10778cd539d4c5718b1ccf614dc6bd9966ca473860a977031639913b2de9618c8f88adfc52917bdd19664b165e1d8c07792376e71b9522711825af16d77de774acaeb22e9eb0467b2a4b35813f583a7d355e95a15eefd2765010731959d91a90f57',
  rosterSeal:
    '01a5a5a5a5a5a5a5a5a5a5a5a595ceaea8b04490c3d92af89d79177170045ff1c9aae338cd9a8bfa7bfb08e1290b22d0661ae036d5c1a697ebc68ebb19',
} as const;

/** 既知の値をすべて開く。どの環境でも SHARED_EXPECTED と同じになる */
export async function openSharedKnownValues() {
  const { member } = await knownKeyPairs();
  const { manager } = knownPublicKeys;
  const notesKey = await notesKeyFromAccountKey(knownAccountKey());
  const vaultKey = await unwrapSecret(
    await sharedWrappingKeyFromAccountKey(knownAccountKey()),
    { account: 'account-member', target: VAULT, version: 3 },
    hex(SHARED_KNOWN_HEX.shared),
  );
  return withHexKeys({
    vaultKey,
    invite: await openInvite(
      await inviteKeyFromSecret(knownInviteSecret()),
      { vault: VAULT, keyVersion: 3, invite: 'invite-1' },
      hex(SHARED_KNOWN_HEX.inviteWithRole),
    ),
    notes: await openNotes(
      notesKey,
      { vault: VAULT, account: 'account-manager', version: 2 },
      hex(SHARED_KNOWN_HEX.notesWithInvited),
    ),
    contacts: await openContacts(
      notesKey,
      { vault: 'vault-own', account: 'account-manager', version: 2 },
      hex(SHARED_KNOWN_HEX.contacts),
    ),
    directInvite: await openDirectInvite(
      await directInviteKeyFrom(manager, member),
      {
        vault: VAULT,
        keyVersion: 3,
        invite: 'invite-1',
        manager: 'account-manager',
        recipient: 'account-member',
      },
      hex(SHARED_KNOWN_HEX.directInvite),
      EXPIRES_AT - 1,
    ),
    roster: await openRoster(
      await recordKeyFromVaultKey(await importVaultKey(vaultKey)),
      await rosterSealKeyFrom(manager, member),
      { vault: VAULT, keyVersion: 3, term: 2, version: 4, recipient: 'account-member' },
      { roster: hex(SHARED_KNOWN_HEX.roster), seal: hex(SHARED_KNOWN_HEX.rosterSeal) },
    ),
  });
}

const MANAGER = { account: 'account-manager', publicKey: KNOWN_HEX.managerPublicKey };
const MEMBER = { account: 'account-member', publicKey: KNOWN_HEX.memberPublicKey };

export const SHARED_EXPECTED = {
  vaultKey: toHex(knownVaultKey()),
  invite: {
    household: 'みどり荘',
    manager: { ...MANAGER, name: 'あおい', term: 1 },
    role: 'view',
  },
  notes: { managers: [{ ...MANAGER, term: 1 }], members: [{ ...MEMBER, isInvited: true }] },
  contacts: [{ ...MEMBER, name: 'そら', confirmedAt: EXPIRES_AT }],
  directInvite: {
    household: 'みどり荘',
    manager: { name: 'あおい', term: 1 },
    role: 'edit',
    expiresAt: EXPIRES_AT,
  },
  roster: { members: [MANAGER, MEMBER] },
};
