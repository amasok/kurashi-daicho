import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { PASSKEY_ALGORITHMS } from '@torisetsu/contract/identity';
import { fromBase64Url, toBase64Url } from '../application/encoding.ts';
import type { PasskeyVerifier } from '../application/ports.ts';

export interface PasskeySettings {
  readonly rpId: string;
  readonly origins: readonly string[];
}

export function passkeyVerifier({ rpId, origins }: PasskeySettings): PasskeyVerifier {
  const expected = {
    expectedOrigin: [...origins],
    expectedRPID: rpId,
    requireUserVerification: true,
  };
  return {
    rpId,

    async verifyAttestation({ id, clientDataJSON, attestationObject }, challenge) {
      try {
        const { verified, registrationInfo } = await verifyRegistrationResponse({
          ...expected,
          expectedChallenge: challenge,
          supportedAlgorithmIDs: PASSKEY_ALGORITHMS,
          response: {
            id,
            rawId: id,
            type: 'public-key',
            clientExtensionResults: {},
            response: { clientDataJSON, attestationObject },
          },
        });
        // 名乗った ID が、認証器が作ったものと同じか。包みはこの ID と結び付けてある
        if (!verified || registrationInfo.credential.id !== id) return undefined;
        const { publicKey, counter } = registrationInfo.credential;
        return { publicKey: toBase64Url(publicKey), signCount: counter };
      } catch {
        // 例外には受け取った値が入るので、捨てる
        return undefined;
      }
    },

    async verifyAssertion(
      { id, clientDataJSON, authenticatorData, signature, userHandle },
      challenge,
      { publicKey, signCount },
    ) {
      try {
        const { verified, authenticationInfo } = await verifyAuthenticationResponse({
          ...expected,
          expectedChallenge: challenge,
          credential: { id, publicKey: fromBase64Url(publicKey), counter: signCount },
          response: {
            id,
            rawId: id,
            type: 'public-key',
            clientExtensionResults: {},
            response: { clientDataJSON, authenticatorData, signature, userHandle },
          },
        });
        return verified ? authenticationInfo.newCounter : undefined;
      } catch {
        return undefined;
      }
    },
  };
}
