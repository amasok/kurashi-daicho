// 続きの場所。共有の保管庫では、一緒に使う人も同じ鍵で作れる
import { encryptRecord, importVaultKey, recordKeyFromVaultKey } from '@torisetsu/crypto';
import { expect, it } from 'vitest';
import { openCursor, sealCursor } from '../src/contexts/agent/application/cursor.ts';
import type { AgentSession } from '../src/contexts/agent/application/ports.ts';
import { base64Url } from './support/client.ts';

const session = { id: 'token', vaultId: 'vault', keyVersion: 1 } as AgentSession;
const context = { vault: 'vault', keyVersion: 1, type: 'agent-cursor', id: 'token', version: 1 };
const newKey = async () =>
  recordKeyFromVaultKey(await importVaultKey(crypto.getRandomValues(new Uint8Array(32)) as never));

it('自分で作ったものだけを開く。引数が違えば開かない', async () => {
  const key = await newKey();
  const cursor = await sealCursor(session, key, 7, ['find']);
  expect(await openCursor(session, key, cursor, ['find'])).toBe(7);
  expect(await openCursor(session, key, cursor, ['add'])).toBeUndefined();
});

it.each(['null', '{}', '7', '"x"', '[]', '["7"]', '[1.5]'])(
  '同じ鍵で作った、形の違うものは断る: %s',
  async (text) => {
    const key = await newKey();
    const cursor = base64Url(await encryptRecord(key, context, new TextEncoder().encode(text)));
    expect(await openCursor(session, key, cursor, ['find'])).toBeUndefined();
  },
);

it('引数のハッシュが合っていても、番号でなければ断る', async () => {
  const key = await newKey();
  const hash = base64Url(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('["find"]'))),
  );
  const seal = async (after: unknown) =>
    base64Url(
      await encryptRecord(key, context, new TextEncoder().encode(JSON.stringify([after, hash]))),
    );
  expect(await openCursor(session, key, await seal(7), ['find'])).toBe(7);
  for (const after of ['7', null, 1.5, { a: 1 }]) {
    expect(await openCursor(session, key, await seal(after), ['find'])).toBeUndefined();
  }
});
