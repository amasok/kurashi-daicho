import type { ExchangeKeyPair, NotedManager } from '@torisetsu/crypto';
import type { EndReason } from '@torisetsu/domain/household';
import type { OpenedVault } from './vault-keys.ts';

/** `seen` のうち、名簿の版の項目のはじめ。後ろに、オーナーの代が続く */
export const ROSTER_SEEN = 'roster:';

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
  /** 前のオーナー。代の順。譲られていなければない */
  readonly former?: readonly NotedManager[];
  /**
   * サーバーを前の時点に戻したので、前のオーナーに戻ったことを、本人に確かめてもらった。そのときの
   * `versionFloor`。これが大きいほうの `manager` が新しく、同じなら代で決まる
   */
  readonly ownerFloor?: number;
  /** 前のオーナーの名前。その人に戻ったとき、だれに確かめるかを出すため */
  readonly ownerNames?: Readonly<Record<string, string>>;
  /** 認められるのを待つ期限 (招待が切れる日時) */
  readonly waitingUntil?: number;
  /** 見た知らせのうち、いちばん新しいものの日時 */
  readonly seenAt?: number;
  /** 開いたことのある、控え・名前・名札の、いちばん新しい版。サーバーが古いものを出し直しても断る */
  readonly seen?: Readonly<Record<string, number>>;
  /** オーナーの端末だけ。`seen.notes` の版の控えにある、確かめたメンバーのアカウントの ID */
  readonly members?: readonly string[];
  /** `members` のうち、控えに名前がある人の、確かめたときの名前。サーバーが返す名札では書き換えない */
  readonly memberNames?: Readonly<Partial<Record<string, string>>>;
  /** `members` のうち、名前で招いて、入ったのをまだ見ていない人 */
  readonly guests?: readonly string[];
  /**
   * 相手の控えにいる人の名前。招く相手を、鍵を開く前に選んでもらうため。公開鍵は、開いた控えからだけ取る。
   * どの保管庫のものも同じ中身で、最後に開いたものを使う。サーバーを前の時点に戻すと、版は戻る
   */
  readonly contacts?: {
    readonly version: number;
    /** 開いた日時 */
    readonly openedAt: number;
    readonly people: readonly {
      readonly account: string;
      readonly name: string;
      readonly confirmedAt: number;
    }[];
  };
  /** もう入っていないと、サーバーが答えた。送っていない変更をどうするか決めてもらうまで、鍵を残す */
  readonly ended?: {
    readonly at: number;
    /** 知らない理由なら null */
    readonly reason: EndReason | null;
  };
}

/** 鍵が端末にある保管庫。もう入っていないものも入る。はじめが、自分だけの保管庫 */
export const openableVaults = (
  vaults: readonly OpenedVault[],
  households: readonly HouseholdKeys[] = [],
): readonly OpenedVault[] => [...vaults, ...households.flatMap(({ vault }) => vault ?? [])];

/** 入っていて、鍵が端末にある保管庫 */
export const joinedVaults = (
  vaults: readonly OpenedVault[],
  households: readonly HouseholdKeys[] = [],
): readonly OpenedVault[] =>
  openableVaults(
    vaults,
    households.filter(({ ended }) => !ended),
  );

/** もう入っていないが、送っていない変更があるかもしれない保管庫 */
export const endedVaults = (households: readonly HouseholdKeys[] = []): readonly OpenedVault[] =>
  openableVaults(
    [],
    households.filter(({ ended }) => ended),
  );

/** 送っていない変更をどうするかも決まったので、鍵を消す。待つ間に入り直していたら、残す */
export const withoutEnded = (
  households: readonly HouseholdKeys[],
  ids: readonly string[],
): readonly HouseholdKeys[] => households.filter(({ id, ended }) => !ended || !ids.includes(id));

/** その版の鍵を、端末に持っているか */
export const holdsVersion = (vault: OpenedVault, keyVersion: number): boolean =>
  [vault, ...(vault.previous ?? [])].some((held) => held.keyVersion === keyVersion);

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
  const owners = newerOwners(before, next);
  const seen = withoutLaterRosters(newerSeen(before.seen, next.seen), owners.manager.term);
  const seenAt = Math.max(before.seenAt ?? 0, next.seenAt ?? 0);
  const [newer, older] =
    (next.seen?.notes ?? 0) >= (before.seen?.notes ?? 0) ? [next, before] : [before, next];
  const { members, memberNames, guests } = newer.members ? newer : older;
  const contacts =
    (next.contacts?.openedAt ?? 0) >= (before.contacts?.openedAt ?? 0)
      ? next.contacts
      : before.contacts;
  const ownerNames =
    before.ownerNames || next.ownerNames ? { ...before.ownerNames, ...next.ownerNames } : undefined;
  const marks = {
    ...(ownerNames && { ownerNames }),
    ...(seen && { seen }),
    ...(seenAt > 0 && { seenAt }),
    ...(members && { members }),
    ...(memberNames && { memberNames }),
    ...(guests && { guests }),
    ...(contacts && { contacts }),
  };
  if (!before.vault) return { ...next, ...marks };
  if (
    !next.vault ||
    next.vault.keyVersion < before.vault.keyVersion ||
    isFromFormer(before, next, owners)
  ) {
    const { waitingUntil } = next;
    // 鍵を持ったまま、もう一度申し込んだ
    const kept = {
      ...withOwners(before, owners),
      ...marks,
      ...(waitingUntil !== undefined && { waitingUntil }),
    };
    // 入っているかどうかは、後から分かったほう
    delete kept.ended;
    return next.ended ? { ...kept, ended: next.ended } : kept;
  }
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
  return { ...withOwners(next, owners), vault, ...marks };
}

type Owners = Pick<HouseholdKeys, 'manager' | 'former' | 'ownerFloor'>;

/**
 * 交代を受け取っていないタブが、もうオーナーでない人の配った鍵を持ってきた。譲ったときの版までは、
 * その人が配ってよい
 */
function isFromFormer(before: HouseholdKeys, next: HouseholdKeys, owners: Owners): boolean {
  const { vault, manager } = next;
  if (!vault || vault.keyVersion === before.vault?.keyVersion) return false;
  const { term, account } = manager;
  if (owners.manager.term === term && owners.manager.account === account) return false;
  const was = owners.former?.find((it) => it.term === term && it.account === account);
  return vault.keyVersion > (was?.lastKeyVersion ?? 0);
}

/** 後から確かめたオーナー */
function newerOwners(before: HouseholdKeys, next: HouseholdKeys): Owners {
  const [was, is] = [before.ownerFloor ?? 0, next.ownerFloor ?? 0];
  const isBehind = was === is ? before.manager.term > next.manager.term : was > is;
  return isBehind ? before : next;
}

/** オーナーの分だけを入れ替える */
export function withOwners(
  keys: HouseholdKeys,
  { manager, former, ownerFloor }: Owners,
): HouseholdKeys {
  const others = { ...keys };
  delete others.former;
  delete others.ownerFloor;
  return {
    ...others,
    manager,
    ...(former && { former }),
    ...(ownerFloor !== undefined && { ownerFloor }),
  };
}

/** 前のオーナーに戻ったら、その後の代の名簿を見たことは忘れる。覚えていると、戻った人の名簿を断り続ける */
export function withoutLaterRosters(
  seen: HouseholdKeys['seen'],
  term: number,
): HouseholdKeys['seen'] {
  const isLater = (item: string) =>
    item.startsWith(ROSTER_SEEN) && Number(item.slice(ROSTER_SEEN.length)) > term;
  if (!seen || !Object.keys(seen).some(isLater)) return seen;
  return Object.fromEntries(Object.entries(seen).filter(([item]) => !isLater(item)));
}

/** 名簿が、(代, 版) の順で、見たことのあるものより前か */
export const isOlderRoster = (
  seen: HouseholdKeys['seen'] = {},
  { term, version }: { readonly term: number; readonly version: number },
): boolean =>
  Object.entries(seen).some(([item, last]) => {
    if (!item.startsWith(ROSTER_SEEN)) return false;
    const seenTerm = Number(item.slice(ROSTER_SEEN.length));
    return seenTerm > term || (seenTerm === term && last > version);
  });

/** 項目ごとに、大きいほうの版 */
export function newerSeen(
  before: HouseholdKeys['seen'],
  next: HouseholdKeys['seen'],
): HouseholdKeys['seen'] {
  if (!before || !next) return next ?? before;
  const newer = Object.entries(next).filter(([item, version]) => version > (before[item] ?? 0));
  return newer.length > 0 ? { ...before, ...Object.fromEntries(newer) } : before;
}
