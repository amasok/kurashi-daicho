import { type EmailAddress, WAITLIST } from '@torisetsu/domain/identity';
import { newNotice } from './notice.ts';
import type { AddPersonOutcome, IdentityDependencies, Notice, Waitlist } from './ports.ts';
import type { OpenSession } from './session.ts';
import { hashOf } from './unlock.ts';

// 使えるようになるのを待つ人 (docs/stage-2.md の「待機リスト」)

/**
 * 申し込む。もう載っているか、許しているかは、調べもしない。調べると、手順や時間から外に分かってしまう。
 * @returns 数の上限に達していたら false
 */
export async function joinWaitlist(
  { protector, now }: Pick<IdentityDependencies, 'protector' | 'now'>,
  waitlist: Waitlist,
  email: EmailAddress,
): Promise<boolean> {
  const id = crypto.randomUUID();
  const requestedAt = now();
  const [emailHmac, encrypted] = await Promise.all([
    protector.lookupHmac(email),
    protector.encryptWaiting(email, id),
  ]);
  const expiresAt = requestedAt + WAITLIST.lifetime;
  return waitlist.join({ id, emailHmac, ...encrypted, requestedAt, expiresAt });
}

type OperatorDependencies = Pick<IdentityDependencies, 'allowedPeople' | 'protector' | 'now'>;

/** 運営者が見る、待っている人 */
export async function listWaiting({ allowedPeople, protector, now }: OperatorDependencies) {
  const { count, people, unsent, full } = await allowedPeople.waiting(now(), WAITLIST.shown);
  return {
    count,
    people: await Promise.all(
      people.map(async (person) => ({
        id: person.id,
        email: await protector.decryptWaiting(person, person.id),
        requestedAt: person.requestedAt,
      })),
    ),
    unsent: [...unsent],
    full,
  };
}

/**
 * 待っている人を、使えるようにする。足すのと同じ確かめを通す。
 * @returns 足せたら、本人に送る知らせ。もう DB に書いてあり、送れなければ `resendNotices` が送り直す
 */
export async function approveWaiting(
  { allowedPeople, protector, now }: OperatorDependencies,
  session: OpenSession,
  { authKey, id: waitingId }: { authKey: string; id: string },
): Promise<Notice | Exclude<AddPersonOutcome, 'added'>> {
  const at = now();
  const waiting = await allowedPeople.findWaiting(waitingId, at);
  if (!waiting) return 'not-waiting';
  const email = await protector.decryptWaiting(waiting, waitingId);
  const { accountId } = session;
  const id = crypto.randomUUID();
  const [allowed, noticed, authKeyHash] = await Promise.all([
    protector.encryptAllowed(email, id),
    protector.encrypt(email, accountId),
    hashOf(authKey),
  ]);
  const notice = { ...newNotice('waitlist-approved', accountId, at), id, email: noticed };
  const outcome = await allowedPeople.add(
    { id, emailHmac: waiting.emailHmac, ...allowed },
    { session, authKeyHash, now: at },
    { waitingId, notice },
  );
  return outcome === 'added' ? notice : outcome;
}
