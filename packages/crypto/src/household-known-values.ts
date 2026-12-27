// 共有の保管庫の鍵の、既知の値。別の実装 (Node.js の OpenSSL) で作った。IV は a5 を 12 個。
// 変わったら、いまある共有の保管庫の鍵がすべて使えなくなる。Node.js・Workers・ブラウザのテストが使う。
// メンバーの秘密鍵と、ECDH で得た値は、どちらも先頭が 0 になるものを選んである

import {
  type AccountKey,
  type ExchangeKeyPair,
  exchangeWrappingKeyFromAccountKey,
  deriveInviteLookup,
  formatInviteSecret,
  handoverKeyFrom,
  importVaultKey,
  inviteKeyFromSecret,
  type InviteSecret,
  memberKeyFrom,
  notesKeyFromAccountKey,
  openExchangeKeyPair,
  openHandover,
  openInvite,
  openInviteSecret,
  openNotes,
  openPreviousKey,
  openRequest,
  recordKeyFromVaultKey,
  toExchangePublicKey,
  unwrapSecret,
  type VaultKey,
} from './index.ts';
import { hex, sequence, toHex } from './test-support.ts';

const VAULT = 'vault-1';
const INVITE = { vault: VAULT, keyVersion: 3, invite: 'invite-1' };

/** 2 人とも同じ AK にしてある */
export const knownAccountKey = () => sequence(32) as AccountKey;
export const knownVaultKey = () => sequence(32, 0x40) as VaultKey;
/** 1 つ前の版の鍵 */
export const knownPreviousKey = () => sequence(32, 0x80) as VaultKey;
export const knownInviteSecret = () => sequence(32, 0x20) as InviteSecret;

export const KNOWN_HEX = {
  managerPublicKey:
    '0400d1c3056711285453791b0bdfd11093c54c15c609beb3caa3c8190e7334d18ee9216026a78d844a1ce4afd12d9c72b984436c266f37bbf4543cf7e2c5e85a42',
  memberPublicKey:
    '044d399a756de909f2b2b065d8cd4eb8c017afbf1dc7f612d96ec40b3c014a5ff7293065842e562f7cc57b5582038f7a391efc3979e722ee434d76de3c57b1186f',
  managerWrapped:
    '01a5a5a5a5a5a5a5a5a5a5a5a5999f9873a96c42f41abeca4eaf0c721a2027db0b968746f7a6519b7e039b06056bc50a449329cfda71a5d0d0d07687a8',
  memberWrapped:
    '01a5a5a5a5a5a5a5a5a5a5a5a5f792b5207263e61d7829c548ef90af2007f5bfed19c85faf8a392239d6b73a3345c81f746cde1e3ba0fa6ccc3871ebc7',
  vaultKeyWrapped:
    '01a5a5a5a5a5a5a5a5a5a5a5a59610a51e20425a8a2554e17536f1be952ec953541ca518313ebde3c3791298b88e6b48aaf6718f9a1a93b87d989fb752',
  inviteLookup: 'e43ed2fc5c42336429a6df49e1b27d076818b542306dafd5a93886f5970dfd29',
  invite:
    '01a5a5a5a5a5a5a5a5a5a5a5a573943c1b0f48ef1758de876193c55c3e63db2187b68d3aac4447401f9669073181c051bf3d9f89aa179a2ccb1796666cc26c057d54e2c27cccc046da97994388b8ea93fec79fb2c7572665170a43d9be1e512862d9cec04775b3ad3f82ab03d56b79e287f48c8ed4a37ae57b0887b090b6f3a0a5e478564ff389e1520610ab0e1e48d13c1940d6fdd5296026efa5f21851771878bf05bd86aa477879a36112206010cf9aefb7e4593164267f349742e39b519a30490338827f213904158849d95a4c92905a8e4b56dd8d27e626f49d9912a81455afed3594050a24a57e404936ae96f397eb31e38ab82c0354227a89ec382666',
  request:
    '01a5a5a5a5a5a5a5a5a5a5a5a573943c1b0f48ef1758de876193d25e2860da6dc9b6c179b84b50025bda3108348bd840bf27d2c9ec45d56c44ff4ace8812adbdd5f309446b8d8c7dcfcfa94a94b9baebe9d7b3e0eb4d1e4a3b5a4ec3bb056d1e4485edda6f57a7bb1ab4b57eca025dd589f0a6d8c88a30bd074ff4a697a5b0eec5c56f321fe984bc572d26a7151855f9090f52f1ddd52d3a32b9feed2975556b77e7a8725c06f3a21db9554fe7c21beacbf703b4012d000d0d1a',
  inviteSecret:
    '01a5a5a5a5a5a5a5a5a5a5a5a550de65a9e29317b79934ed796f091b8726cce00f37fe831b8183b962fcb58503dee79153363d8259b92134097bbd99cb',
  managerNotes:
    '01a5a5a5a5a5a5a5a5a5a5a5a50bdd21e5b4db50e49327f67e614954c6779ab74e70e98f77c298e23aa3e7ce52886053f57b704253637592fb23f0b8245688f5e691819eaf1a6996aa1b48dbb0f3fe44d96f7d92728ba20a56953823e006dba409142ab3b2f6bf556f330916b98ca7648f29eb6aebd93e911425145e696fc6727b91caa01a493b270d2fe57bee143debb5faeccb1e6d8f2a24f88c4fc72a7138d2f2924eb33e70b75ee41fc2436a59bbc9a71bbd1e92a4b60d9a92c07ed9612b8dfd752206f5624092d047b77fdc2b51b4fe2a2123e8d8e254b18841d63a371e1e415a41ffb6a9105615488fd8d7e0d4ccdaa517659d0b1840894c7ef23dda98da9f606da97c700f0e85391662e11f3f3706873923d8992279e35aab57be70ac7fc234425f8dbdffedab12d416604d84a6b07e2d3df5996a28f3b38b912730cb8156699c2920fb660f497c3b3c014d489612',
  memberNotes:
    '01a5a5a5a5a5a5a5a5a5a5a5a50bdd21e5b4db50e49327f67e614954c6779ab74e70e98f77c298e23aa3e7ce52886053f57b704253637592fb23f0b8245688f5e691819eaf1a6996aa1b48dbb0f3fe44d96f7d92728ba20a56953823e006dba409142ab3b2f6bf556f330916b98ca7648f29eb6aebd93e911425145e696fc6727b91caa01a493b270d2fe57bee143debb5faeccb1e6d8f2a24f88c4fc72a7138d2f2924eb33e70b75ee41fc2436a59bb98d85bfe008382b111be849037eb7567cea425305fe03403cb9149a172c77c05e2b2242721ffd3e45bf0cf5cc13d295551284f4dbfe0e231584004c08ca3d6a7ad81b10a41ab517b63c17079fd10b0a7dce87158b77d510a61d6040a41c56f3b6c1cf70800d8a62665e546b326a85e8a7bc23b3011f2ee81e8df6baf77386c9fe4bd75210bf9b54f5bd29f94b47a42f0b9536fadb08d80dcd20b13eef4a7ac89b16e2857959d07dee2220d3da72bd899bd32',
  previousKey:
    '01a5a5a5a5a5a5a5a5a5a5a5a5fde153e28427595339f1be6ec8518a0c4c477ca94cf575f2d947e1bed5abbd95023a3cacb675d666e137761dd3f04234',
  handover:
    '01a5a5a5a5a5a5a5a5a5a5a5a595f78cfbfabd72acc5c9ad7b988b8d9df77149aa8150903717f8b018b5d7ae12e51bfc96191e94183ef685321e168c53ae0bd5b862093eb35331e11a1c59e6f99c47236daebbc9b84f35c1257df2a41013ad5e384bc598ecb80d400711167c7e1d1593aac6b6d89b800fc98b01f885d023c0f6e26d1b16e20f6faaf041521416778d725d3b8341629d361c74506ce65d637ed317a3c400ca753d2f8b24721bea21eef30c8c3ecd4a5947d4645fe3efd0e5defea5d178e4c28d67865c9d86b796548a8a6df82c782ef5cd9a16c3e5c5452cfb535650f96394070c23c7a9291e41482f67c17331e1857407fb8b69934fc6629569561bf51f36e763f23bd56494a97005f64b19dd97816f38446802f2c289142ae0eec883166e988a1c807aa7926927a9197b900552c02bcd630f692815ff8d7883b37a71d7640c33884f920398c31f9299a70a7ce1b77d52355c60adf711f9a81f6149206b85e0d83ba8131e93bb949c8a38f6966bfecf2cb0a512dcef994f0cd9a2cecdd9d096bd9cde289886854818aa6190abdd0c4c7b6270481856232fe1d705833f258e4746e220cd1182638481a9e3d38ab8d67aadbae44a474a5034c875f6f41183fec8725ba0662c45d5c86a099b1de4284f7fcf645dc07eb2f017878d8b',
} as const;

export const KNOWN_INVITE_TEXT = 'ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8';

export const knownPublicKeys = {
  manager: toExchangePublicKey(hex(KNOWN_HEX.managerPublicKey)),
  member: toExchangePublicKey(hex(KNOWN_HEX.memberPublicKey)),
};

/** 既知の包みから戻した、2 人の鍵の組 */
export async function knownKeyPairs(): Promise<Record<'manager' | 'member', ExchangeKeyPair>> {
  const key = await exchangeWrappingKeyFromAccountKey(knownAccountKey());
  const { manager, member } = knownPublicKeys;
  return {
    manager: await openExchangeKeyPair(
      key,
      'account-manager',
      manager,
      hex(KNOWN_HEX.managerWrapped),
    ),
    member: await openExchangeKeyPair(key, 'account-member', member, hex(KNOWN_HEX.memberWrapped)),
  };
}

/** 既知の値をすべて開く。どの環境でも EXPECTED と同じになる */
export async function openKnownValues() {
  const { member } = await knownKeyPairs();
  const manager = knownPublicKeys.manager;
  const notesKey = await notesKeyFromAccountKey(knownAccountKey());
  const inviteKey = await inviteKeyFromSecret(knownInviteSecret());
  const vaultKey = await unwrapSecret(
    await memberKeyFrom(manager, member),
    { account: 'account-member', target: VAULT, version: 3 },
    hex(KNOWN_HEX.vaultKeyWrapped),
  );
  const recordKey = await recordKeyFromVaultKey(await importVaultKey(vaultKey));
  return withHexKeys({
    vaultKey,
    previousKey: await openPreviousKey(
      recordKey,
      { vault: VAULT, keyVersion: 3, previousVersion: 2 },
      hex(KNOWN_HEX.previousKey),
    ),
    inviteText: formatInviteSecret(knownInviteSecret()),
    inviteLookup: await deriveInviteLookup(knownInviteSecret()),
    invite: await openInvite(inviteKey, INVITE, hex(KNOWN_HEX.invite)),
    request: await openRequest(inviteKey, INVITE, hex(KNOWN_HEX.request)),
    inviteSecret: await openInviteSecret(
      notesKey,
      { vault: VAULT, invite: 'invite-1' },
      hex(KNOWN_HEX.inviteSecret),
    ),
    managerNotes: await openNotes(
      notesKey,
      { vault: VAULT, account: 'account-manager', version: 2 },
      hex(KNOWN_HEX.managerNotes),
    ),
    memberNotes: await openNotes(
      notesKey,
      { vault: VAULT, account: 'account-member', version: 2 },
      hex(KNOWN_HEX.memberNotes),
    ),
    handover: await openHandover(
      await handoverKeyFrom(manager, member),
      { vault: VAULT, recipient: 'account-member', term: 2, keyVersion: 3 },
      hex(KNOWN_HEX.handover),
    ),
  });
}

const MANAGER = { account: 'account-manager', publicKey: KNOWN_HEX.managerPublicKey };
const MEMBER = { account: 'account-member', publicKey: KNOWN_HEX.memberPublicKey };

export const EXPECTED = {
  vaultKey: toHex(knownVaultKey()),
  previousKey: toHex(knownPreviousKey()),
  inviteText: KNOWN_INVITE_TEXT,
  inviteLookup: KNOWN_HEX.inviteLookup,
  invite: { household: 'みどり家', manager: { ...MANAGER, name: 'あおい', term: 1 } },
  request: { ...MEMBER, name: 'そら' },
  inviteSecret: toHex(knownInviteSecret()),
  managerNotes: { managers: [{ ...MANAGER, term: 1 }], members: [MEMBER] },
  memberNotes: {
    managers: [
      { ...MANAGER, term: 1, lastKeyVersion: 3 },
      { ...MEMBER, term: 2 },
    ],
  },
  handover: { manager: MEMBER, members: [MANAGER, MEMBER] },
};

/** ブラウザから受け取って比べられるように、バイト列を 16 進にする */
export function withHexKeys(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_, item: unknown) => (item instanceof Uint8Array ? toHex(item) : item)),
  );
}
