import type { ExchangeKeyPair, NotedManager } from '@torisetsu/crypto';
import type { OpenedVault } from './vault-keys.ts';

/** 端末に置く、家族の鍵。鍵はどれも取り出せないので、そのまま IndexedDB に置ける */
export interface HouseholdKeys {
  /** 家族の保管庫の ID。家族の ID を兼ねる */
  readonly id: string;
  /** 家族の保管庫。参加を申し込んで、まだ認められていなければ null */
  readonly vault: OpenedVault | null;
  /** 本人の鍵の組。管理者から届いた鍵を、聞かずに開く */
  readonly exchange: ExchangeKeyPair;
  /** 確かめた管理者 */
  readonly manager: NotedManager;
  /** 認められるのを待つ期限 (招待が切れる日時) */
  readonly waitingUntil?: number;
  /** 見た知らせのうち、いちばん新しいものの日時 */
  readonly seenAt?: number;
}

/** 端末で開ける保管庫。はじめが、自分だけの保管庫 */
export const openableVaults = (
  vaults: readonly OpenedVault[],
  household: HouseholdKeys | undefined,
): readonly OpenedVault[] => (household?.vault ? [...vaults, household.vault] : vaults);

/**
 * 端末にあるものと、置こうとしているものから、残すもの。同じ家族なら、ほかのタブが先に受け取った
 * 新しい版の鍵も、前の版の鍵も消さない
 */
export function newerKeys(before: HouseholdKeys | undefined, next: HouseholdKeys): HouseholdKeys {
  if (before?.id !== next.id || !before.vault) return next;
  if (!next.vault || next.vault.keyVersion < before.vault.keyVersion) return before;
  const { keyVersion } = next.vault;
  const held = new Map<number, CryptoKey>();
  const olds = [...(next.vault.previous ?? []), before.vault, ...(before.vault.previous ?? [])];
  for (const old of olds) {
    if (old.keyVersion < keyVersion && !held.has(old.keyVersion)) held.set(old.keyVersion, old.key);
  }
  if (held.size === (next.vault.previous?.length ?? 0)) return next;
  const previous = [...held]
    .map(([version, key]) => ({ keyVersion: version, key }))
    .sort((a, b) => b.keyVersion - a.keyVersion);
  return { ...next, vault: { ...next.vault, previous } };
}
