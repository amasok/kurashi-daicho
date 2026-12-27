import { isPushEndpoint } from '@torisetsu/domain/reminder';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pushSender } from '../src/contexts/reminder/infrastructure/push-sender.ts';
import { vapidSigner } from '../src/contexts/reminder/infrastructure/vapid.ts';

const NOW = Date.parse('2026-12-27T22:23:00Z');
const SUBJECT = 'https://app.example.com';
const ORIGIN = 'https://web.push.apple.com';
const ENDPOINT = `${ORIGIN}/QExampleToken`;

// WebCrypto を使わない P-256。外で作った鍵と、外の実装の検証の代わりにする
const P = 2n ** 256n - 2n ** 224n + 2n ** 192n + 2n ** 96n - 1n;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
type Point = readonly [bigint, bigint] | undefined;
const G: Point = [
  0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n,
  0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n,
];
const mod = (value: bigint, m: bigint) => ((value % m) + m) % m;
function invert(value: bigint, m: bigint): bigint {
  let [a, b, x, y] = [mod(value, m), m, 1n, 0n];
  while (a > 1n) {
    const q = b / a;
    [b, a] = [a, b - q * a];
    [y, x] = [x, y - q * x];
  }
  return mod(x, m);
}
function add(a: Point, b: Point): Point {
  if (!a) return b;
  if (!b) return a;
  if (a[0] === b[0] && a[1] !== b[1]) return undefined;
  const slope =
    a[0] === b[0]
      ? (3n * a[0] * a[0] - 3n) * invert(2n * a[1], P)
      : (b[1] - a[1]) * invert(b[0] - a[0], P);
  const x = mod(slope * slope - a[0] - b[0], P);
  return [x, mod(slope * (a[0] - x) - a[1], P)];
}
function times(scalar: bigint, point: Point): Point {
  let result: Point;
  for (let bit = 255n; bit >= 0n; bit -= 1n) {
    result = add(result, result);
    if ((scalar >> bit) & 1n) result = add(result, point);
  }
  return result;
}

const encode = (bytes: Uint8Array) => bytes.toBase64({ alphabet: 'base64url', omitPadding: true });
const decode = (text = '') => Uint8Array.fromBase64(text, { alphabet: 'base64url' });
const bytesOf = (value: bigint) => Uint8Array.fromHex(value.toString(16).padStart(64, '0'));
const numberOf = (bytes: Uint8Array) => BigInt(`0x0${bytes.toHex()}`);

function keysFor(d: bigint) {
  const [x, y] = times(d, G) as readonly [bigint, bigint];
  return {
    publicKey: encode(new Uint8Array([4, ...bytesOf(x), ...bytesOf(y)])),
    privateKey: encode(bytesOf(d)),
    subject: SUBJECT,
  };
}
const KEYS = keysFor(0xc9afa9d845ba75166b5c215767b1d6934e50c3db36e89b127b8a622b120f6721n);

async function verifies(authorization: string, publicKey: string) {
  const token = /^vapid t=([^,]+), k=/.exec(authorization)?.[1] ?? '';
  const [header, claims, signature] = token.split('.');
  const raw = decode(signature);
  if (raw.length !== 64) return false;
  const [r, s] = [numberOf(raw.subarray(0, 32)), numberOf(raw.subarray(32))];
  const data = new TextEncoder().encode(`${String(header)}.${String(claims)}`);
  const hash = numberOf(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
  const point = decode(publicKey);
  const q: Point = [numberOf(point.subarray(1, 33)), numberOf(point.subarray(33))];
  const w = invert(s, N);
  const sum = add(times(mod(hash * w, N), G), times(mod(r * w, N), q));
  return r > 0n && r < N && s > 0n && s < N && sum !== undefined && mod(sum[0], N) === r;
}

const failure = (changed: object) =>
  vapidSigner({ ...KEYS, ...changed }, NOW).then(
    () => undefined,
    (error: unknown) => error as Error,
  );

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('外の実装と同じ形の VAPID', () => {
  it.each([
    ['1 (先頭がほとんど 0)', 1n],
    ['2', 2n],
    ['位数の 1 つ手前', N - 1n],
    ['ふつうの数', 0x1234567890abcdef1234567890abcdef1234567890abcdefn],
  ])('外で作った鍵が使え、署名は r と s の 64 バイト: %s', async (_, d) => {
    const keys = keysFor(d);
    const authorize = await vapidSigner(keys, NOW);
    const authorization = await authorize(ORIGIN);
    expect(authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]{86}, k=[\w-]{87}$/);
    await expect(verifies(authorization, keys.publicKey)).resolves.toBe(true);
  });

  it('期限は整数の秒で、24 時間より短い。日本語や引用符の連絡先も、JSON として読める', async () => {
    const subject = 'https://例え.example.com/"a"';
    const authorize = await vapidSigner({ ...KEYS, subject }, NOW + 0.5);
    const claims = (await authorize(ORIGIN)).split('.')[1];
    const read = JSON.parse(new TextDecoder().decode(decode(claims))) as Record<string, unknown>;
    expect(read.sub).toBe(subject);
    expect(Number.isInteger(read.exp)).toBe(true);
    expect(Number(read.exp) - NOW / 1000).toBeLessThanOrEqual(24 * 60 * 60);
  });

  it.each([
    ['秘密鍵が 0', { privateKey: encode(bytesOf(0n)) }],
    ['秘密鍵が位数', { privateKey: encode(bytesOf(N)) }],
    ['秘密鍵が 31 バイト', { privateKey: encode(decode(KEYS.privateKey).subarray(1)) }],
    ['曲線の上にない点', { publicKey: encode(new Uint8Array([4, ...new Uint8Array(64)])) }],
    ['圧縮した点', { publicKey: encode(decode(KEYS.publicKey).subarray(0, 33)) }],
    ['印が違う点', { publicKey: encode(decode(KEYS.publicKey).fill(6, 0, 1)) }],
    ['66 バイトの点', { publicKey: encode(new Uint8Array([...decode(KEYS.publicKey), 0])) }],
    ['普通の base64 の文字', { publicKey: `+/${KEYS.publicKey.slice(2)}` }],
    ['JWK の秘密鍵', { privateKey: JSON.stringify({ d: KEYS.privateKey }) }],
  ])('%s は失敗し、例外に鍵が出ない', async (_, changed) => {
    const error = await failure(changed);
    expect(error?.message).toBe('vapid keys are broken');
    expect(error?.cause).toBeUndefined();
    const shown = `${String(error)}\n${error?.stack ?? ''}\n${JSON.stringify(error)}`;
    for (const key of Object.values({ ...KEYS, ...changed }).filter((key) => key !== SUBJECT)) {
      expect(shown).not.toContain(key.slice(0, 16));
    }
  });
});

describe('送る部品を、壊しにいく', () => {
  const authorizeFixed = () => Promise.resolve('vapid t=a.b.c, k=d');
  const reply = (status: number) => () => Promise.resolve(new Response(null, { status }));

  it('Workers の URL の読み方でも、内側と似せた宛先は断る', () => {
    for (const endpoint of [
      'https://127.0.0.1%00.push.apple.com/a',
      'https://web%2epush.apple.com/a',
      'https://web．push.apple.com/a',
      'https://example.com\\.push.apple.com/a',
      'https://fcm.googleapis.com:443/a',
      'https://fcm.googleapis.com./a',
      'https://2130706433/a',
    ]) {
      expect(isPushEndpoint(endpoint), endpoint).toBe(false);
    }
    expect(isPushEndpoint(ENDPOINT)).toBe(true);
  });

  it('本物の Request にできる形で渡し、行き先は変わらない', async () => {
    const authorize = await vapidSigner(KEYS, NOW);
    const sent: Request[] = [];
    const request: typeof fetch = (input, init) => {
      sent.push(new Request(input, init));
      return reply(201)();
    };
    await expect(pushSender(authorize, request).send(ENDPOINT)).resolves.toBe('sent');
    expect(sent[0]?.url).toBe(ENDPOINT);
    expect(sent[0]?.redirect).toBe('manual');
    expect(sent[0]?.body).toBeNull();
    await expect(
      verifies(sent[0]?.headers.get('Authorization') ?? '', KEYS.publicKey),
    ).resolves.toBe(true);
  });

  it('200 件を同時に送っても混ざらず、署名は origin ごとに 1 度', async () => {
    const authorize = await vapidSigner(KEYS, NOW);
    const sign = vi.spyOn(crypto.subtle, 'sign');
    const sent: [string, string][] = [];
    const statuses = [201, 404, 429, 403];
    const sender = pushSender(authorize, (input, init) => {
      const url = input as string;
      sent.push([url, new Headers(init?.headers).get('Authorization') ?? '']);
      return reply(statuses[Number(url.split('/').at(-1)) % 4] ?? 201)();
    });
    const outcomes = await Promise.all(
      Array.from({ length: 200 }, (_, index) =>
        sender.send(`https://h${String(index % 5)}.push.apple.com/${String(index)}`),
      ),
    );
    expect(outcomes).toEqual(
      Array.from({ length: 200 }, (_, index) => ['sent', 'gone', 'retry', 'refused'][index % 4]),
    );
    expect(sign).toHaveBeenCalledTimes(5);
    for (const [url, authorization] of sent) {
      const claims = authorization.split('.')[1];
      const read = JSON.parse(new TextDecoder().decode(decode(claims))) as { aud: string };
      expect(read.aud).toBe(new URL(url).origin);
    }
  });

  it('署名に失敗しても例外にせず、送らず、ログにも出さない', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const authorize = await vapidSigner(KEYS, NOW);
    vi.spyOn(crypto.subtle, 'sign').mockRejectedValue(new Error(`secret ${KEYS.privateKey}`));
    const request = vi.fn<typeof fetch>(reply(201));
    const sender = pushSender(authorize, request);
    await expect(
      Promise.all([sender.send(ENDPOINT), sender.send(`${ENDPOINT}2`)]),
    ).resolves.toEqual(['retry', 'retry']);
    expect(request).not.toHaveBeenCalled();
    expect(logs.flatMap((log) => log.mock.calls)).toEqual([]);
  });

  it.each([
    [206, 'sent'],
    [299, 'sent'],
    [300, 'refused'],
    [304, 'refused'],
    [405, 'refused'],
    [428, 'refused'],
    [499, 'refused'],
    [501, 'retry'],
    [599, 'retry'],
  ])('応答が %i なら %s', async (status, outcome) => {
    await expect(pushSender(authorizeFixed, reply(status)).send(ENDPOINT)).resolves.toBe(outcome);
  });

  it('本文を捨てるのに失敗しても、結果は変わらない', async () => {
    const body = new ReadableStream({
      cancel: () => Promise.reject(new Error(`cancel: ${ENDPOINT}`)),
    });
    const request = () => Promise.resolve(new Response(body, { status: 201 }));
    await expect(pushSender(authorizeFixed, request).send(ENDPOINT)).resolves.toBe('sent');
  });

  it('呼んだ瞬間に投げる fetch でも、例外にしない', async () => {
    const request: typeof fetch = () => {
      throw new TypeError(`bad: ${ENDPOINT}`);
    };
    await expect(pushSender(authorizeFixed, request).send(ENDPOINT)).resolves.toBe('retry');
  });
});
