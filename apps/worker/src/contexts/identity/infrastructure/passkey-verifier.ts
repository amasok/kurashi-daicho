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
        if (isFramed(clientDataJSON)) return undefined;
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
      publicKey,
    ) {
      try {
        if (isFramed(clientDataJSON)) return undefined;
        const { verified, authenticationInfo } = await verifyAuthenticationResponse({
          ...expected,
          expectedChallenge: challenge,
          // 回数は、書く文の条件で比べる。ここで比べると、署名を確かめる前に終わり、
          // かかる時間から、知っているパスキーかどうかが分かる
          credential: { id, publicKey: fromBase64Url(publicKey), counter: 0 },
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

/** 別のサイトの枠の中で作った応答か。SimpleWebAuthn は、枠の外の origin があるときしか断らない */
function isFramed(clientDataJSON: string): boolean {
  const text = new TextDecoder().decode(fromBase64Url(clientDataJSON));
  return (JSON.parse(text) as { crossOrigin?: unknown }).crossOrigin === true;
}
