// 暗号の部品。Web 標準の WebCrypto だけを使い、端末と Workers の両方で動く。
export { hashAuthKey, verifyAuthKey } from './auth-key.ts';
export type { Bytes } from './bytes.ts';
export { formatAgentToken, parseAgentToken } from './agent-token.ts';
export {
  type ConfirmedContact,
  type ContactsContext,
  MAX_CONTACTS,
  openContacts,
  rememberContact,
  sealContacts,
} from './contacts.ts';
export type { Contact, InvitedRole, NamedContact } from './content.ts';
export {
  deriveAgentTokenLookup,
  deriveAuthKey,
  deriveInviteLookup,
  exchangeWrappingKeyFromAccountKey,
  inviteKeyFromSecret,
  notesKeyFromAccountKey,
  passkeyPrfInput,
  sharedWrappingKeyFromAccountKey,
  wrappingKeyFromAccountKey,
  wrappingKeyFromAgentToken,
  wrappingKeyFromPrf,
  wrappingKeyFromRecoveryKey,
} from './derive.ts';
export {
  type DeviceKeyPair,
  type DeviceProofStatement,
  type DeviceStatusStatement,
  generateDeviceKeyPair,
  signDeviceProof,
  type UnlockStatement,
  verifyDeviceProof,
} from './device-proof.ts';
export {
  type DirectInvite,
  type DirectInviteContext,
  type DirectInviteKey,
  openDirectInvite,
  sealDirectInvite,
} from './direct-invite.ts';
export { CryptoError, type CryptoErrorCode } from './error.ts';
export {
  createExchangeKeyPair,
  directInviteKeyFor,
  directInviteKeyFrom,
  type ExchangeKeyPair,
  type ExchangePublicKey,
  handoverKeyFor,
  handoverKeyFrom,
  memberKeyFor,
  memberKeyFrom,
  openExchangeKeyPair,
  rosterSealKeyFrom,
  toExchangePublicKey,
} from './exchange.ts';
export { CHUNK_LENGTH, chunkCount, decryptFile, encryptChunk, type FileContext } from './file.ts';
export {
  type Handover,
  type HandoverContext,
  type HandoverKey,
  openHandover,
  openTakeover,
  sealHandover,
  sealTakeover,
  type TakeoverProof,
} from './handover.ts';
export {
  formatInviteSecret,
  type HouseholdInvite,
  type HouseholdRequest,
  type InviteContext,
  type InviteKey,
  openInvite,
  openRequest,
  parseInviteSecret,
  sealInvite,
  sealRequest,
} from './invite.ts';
export {
  type HouseholdNotes,
  type NotedManager,
  type NotedMember,
  type NotesContext,
  type NotesKey,
  openInviteSecret,
  openNotes,
  sealInviteSecret,
  sealNotes,
} from './notes.ts';
export { openPreviousKey, type PreviousKeyContext, sealPreviousKey } from './previous-key.ts';
export { type PriceSheetPlace, priceSheetIds } from './price-sheet.ts';
export {
  decryptRecord,
  encryptRecord,
  type RecordContext,
  type RecordKey,
  recordKeyFromVaultKey,
} from './record.ts';
export {
  formatRecoveryKey,
  generateRecoveryKey,
  matchesRecoveryKeyEnding,
  parseRecoveryKey,
} from './recovery-key.ts';
export {
  openRoster,
  type Roster,
  type RosterContext,
  type RosterSealKey,
  type SealedRoster,
  sealRoster,
  type Successor,
} from './roster.ts';
export {
  type AccountKey,
  type AgentToken,
  type AuthKey,
  type FileKey,
  generateAccountKey,
  generateAgentToken,
  generateFileKey,
  generateInviteSecret,
  generateVaultKey,
  importVaultKey,
  type InviteSecret,
  type PrfOutput,
  type RecoveryKey,
  toAuthKey,
  toFileKey,
  toPrfOutput,
  type VaultKey,
} from './secrets.ts';
export {
  unwrapSecret,
  type WrapContext,
  type WrapKind,
  type WrappingKey,
  wrapSecret,
} from './wrap.ts';
