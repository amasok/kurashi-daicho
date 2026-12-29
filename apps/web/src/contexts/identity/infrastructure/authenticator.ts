import {
  browserSupportsWebAuthn,
  sendSignal,
  startAuthentication,
  startRegistration,
} from '@simplewebauthn/browser';
import { passkeyPrfInput, type PrfOutput, toPrfOutput } from '@torisetsu/crypto';
import { PASSKEY_ALGORITHMS } from '@torisetsu/contract/identity';
import { type Authenticator, PasskeyError } from '../application/ports.ts';
import { isAnswerTo } from './assertion.ts';
import { toBase64Url } from './base64-url.ts';

/** サーバーの使い捨ての値は 5 分で切れるので、それより短くする */
const TIMEOUT = 3 * 60_000;

/**
 * この端末の認証器 (WebAuthn)。
 *
 * 応答に入っている PRF の結果は、鍵そのものと同じ重さがある。応答をまるごと返さず、
 * サーバーに送る項目だけを選んで、PRF の出力と分ける。
 *
 * rp.id はサーバーから届く。親のドメインなどに替えられていても、ブラウザは断らないことがあるので、
 * いま開いているホスト名と同じでなければ、認証器を呼ばない。
 */
export function browserAuthenticator(): Authenticator {
  return {
    supported: browserSupportsWebAuthn(),

    async create({ challenge, rpId, accountId, name, registeredIds }) {
      requireOwnHost(rpId);
      const { id, response, authenticatorAttachment, clientExtensionResults } = await attempt(() =>
        startRegistration({
          optionsJSON: {
            rp: { id: rpId, name: import.meta.env.APP_NAME },
            // ID の文字列のまま使う。ログインのときに、サーバーが同じ値かを確かめる
            user: { id: toBase64Url(utf8(accountId)), name, displayName: name },
            challenge: toBase64Url(challenge),
            pubKeyCredParams: PASSKEY_ALGORITHMS.map((alg) => ({ alg, type: 'public-key' })),
            timeout: TIMEOUT,
            attestation: 'none',
            excludeCredentials: registeredIds.map((id) => ({ id, type: 'public-key' })),
            // アドレスを入れずに入れるように、認証器に覚えさせる
            authenticatorSelection: {
              residentKey: 'required',
              requireResidentKey: true,
              userVerification: 'required',
            },
            extensions: prfExtension(),
          },
        }),
      );
      const prf = takePrf(clientExtensionResults);
      return {
        attestation: {
          id,
          clientDataJSON: response.clientDataJSON,
          attestationObject: response.attestationObject,
        },
        place: authenticatorAttachment === 'cross-platform' ? 'external' : 'this-device',
        // 作るときには出力を返さず、使えることだけを答える認証器がある
        prf: prf.output ?? (prf.enabled ? 'ask-again' : null),
      };
    },

    async get({ challenge, rpId, ids }) {
      requireOwnHost(rpId);
      const { id, response, clientExtensionResults } = await attempt(() =>
        startAuthentication({
          optionsJSON: {
            rpId,
            challenge: toBase64Url(challenge),
            timeout: TIMEOUT,
            allowCredentials: ids.map((id) => ({ id, type: 'public-key' })),
            userVerification: 'required',
            extensions: prfExtension(),
          },
        }),
      );
      const { clientDataJSON, authenticatorData, signature, userHandle = '' } = response;
      const assertion = { id, clientDataJSON, authenticatorData, signature, userHandle };
      const prf = takePrf(clientExtensionResults).output;
      // サーバーに送らずに使うことがあるので、ここで確かめる
      if (!(await isAnswerTo({ challenge, rpId, ids, origin: location.origin }, assertion))) {
        prf?.fill(0);
        throw new PasskeyError('passkey-failed');
      }
      return { assertion, prf };
    },

    forgetUnknown(rpId, id) {
      if (!isOwnHost(rpId)) return;
      // 片付けの合図は、届かなくても困らない
      sendSignal({ signalName: 'unknownCredential', rpID: rpId, credentialID: id }).catch(
        () => undefined,
      );
    },

    rename(rpId, accountId, name) {
      if (!isOwnHost(rpId)) return;
      sendSignal({
        signalName: 'currentUserDetails',
        rpID: rpId,
        userID: toBase64Url(utf8(accountId)),
        userName: name,
        userDisplayName: name,
      }).catch(() => undefined);
    },
  };
}

const isOwnHost = (rpId: string) => rpId === location.hostname;

function requireOwnHost(rpId: string): void {
  if (!isOwnHost(rpId)) throw new PasskeyError('passkey-failed');
}

const utf8 = (text: string) => new TextEncoder().encode(text);

function prfExtension(): object {
  return { prf: { eval: { first: passkeyPrfInput() } } };
}

/** PRF の出力を写し取り、応答に残ったほうは消す */
function takePrf(results: object): { enabled: boolean; output: PrfOutput | null } {
  const { prf } = results as AuthenticationExtensionsClientOutputs;
  const first = prf?.results?.first;
  if (!first) return { enabled: prf?.enabled === true, output: null };
  const bytes = ArrayBuffer.isView(first)
    ? new Uint8Array(first.buffer, first.byteOffset, first.byteLength)
    : new Uint8Array(first);
  const output = toPrfOutput(bytes);
  bytes.fill(0);
  return { enabled: true, output };
}

/** 失敗は種類だけにし、元の例外は捨てる */
async function attempt<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    switch (error instanceof Error ? error.name : '') {
      case 'NotAllowedError':
      case 'AbortError':
        throw new PasskeyError('passkey-cancelled');
      case 'InvalidStateError':
        throw new PasskeyError('passkey-exists');
      default:
        throw new PasskeyError('passkey-failed');
    }
  }
}
