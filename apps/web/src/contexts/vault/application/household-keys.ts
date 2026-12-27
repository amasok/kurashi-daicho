import type { ExchangeKeyPair, NotedManager } from '@torisetsu/crypto';
import type { OpenedVault } from './vault-keys.ts';

/** 端末に置く、1 つの共有の保管庫の鍵。鍵はどれも取り出せないので、そのまま IndexedDB に置ける */
export interface HouseholdKeys {
  /** 保管庫の ID */
  readonly id: string;
  /** 参加を申し込んで、まだ認められていなければ null */
  readonly vault: OpenedVault | null;
  /** 本人の鍵の組。オーナーから届いた鍵を、聞かずに開く。どの保管庫でも同じもの */
  readonly exchange: ExchangeKeyPair;
  /** 確かめたオーナー */
  readonly manager: NotedManager;
  /** 認められるのを待つ期限 (招待が切れる日時) */
  readonly waitingUntil?: number;
  /** 見た知らせのうち、いちばん新しいものの日時 */
  readonly seenAt?: number;
  /** 開いたことのある、控え・名前・名札の、いちばん新しい版。サーバーが古いものを出し直しても断る */
  readonly seen?: Readonly<Record<string, number>>;
}

/** 端末で開ける保管庫。はじめが、自分だけの保管庫 */
export const openableVaults = (
  vaults: readonly OpenedVault[],
  households: readonly HouseholdKeys[] = [],
): readonly OpenedVault[] => [...vaults, ...households.flatMap(({ vault }) => vault ?? [])];

/** 端末にあるものに、置こうとしているものを合わせる。触れていない保管庫は、そのまま残す */
export function mergeKeys(
  before: readonly HouseholdKeys[],
  next: readonly HouseholdKeys[],
): readonly HouseholdKeys[] {
  const merged = new Map(before.map((keys) => [keys.id, keys]));
  for (const keys of next) merged.set(keys.id, newerKeys(merged.get(keys.id), keys));
  return [...merged.values()];
}

/**
 * 同じ保管庫の鍵で、端末にあるものと、置こうとしているものから、残すもの。ほかのタブが先に受け取った
 * 新しい版の鍵も、前の版の鍵も、見たことのある版も消さない
 */
function newerKeys(before: HouseholdKeys | undefined, next: HouseholdKeys): HouseholdKeys {
  if (!before) return next;
  const seen = newerSeen(before.seen, next.seen);
  const seenAt = Math.max(before.seenAt ?? 0, next.seenAt ?? 0);
  const marks = { ...(seen && { seen }), ...(seenAt > 0 && { seenAt }) };
  if (!before.vault) return { ...next, ...marks };
  if (!next.vault || next.vault.keyVersion < before.vault.keyVersion)
    return { ...before, ...marks };
  const manager = before.manager.term > next.manager.term ? before.manager : next.manager;
  const { keyVersion } = next.vault;
  const held = new Map<number, CryptoKey>();
  const olds = [...(next.vault.previous ?? []), before.vault, ...(before.vault.previous ?? [])];
  for (const old of olds) {
    if (old.keyVersion < keyVersion && !held.has(old.keyVersion)) held.set(old.keyVersion, old.key);
  }
  const previous = [...held]
    .map(([version, key]) => ({ keyVersion: version, key }))
    .sort((a, b) => b.keyVersion - a.keyVersion);
  const vault = { ...next.vault, ...(previous.length > 0 && { previous }) };
  return { ...next, vault, manager, ...marks };
}

/** 項目ごとに、大きいほうの版 */
export function newerSeen(
  before: HouseholdKeys['seen'],
  next: HouseholdKeys['seen'],
): HouseholdKeys['seen'] {
  if (!before || !next) return next ?? before;
  const newer = Object.entries(next).filter(([item, version]) => version > (before[item] ?? 0));
  return newer.length > 0 ? { ...before, ...Object.fromEntries(newer) } : before;
}
