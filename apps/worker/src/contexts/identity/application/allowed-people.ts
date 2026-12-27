import type { EmailAddress } from '@torisetsu/domain/identity';
import type {
  AddPersonOutcome,
  AddressHolder,
  AllowedPeople,
  IdentityDependencies,
} from './ports.ts';
import { hasState, type OpenSession, type Session } from './session.ts';
import { hashOf } from './unlock.ts';

// 運営者が画面で見る「使える人」(docs/stage-2.md の「許可リスト」)

export interface Person {
  readonly email: EmailAddress;
  /**
   * `command` は、コマンドで入れた人。`none` は、許可から外れているのに、まだアカウントがある人。
   * コードと知らせは届かないが、パスキーでは入れる
   */
  readonly addedBy: 'command' | 'screen' | 'none';
  /** `waiting` は、まだ登録していない */
  readonly state: 'waiting' | AddressHolder['state'];
  /** 画面から外すための ID。外せない人では null */
  readonly removableId: string | null;
}

/** 運営者なら、そのセッションを返す。要求のたびに確かめる */
export async function operatorSession(
  { allowedPeople, now }: Pick<IdentityDependencies, 'allowedPeople' | 'now'>,
  session: Session | undefined,
): Promise<OpenSession | undefined> {
  if (!hasState(session, 'open')) return undefined;
  return (await allowedPeople.isOperator(session, now())) ? session : undefined;
}

/** 人数に数える人のすべて。コマンドで入れた人、足した人、許可から外れたままの人の順 */
export async function listPeople({
  allowedPeople,
  protector,
  now,
}: Pick<IdentityDependencies, 'allowedPeople' | 'protector' | 'now'>): Promise<{
  people: Person[];
  limit: number;
}> {
  const { commanded, added, holders, limit } = await allowedPeople.list(now());
  const holderOf = holdersByAddress(holders);
  const stateOf = (emailHmac: string): Person['state'] =>
    holderOf.get(emailHmac)?.state ?? 'waiting';
  const inSecret = new Set(commanded.map(({ emailHmac }) => emailHmac));
  const onScreen = added.filter(({ emailHmac }) => !inSecret.has(emailHmac));
  const listed = new Set([...inSecret, ...onScreen.map(({ emailHmac }) => emailHmac)]);
  // 止めたアカウントは数えないので、許してもいなければ出さない
  const unlisted = [...holderOf.values()].filter(
    ({ emailHmac, state }) => !listed.has(emailHmac) && state !== 'stopped',
  );
  const decrypted = await Promise.all([
    ...onScreen.map(async (person) => {
      const state = stateOf(person.emailHmac);
      return {
        email: await protector.decryptAllowed(person, person.id),
        addedBy: 'screen' as const,
        state,
        removableId: state === 'waiting' || state === 'stopped' ? person.id : null,
      };
    }),
    ...unlisted.map(async (holder) => ({
      email: await protector.decrypt(holder, holder.accountId),
      addedBy: 'none' as const,
      state: holder.state,
      removableId: null,
    })),
  ]);
  const people = [
    ...commanded.map(({ email, emailHmac }) => ({
      email,
      addedBy: 'command' as const,
      state: stateOf(emailHmac),
      removableId: null,
    })),
    ...decrypted,
  ];
  return { people, limit };
}

/** 同じアドレスに切り離したものなどもあれば、いちばん使えるものを選ぶ */
function holdersByAddress(holders: readonly AddressHolder[]): Map<string, AddressHolder> {
  return new Map(
    (['stopped', 'leaving', 'using'] as const).flatMap((state) =>
      holders
        .filter((holder) => holder.state === state)
        .map((holder) => [holder.emailHmac, holder] as const),
    ),
  );
}

export async function addPerson(
  {
    allowedPeople,
    protector,
    now,
  }: Pick<IdentityDependencies, 'allowedPeople' | 'protector' | 'now'>,
  session: OpenSession,
  { authKey, email }: { authKey: string; email: EmailAddress },
): Promise<AddPersonOutcome> {
  const id = crypto.randomUUID();
  const [emailHmac, encrypted, authKeyHash] = await Promise.all([
    protector.lookupHmac(email),
    protector.encryptAllowed(email, id),
    hashOf(authKey),
  ]);
  return allowedPeople.add({ id, emailHmac, ...encrypted }, { session, authKeyHash, now: now() });
}

export const removePerson = (
  { allowedPeople, now }: Pick<IdentityDependencies, 'allowedPeople' | 'now'>,
  session: OpenSession,
  id: string,
): ReturnType<AllowedPeople['remove']> => allowedPeople.remove(id, session, now());
