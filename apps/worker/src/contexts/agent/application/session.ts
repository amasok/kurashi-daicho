import {
  type AgentToken,
  deriveAgentTokenLookup,
  importVaultKey,
  openPreviousKey,
  type PriceSheetPlace,
  priceSheetIds,
  type RecordKey,
  recordKeyFromVaultKey,
  unwrapSecret,
  type VaultKey,
  wrappingKeyFromAgentToken,
} from '@torisetsu/crypto';
import { fromBase64Url, toBase64Url } from './encoding.ts';
import type {
  AgentLogin,
  AgentSession,
  AgentVaultKey,
  CallOutcome,
  CountedCall,
  CountedSession,
  HeldLogin,
  McpDependencies,
  WritingSession,
} from './ports.ts';

export async function findSession(
  { sessions, now }: McpDependencies,
  token: AgentToken,
): Promise<AgentLogin | HeldLogin | undefined> {
  return sessions.find(toBase64Url(await deriveAgentTokenLookup(token)), now());
}

type Entered<Session> = Session | { readonly refusal: Exclude<CallOutcome, 'counted'> };
type Sessions = Pick<McpDependencies['sessions'], 'countCall'>;

/** 1 日の回数に数えてから、製品を読めるようにする。どの道具も、引数の間違いを断った後に、ここか `enterToWrite` を通る */
export async function enterCall(
  sessions: Sessions,
  session: AgentSession,
  at: number,
): Promise<Entered<CountedSession>> {
  const outcome = await sessions.countCall(session, at);
  // 印を付けるのは、このファイルの中だけ
  return outcome === 'counted' ? (session as CountedSession) : { refusal: outcome };
}

/** `enterCall` に、持ち主がその保管庫に書けることも加える。「見るだけ」の人の呼び出しは、数えずに断る */
export async function enterToWrite(
  sessions: Sessions,
  session: AgentSession,
  at: number,
): Promise<Entered<WritingSession> | { readonly refusal: 'view-only' }> {
  if (!session.canWrite) return { refusal: 'view-only' };
  const entered = await enterCall(sessions, session, at);
  return 'refusal' in entered ? entered : (entered as WritingSession);
}

/** 回数だけを数える。使う保管庫がいまも使えるかは確かめないので、製品は読めない */
export async function enterWithoutVault(
  sessions: Sessions,
  session: AgentSession,
  at: number,
): Promise<Entered<CountedCall>> {
  const outcome = await sessions.countCall(session, at, false);
  return outcome === 'counted' ? (session as CountedCall) : { refusal: outcome };
}

/** 1 つの保管庫の記録を開く鍵。取り出せない形で、要求の間だけ持つ。モジュールの変数に置かない */
export interface VaultKeys {
  /** いまの版。書くときは、いつもこれを使う */
  readonly current: RecordKey;
  /** その版の鍵。たどれなければ undefined */
  readonly at: (keyVersion: number) => Promise<RecordKey | undefined>;
  /** 値段の記録の ID。渡した場所ごとに、いまの鍵の分が先で、前の版の鍵の分が続く */
  readonly priceSheetIds: (places: readonly PriceSheetPlace[]) => Promise<string[][]>;
}

/** 記録の鍵と、それを導いた、取り出せない VK */
interface HeldKey {
  readonly record: RecordKey;
  readonly vault: CryptoKey;
}

/** 前の版の鍵を、いくつ前までたどるか。CPU の枠から決める (docs/stage-5.md の「エージェント」) */
const MAX_PREVIOUS_KEYS = 5;

export async function openVaultKeys(
  session: CountedSession,
  token: AgentToken,
): Promise<VaultKeys> {
  const current = await openHeldKey(session, session.accountId, token);
  const opened = new Map([[session.keyVersion, Promise.resolve<HeldKey | undefined>(current)]]);
  // 前の版の記録があるときだけ、新しいほうから順に開く。同じ鍵を 2 度は開かない
  const at = (keyVersion: number): Promise<HeldKey | undefined> => {
    const known = opened.get(keyVersion);
    if (known) return known;
    const next = opening(session, keyVersion, at);
    opened.set(keyVersion, next);
    return next;
  };
  return {
    current: current.record,
    at: async (keyVersion) => (await at(keyVersion))?.record,
    priceSheetIds: async (places) => {
      const previous = chainOf(session).map(({ previousVersion }) => at(previousVersion));
      const keys = [current, ...(await Promise.all(previous)).reverse()].filter(
        (key) => key !== undefined,
      );
      const ids = await Promise.all(keys.map(({ vault }) => priceSheetIds(vault, places)));
      return places.map((_, index) => ids.flatMap((each) => each[index] ?? []));
    },
  };
}

const chainOf = ({ keyVersion: currentVersion, previousKeys }: AgentSession) =>
  previousKeys.filter(({ keyVersion }) => keyVersion <= currentVersion).slice(-MAX_PREVIOUS_KEYS);

async function opening(
  session: AgentSession,
  wanted: number,
  at: (keyVersion: number) => Promise<HeldKey | undefined>,
): Promise<HeldKey | undefined> {
  const link = chainOf(session).find(({ previousVersion }) => previousVersion === wanted);
  if (!link || link.keyVersion <= wanted) return undefined;
  const newer = await at(link.keyVersion);
  if (!newer) return undefined;
  const context = {
    vault: session.vaultId,
    keyVersion: link.keyVersion,
    previousVersion: wanted,
  };
  try {
    return await toHeldKey(await openPreviousKey(newer.record, context, fromBase64Url(link.key)));
  } catch {
    // 開けない鍵で書いた記録だけを、読めないものとする
    return undefined;
  }
}

/** 使う保管庫のほかの、名前を開くための鍵 */
export const openRecordKey = async (
  { accountId }: CountedCall,
  vault: AgentVaultKey,
  token: AgentToken,
): Promise<RecordKey> => (await openHeldKey(vault, accountId, token)).record;

async function openHeldKey(
  { vaultId, keyVersion, keyWrap }: AgentVaultKey,
  accountId: string,
  token: AgentToken,
): Promise<HeldKey> {
  return toHeldKey(
    await unwrapSecret(
      await wrappingKeyFromAgentToken(token),
      { account: accountId, target: vaultId, version: keyVersion },
      fromBase64Url(keyWrap),
    ),
  );
}

async function toHeldKey(vaultKey: VaultKey): Promise<HeldKey> {
  try {
    const vault = await importVaultKey(vaultKey);
    return { record: await recordKeyFromVaultKey(vault), vault };
  } finally {
    vaultKey.fill(0);
  }
}
