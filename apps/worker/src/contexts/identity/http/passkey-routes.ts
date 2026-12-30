import {
  addPasskeyRequestSchema,
  emptyRequestSchema,
  logInWithPasskeyRequestSchema,
  type PasskeyKeyWrapsResponse,
  type PasskeyLoginChallengeResponse,
  type PasskeyRegistrationChallengeResponse,
  passkeysResponseSchema,
  type PasskeysResponse,
  removePasskeyRequestSchema,
} from '@torisetsu/contract/identity';
import { IDENTITY_ROUTES } from '@torisetsu/contract/routes';
import { Hono } from 'hono';
import { removePasskey } from '../application/key-change.ts';
import {
  addPasskey,
  issuePasskeyLoginChallenge,
  issuePasskeyRegistrationChallenge,
  logInWithPasskey,
} from '../application/passkey.ts';
import { hasState } from '../application/session.ts';
import { respondWithIssued, sessionToken } from './cookies.ts';
import { fail, type IdentityEnv, refuseForToday, refuseSession, respondToChange } from './env.ts';
import { readJson } from './json.ts';

/** `/api/identity/passkeys` の下に置く */
export function passkeyRoutes() {
  const routes = new Hono<IdentityEnv>();

  routes.get(IDENTITY_ROUTES.passkeys.path, async (c) => {
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    const passkeys = await identity.passkeys.list(session.accountId);
    return c.json<PasskeysResponse>(
      passkeysResponseSchema.parse({
        rpId: identity.passkeyVerifier.rpId,
        passkeys: passkeys.map(({ id, label, createdAt, wrap }) => ({
          id,
          label,
          createdAt,
          opensKeys: wrap !== null,
        })),
      }),
    );
  });

  // 鍵を開くためのもの。鍵待ちにも返すので、種類や日付は入れない
  routes.get(IDENTITY_ROUTES.passkeyKeyWraps.path, async (c) => {
    const { identity, session } = c.var;
    if (!hasState(session, 'key-pending', 'open')) return refuseSession(c);
    const passkeys = await identity.passkeys.list(session.accountId);
    return c.json<PasskeyKeyWrapsResponse>({
      rpId: identity.passkeyVerifier.rpId,
      passkeys: passkeys.flatMap(({ id, wrap }) => (wrap === null ? [] : [{ id, keyWrap: wrap }])),
    });
  });

  routes.post(IDENTITY_ROUTES.passkeyChallenge.path, async (c) => {
    if (!(await readJson(c, emptyRequestSchema))) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    const challenge = await issuePasskeyRegistrationChallenge(identity, session);
    if (challenge === undefined) return refuseForToday(c);
    const passkeys = await identity.passkeys.list(session.accountId);
    return c.json<PasskeyRegistrationChallengeResponse>({
      challenge,
      rpId: identity.passkeyVerifier.rpId,
      registeredIds: passkeys.map(({ id }) => id),
    });
  });

  routes.post(IDENTITY_ROUTES.addPasskey.path, async (c) => {
    const body = await readJson(c, addPasskeyRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    return respondToChange(c, await addPasskey(identity, session, body), 'passkey_rejected');
  });

  routes.post(IDENTITY_ROUTES.removePasskey.path, async (c) => {
    const body = await readJson(c, removePasskeyRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const { identity, session } = c.var;
    if (!hasState(session, 'open')) return refuseSession(c);
    return respondToChange(c, await removePasskey(identity, session, body));
  });

  routes.post(IDENTITY_ROUTES.passkeyLoginChallenge.path, async (c) => {
    if (!(await readJson(c, emptyRequestSchema))) return fail(c, 400, 'invalid_request');
    const { identity } = c.var;
    const challenge = await issuePasskeyLoginChallenge(identity);
    if (challenge === undefined) return refuseForToday(c);
    const { rpId } = identity.passkeyVerifier;
    return c.json<PasskeyLoginChallengeResponse>({ challenge, rpId });
  });

  routes.post(IDENTITY_ROUTES.logInWithPasskey.path, async (c) => {
    const body = await readJson(c, logInWithPasskeyRequestSchema);
    if (!body) return fail(c, 400, 'invalid_request');
    const issued = await logInWithPasskey(c.var.identity, body, sessionToken(c));
    if (issued === 'daily-limit') return refuseForToday(c);
    return issued ? respondWithIssued(c, issued) : fail(c, 403, 'passkey_rejected');
  });

  return routes;
}
