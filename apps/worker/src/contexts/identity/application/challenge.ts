import { randomToken } from './encoding.ts';
import type { ChallengeUse, IdentityDependencies } from './ports.ts';

const LIFETIME = 5 * 60_000;

/** 使い捨ての値を出す。用途が違うところでは使えない */
export async function issueChallenge(
  { challenges, now }: Pick<IdentityDependencies, 'challenges' | 'now'>,
  use: ChallengeUse,
): Promise<string> {
  const value = randomToken();
  await challenges.add(value, use, now() + LIFETIME);
  return value;
}
