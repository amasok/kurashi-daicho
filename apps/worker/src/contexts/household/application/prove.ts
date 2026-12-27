import { hashOf, type OpenSession } from '../../identity/index.ts';
import type { HouseholdDependencies, Proven } from './ports.ts';

/** その場で示した authKey を証しにする。鍵の変更ではないので、知らせのメールは送らない */
export async function prove(
  { now }: Pick<HouseholdDependencies, 'now'>,
  session: OpenSession,
  authKey: string,
): Promise<Proven> {
  return { session, authKeyHash: await hashOf(authKey), now: now() };
}
