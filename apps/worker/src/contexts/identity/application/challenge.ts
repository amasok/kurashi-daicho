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

/** セッションなしで、だれにでも出す。アプリ全体の 1 日の数に達していたら、何も書かずに undefined を返す */
export async function issueAnonymousChallenge(
  deps: Pick<IdentityDependencies, 'anonymousWrites' | 'challenges' | 'now'>,
  purpose: 'device-status' | 'passkey-login',
): Promise<string | undefined> {
  return (await deps.anonymousWrites.reserve('challenge', deps.now()))
    ? issueChallenge(deps, { purpose })
    : undefined;
}
