import { handoverKeyFor, type Roster, sealTakeover } from '@torisetsu/crypto';
import { shownHouseholdName, TAKEOVER } from '@torisetsu/domain/household';
import type { HouseholdKeys, OpenedVault } from '../../vault/index.ts';
import type { ContactBook } from './contacts.ts';
import { nextVersion, type OpenedKeys, type OwnKeys } from './keys.ts';
import { openName, unkeyedEvent } from './names.ts';
import { isSameKey, presentMembers, settledMembers, withConfirmedNames } from './noted.ts';
import {
  type Choice,
  HouseholdError,
  type StoredHousehold,
  type Takeover,
  UnverifiedMembers,
} from './ports.ts';
import { chosenIn, newRoster, nextRosterVersion, openCurrentRoster } from './roster.ts';
import type { Offer, Successor } from './state.ts';

// オーナーの引き継ぎ (docs/takeover.md)。だれを選んだかは、いつも、オーナーの印のある名簿から取る

/**
 * あとを頼む人を選ぶか、取り消す要求。公開鍵と名前は、自分の控えからだけ取る
 * @param book 相手の控え。開けなければ null
 * @param member 選ぶ人。取り消すなら null
 */
export async function newChoice(
  own: OwnKeys,
  found: StoredHousehold,
  { keys, notes }: Pick<OpenedKeys, 'keys' | 'notes'>,
  book: ContactBook | null,
  member: string | null,
): Promise<{ readonly choice: Choice; readonly name: string | null }> {
  const noted = presentMembers(found, settledMembers(found, notes.members ?? []));
  const listed = withConfirmedNames(noted, notes, book);
  const chosen = listed.find(({ account, isInvited }) => account === member && !isInvited);
  if (member !== null) {
    const isEditor = found.members.some((it) => it.accountId === member && it.role === 'edit');
    if (!isEditor) throw new HouseholdError('household-changed');
    if (chosen?.name === undefined) throw new UnverifiedMembers([member]);
  }
  const successor = chosen?.name === undefined ? undefined : { ...chosen, name: chosen.name };
  const { term, keyVersion } = found;
  const version = nextRosterVersion(found, keys, term);
  const roster = await newRoster(own, keys.vault, { term, version }, listed, successor);
  return { choice: { keyVersion, accountId: member, roster }, name: successor?.name ?? null };
}

/** 画面に出す、あとを頼む人と、その人が引き継ぐときに鍵を配る相手 */
export function successorIn(
  accountId: string,
  found: StoredHousehold,
  roster: Roster | null,
): Successor | null {
  const chosen = chosenIn(found, roster);
  if (!chosen || !roster) return null;
  return {
    accountId: chosen.account,
    name: shownHouseholdName(chosen.name) ?? null,
    isSelf: chosen.account === accountId,
    people: peopleIn(found, roster),
  };
}

/** いまのメンバー全員と、オーナーが名簿に書いた名前 */
const peopleIn = ({ members }: StoredHousehold, roster: Roster): Successor['people'] =>
  members.map(({ accountId }) => {
    const listed = roster.members.find(({ account }) => account === accountId);
    return {
      accountId,
      isListed: listed !== undefined,
      name: listed?.name === undefined ? null : (shownHouseholdName(listed.name) ?? null),
    };
  });

/** 申し出の、いまの様子。取りやめは、サーバーが片付けるまで出す。申し出から 7 日より後に開いたオーナーにも伝えるため */
export function offerIn(
  { takeover }: Pick<StoredHousehold, 'takeover'>,
  seenAt: number,
  now: number,
): Offer | null {
  if (!takeover) return null;
  const { id, requestedAt, readyAt } = takeover;
  const made = (step: Offer['step'], at: number | null) => ({
    ...{ id, step, at },
    isNew: requestedAt > seenAt,
  });
  if (id === null) {
    const again = requestedAt + TAKEOVER.interval;
    return made('cancelled', now < again ? again : null);
  }
  if (readyAt === null) {
    return made(now < requestedAt + TAKEOVER.noticeWithin ? 'notifying' : 'unsent', null);
  }
  if (now < readyAt) return made('waiting', readyAt);
  const until = readyAt + TAKEOVER.lifetime;
  return now < until ? made('ready', until) : made('expired', null);
}

/**
 * オーナーになる要求。「オーナーになる」を押すまで作らない。前もって作ると、サーバーだけで「替わった」と
 * 見せられるため。公開鍵は、いまのオーナーの名簿からだけ取る
 * @param shown 画面で見せた申し出と、鍵を配る相手
 */
export async function newTakeover(
  { accountId, exchange }: Pick<OwnKeys, 'accountId' | 'exchange'>,
  found: StoredHousehold,
  keys: HouseholdKeys & { readonly vault: OpenedVault },
  shown: { readonly request: string; readonly people: Successor['people'] },
): Promise<Takeover> {
  const roster = await requireChosen({ accountId, exchange }, found, keys);
  if (found.takeover?.id !== shown.request) throw new HouseholdError('not-found');
  const people = peopleIn(found, roster);
  const missing = people.filter(({ isListed }) => !isListed);
  if (missing.length > 0) throw new UnverifiedMembers(missing.map((one) => one.accountId));
  if (JSON.stringify(people) !== JSON.stringify(shown.people)) {
    throw new HouseholdError('household-changed');
  }
  const { id: vault, keyVersion } = found;
  const term = nextVersion(found, found.term);
  const members = roster.members.filter(({ account }) =>
    found.members.some((joined) => joined.accountId === account),
  );
  const manager = { account: accountId, publicKey: exchange.publicKey };
  const messages = members.map(async ({ account, publicKey }) => ({
    accountId: account,
    content: await sealTakeover(
      await handoverKeyFor(exchange, publicKey),
      { vault, recipient: account, term, keyVersion },
      manager,
      members,
    ),
  }));
  return {
    ...{ id: shown.request, keyVersion, term },
    messages: await Promise.all(messages),
    event: await unkeyedEvent(keys.vault, (await ownName(accountId, found, keys.vault)) ?? ''),
  };
}

/** いまのオーナーが、自分を選んでいるか。サーバーの言う値だけでは進めない */
export async function requireChosen(
  { accountId, exchange }: Pick<OwnKeys, 'accountId' | 'exchange'>,
  found: StoredHousehold,
  keys: HouseholdKeys,
): Promise<Roster> {
  const roster = await openCurrentRoster(accountId, found, keys);
  const chosen = chosenIn(found, roster);
  if (!roster || chosen?.account !== accountId || !isSameKey(chosen, exchange)) {
    throw new HouseholdError('household-changed');
  }
  return roster;
}

/** 知らせに入れる、自分の名札 */
export async function ownName(
  accountId: string,
  { members }: StoredHousehold,
  vault: OpenedVault,
): Promise<string | null> {
  const self = members.find((member) => member.accountId === accountId);
  return self ? openName(vault, 'household-member', accountId, self.name) : null;
}
