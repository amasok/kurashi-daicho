import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pushSender } from '../src/contexts/reminder/infrastructure/push-sender.ts';
import { vapidSigner } from '../src/contexts/reminder/infrastructure/vapid.ts';

const NOW = Date.parse('2026-12-27T22:23:00Z');
const SUBJECT = 'https://app.example.com';
const ENDPOINT = 'https://web.push.apple.com/QExampleToken';
const P256 = { name: 'ECDSA', namedCurve: 'P-256' };

const encode = (bytes: ArrayBuffer) =>
  new Uint8Array(bytes).toBase64({ alphabet: 'base64url', omitPadding: true });
const decode = (text = '') => Uint8Array.fromBase64(text, { alphabet: 'base64url' });
const readJson = (text?: string) => JSON.parse(new TextDecoder().decode(decode(text))) as unknown;

async function keyPair() {
  const pair = (await crypto.subtle.generateKey(P256, true, ['sign', 'verify'])) as CryptoKeyPair;
  const { d } = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  const raw = (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer;
  return { publicKey: encode(raw), privateKey: d ?? '', subject: SUBJECT };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('VAPID の署名', () => {
  it('公開鍵で確かめられ、送り先・期限・連絡先が入る', async () => {
    const keys = await keyPair();
    const authorization = await (await vapidSigner(keys, NOW + 999))('https://web.push.apple.com');
    const [, token = '', key] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(authorization) ?? [];
    expect(key).toBe(keys.publicKey);

    const [header, claims, signature, ...rest] = token.split('.');
    expect(rest).toEqual([]);
    expect(readJson(header)).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(readJson(claims)).toEqual({
      aud: 'https://web.push.apple.com',
      exp: NOW / 1000 + 12 * 60 * 60,
      sub: SUBJECT,
    });
    const verifier = await crypto.subtle.importKey('raw', decode(key), P256, false, ['verify']);
    const verify = (content: string) =>
      crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        verifier,
        decode(signature),
        new TextEncoder().encode(content),
      );
    await expect(verify(`${String(header)}.${String(claims)}`)).resolves.toBe(true);
    await expect(verify(`${String(header)}.${String(claims)}x`)).resolves.toBe(false);
  });

  it('同時に頼まれても、送り先ごとに 1 度だけ作る', async () => {
    const authorize = await vapidSigner(await keyPair(), NOW);
    const sign = vi.spyOn(crypto.subtle, 'sign');
    const [first, second, other] = await Promise.all([
      authorize('https://a.push.apple.com'),
      authorize('https://a.push.apple.com'),
      authorize('https://b.push.apple.com'),
    ]);
    expect(second).toBe(first);
    expect(other).not.toBe(first);
    expect(sign).toHaveBeenCalledTimes(2);
  });

  it('鍵がない・壊れている・組でないときは、鍵を出さずに失敗する', async () => {
    const [keys, others] = [await keyPair(), await keyPair()];
    const failure = (changed: {
      publicKey?: string | undefined;
      privateKey?: string | undefined;
    }) =>
      vapidSigner({ ...keys, ...changed }, NOW).then(
        () => 'signed',
        (error: unknown) => String(error),
      );
    await expect(failure({})).resolves.toBe('signed');
    for (const missing of [
      { privateKey: undefined },
      { privateKey: '' },
      { publicKey: undefined },
    ]) {
      await expect(failure(missing)).resolves.toBe('Error: vapid is not configured');
    }
    for (const broken of [
      { privateKey: others.privateKey },
      { privateKey: 'あ' },
      { privateKey: keys.privateKey.slice(0, 20) },
      { publicKey: others.publicKey },
      { publicKey: keys.publicKey.slice(0, 43) },
      { publicKey: keys.privateKey },
      // 読めても、見出しにそのまま入れられない
      { publicKey: `${keys.publicKey}=` },
      { publicKey: ` ${keys.publicKey}` },
      { publicKey: `${keys.publicKey.slice(0, 40)}\n${keys.publicKey.slice(40)}` },
    ]) {
      await expect(failure(broken)).resolves.toBe('Error: vapid keys are broken');
    }
  });
});

describe('送る部品', () => {
  const authorize = vi.fn((origin: string) => Promise.resolve(`vapid for ${origin}`));
  const levels = ['log', 'info', 'warn', 'error', 'debug'] as const;
  let logs: { readonly mock: { readonly calls: readonly unknown[] } }[];

  beforeEach(() => {
    authorize.mockClear();
    logs = levels.map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
  });
  // 宛先も署名も、どの場合にもログに出ない
  afterEach(() => {
    expect(logs.flatMap(({ mock }) => mock.calls)).toEqual([]);
  });

  /** 応答を決めた、偽の通知のサービス */
  const service = (answer: (init: RequestInit) => Response | Promise<Response>) =>
    vi.fn<typeof fetch>((_, init) => Promise.resolve(answer(init as RequestInit)));

  it('中身のない通知を、決まった見出しだけで送る', async () => {
    const request = service(() => new Response(null, { status: 201 }));
    await expect(pushSender(authorize, request).send(ENDPOINT)).resolves.toBe('sent');
    expect(request).toHaveBeenCalledExactlyOnceWith(ENDPOINT, {
      method: 'POST',
      headers: {
        TTL: '43200',
        Urgency: 'normal',
        Topic: 'deadline',
        Authorization: 'vapid for https://web.push.apple.com',
      },
      redirect: 'manual',
      signal: expect.any(AbortSignal) as AbortSignal,
    });
  });

  it.each([
    [200, 'sent'],
    [201, 'sent'],
    [202, 'sent'],
    [204, 'sent'],
    [404, 'gone'],
    [410, 'gone'],
    [408, 'retry'],
    [429, 'retry'],
    [500, 'retry'],
    [503, 'retry'],
    [400, 'refused'],
    [401, 'refused'],
    [403, 'refused'],
    [413, 'refused'],
  ])('応答が %i なら %s', async (status, outcome) => {
    const request = service(() => new Response(null, { status }));
    await expect(pushSender(authorize, request).send(ENDPOINT)).resolves.toBe(outcome);
  });

  it.each([301, 302, 303, 307, 308])('%i の転送は追わない', async (status) => {
    const headers = { Location: 'https://fcm.googleapis.com/a' };
    const request = service(() => new Response(null, { status, headers }));
    await expect(pushSender(authorize, request).send(ENDPOINT)).resolves.toBe('refused');
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([
    'http://web.push.apple.com/a',
    'https://push.apple.com.example/a',
    'https://evilpush.apple.com/a',
    'https://web.push.apple.com:8443/a',
    'https://user@web.push.apple.com/a',
    'https://127.0.0.1/a',
    '',
  ])('送る直前にも宛先を確かめ、署名もしない: %s', async (endpoint) => {
    const request = service(() => new Response(null, { status: 201 }));
    await expect(pushSender(authorize, request).send(endpoint)).resolves.toBe('refused');
    expect(request).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
  });

  it('応答の本文は読まずに捨て、捨て終わるのを待たない', async () => {
    const pull = vi.fn();
    const cancel = vi.fn(() => new Promise<void>(() => undefined));
    const body = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    const request = service(() => new Response(body, { status: 403 }));
    await expect(pushSender(authorize, request).send(ENDPOINT)).resolves.toBe('refused');
    expect(cancel).toHaveBeenCalledOnce();
    expect(pull).not.toHaveBeenCalled();
  });

  it('5 秒で切る', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const request = service(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new Error(`timeout: ${ENDPOINT}`));
          });
          controller.abort();
        }),
    );
    await expect(pushSender(authorize, request).send(ENDPOINT)).resolves.toBe('retry');
    expect(timeout).toHaveBeenCalledExactlyOnceWith(5_000);
  });

  it('つながらなければ、例外にせず、後で送り直す', async () => {
    const request = service(() => Promise.reject(new TypeError(`failed: ${ENDPOINT}`)));
    await expect(pushSender(authorize, request).send(ENDPOINT)).resolves.toBe('retry');
  });

  it('何も渡さなければ、実行環境の fetch を、持ち主なしで呼ぶ', async () => {
    const owners: unknown[] = [];
    vi.stubGlobal('fetch', function (this: unknown) {
      owners.push(this);
      return Promise.resolve(new Response(null, { status: 201 }));
    });
    try {
      await expect(pushSender(authorize).send(ENDPOINT)).resolves.toBe('sent');
    } finally {
      vi.unstubAllGlobals();
    }
    // Workers の fetch は、ほかの物のメソッドとして呼ぶと失敗する
    expect(owners).toEqual([undefined]);
  });
});
