import { execFileSync } from 'node:child_process';
import { mkdtempSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createPushKeys } from './keys.ts';

it('組になった鍵を、Worker が読む形で作る', async () => {
  const { publicKey, privateKey } = await createPushKeys();
  expect(Buffer.from(publicKey, 'base64url')).toHaveLength(65);
  expect(Buffer.from(privateKey, 'base64url')).toHaveLength(32);
  const point = Buffer.from(publicKey, 'base64url');
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const signature = { name: 'ECDSA', hash: 'SHA-256' };
  const jwk = {
    ...{ kty: 'EC', crv: 'P-256', d: privateKey },
    x: point.subarray(1, 33).toString('base64url'),
    y: point.subarray(33).toString('base64url'),
  };
  const signer = await crypto.subtle.importKey('jwk', jwk, algorithm, false, ['sign']);
  const verifier = await crypto.subtle.importKey('raw', point, algorithm, false, ['verify']);
  const signed = await crypto.subtle.sign(signature, signer, point);
  await expect(crypto.subtle.verify(signature, verifier, signed, point)).resolves.toBe(true);
});

it('ファイルに出そうとしたら、鍵を出さずにやめる', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'push-keys-')), 'out');
  const main = new URL('./main.ts', import.meta.url).pathname;
  expect(() =>
    execFileSync(process.execPath, [main], { stdio: ['ignore', openSync(path, 'w'), 'ignore'] }),
  ).toThrow();
  expect(readFileSync(path, 'utf8')).toBe('');
});
