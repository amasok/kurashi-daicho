// 復旧キーから鍵を開き、自分だけの保管庫の記録を、サーバーに直接書く。中身は架空のもの
import type { Page } from '@playwright/test';
import {
  encryptRecord,
  importVaultKey,
  parseRecoveryKey,
  recordKeyFromVaultKey,
  unwrapSecret,
  wrappingKeyFromAccountKey,
  wrappingKeyFromRecoveryKey,
} from '../../packages/crypto/src/index.ts';
import type { Product } from '../../packages/domain/src/library/index.ts';

const decode = (text: string) => Uint8Array.fromBase64(text, { alphabet: 'base64url' });

export async function putProducts(
  page: Page,
  recoveryKey: string,
  products: readonly Product[],
): Promise<void> {
  const get = async <T>(path: string) => (await (await page.request.get(path)).json()) as T;
  const { accountId: account } = await get<{ accountId: string }>('/api/identity/session');
  const { version, wrap } = await get<{ version: number; wrap: string }>(
    '/api/identity/recovery-key',
  );
  const accountKey = await unwrapSecret(
    await wrappingKeyFromRecoveryKey(await parseRecoveryKey(recoveryKey)),
    { account, target: account, version },
    decode(wrap),
  );
  const { vaults } = await get<{
    vaults: { id: string; keyVersion: number; keyWrap: string }[];
  }>('/api/vault/key-wraps');
  const [vault] = vaults;
  if (!vault) throw new Error('保管庫がない');
  const vaultKey = await unwrapSecret(
    await wrappingKeyFromAccountKey(accountKey),
    { account, target: vault.id, version: vault.keyVersion },
    decode(vault.keyWrap),
  );
  const recordKey = await recordKeyFromVaultKey(await importVaultKey(vaultKey));
  const { keyVersion } = vault;
  for (const product of products) {
    const id = crypto.randomUUID();
    const record = await encryptRecord(
      recordKey,
      { vault: vault.id, keyVersion, type: 'product', id, version: 1 },
      new TextEncoder().encode(JSON.stringify(product)),
    );
    const response = await page.request.put(`/api/library/vaults/${vault.id}/products/${id}`, {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        ...{ generation: 1, writeId: crypto.randomUUID(), baseVersion: 0, keyVersion },
        record: record.toBase64({ alphabet: 'base64url', omitPadding: true }),
        ...{ fileIds: [], deleted: false },
      },
    });
    if (!response.ok()) throw new Error(`書けない: ${product.name} ${String(response.status())}`);
  }
}
