import { handoverKeyFor, sealHandover } from '@torisetsu/crypto';
import type { ContactBook } from './contacts.ts';
import { nextVersion, type OpenedKeys, type OwnKeys } from './keys.ts';
import { openName, unkeyedEvent } from './names.ts';
import { settledMembers } from './noted.ts';
import { type Handover, HouseholdError, type StoredHousehold, UnverifiedMembers } from './ports.ts';

/**
 * オーナーを替える要求。公開鍵は自分の控えからだけ取り、いまのメンバー全員への伝言を作る。
 * 頼んだだけでは作らない。断られた後も本物の伝言が残り、「替わった」と見せるのに使えるため
 * @param book 相手の控え。新しいオーナーに、確かめたときの名前を伝える。開けなければ null
 * @param chosen 画面で見せた、引き受けた人と頼み
 */
export async function newHandover(
  { accountId, exchange }: Pick<OwnKeys, 'accountId' | 'exchange'>,
  found: StoredHousehold,
  { keys, notes }: Pick<OpenedKeys, 'keys' | 'notes'>,
  book: ContactBook | null,
  { member, request }: { readonly member: string; readonly request: string },
): Promise<{ readonly handover: Handover; readonly name: string | null }> {
  const { id: vault, keyVersion, handover: asked } = found;
  if (asked?.id !== request || asked.accountId !== member || asked.acceptedAt === null) {
    throw new HouseholdError('not-found');
  }
  const noted = settledMembers(found, notes.members ?? []);
  const others = found.members.filter((one) => one.accountId !== accountId);
  const known = others.flatMap(
    (one) => noted.find(({ account, isInvited }) => account === one.accountId && !isInvited) ?? [],
  );
  if (known.length < others.length) {
    throw new UnverifiedMembers(
      others
        .map((one) => one.accountId)
        .filter((id) => !known.some(({ account }) => account === id)),
    );
  }
  const manager = known.find(({ account }) => account === member);
  const tag = others.find((one) => one.accountId === member);
  if (!manager || !tag) throw new HouseholdError('household-changed');
  // 自分の名札は、鍵を持つ人ならだれでも作れるので、自分の名前は入れない
  const everyone = [
    { account: accountId, publicKey: exchange.publicKey },
    ...known.map((one) => {
      const confirmed = book?.list.find(({ account }) => account === one.account);
      return confirmed ? { ...one, name: confirmed.name } : one;
    }),
  ];
  const term = nextVersion(found, found.term);
  const name = await openName(keys.vault, 'household-member', member, tag.name);
  return {
    name,
    handover: {
      ...{ id: request, accountId: member, keyVersion, term },
      messages: await Promise.all(
        everyone.map(async ({ account, publicKey }) => ({
          accountId: account,
          content: await sealHandover(
            await handoverKeyFor(exchange, publicKey),
            { vault, recipient: account, term, keyVersion },
            manager,
            everyone,
          ),
        })),
      ),
      event: await unkeyedEvent(keys.vault, name ?? ''),
    },
  };
}
