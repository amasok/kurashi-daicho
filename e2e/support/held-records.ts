// ページの中で動かし、端末の控えに、暗号化した記録をまとめて置く。サーバーには送らない
import {
  recordVault,
  sealRecord,
} from '../../apps/web/src/contexts/library/application/records.ts';
import { joinedVaults, type OpenedVault } from '../../apps/web/src/contexts/vault/index.ts';

type Households = Parameters<typeof joinedVaults>[1];

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(new Error('IndexedDB'));
    };
  });

/** 今日まで 10 日ごとに、100 回買った */
const purchasesUntil = (now: number) =>
  Array.from({ length: 100 }, (_, index) => ({
    id: crypto.randomUUID(),
    on: new Date(now - index * 10 * 864e5).toISOString().slice(0, 10),
    ...{ price: 1280, quantity: 1.5, unit: 'kg', shop: '架空商店' },
  }));

/** @returns 置いた保管庫の数 */
export async function holdRecords(perVault: number): Promise<number> {
  const identity = await done(indexedDB.open('torisetsu'));
  const { device } = (await done(
    identity.transaction('devices').objectStore('devices').get('current'),
  )) as {
    device: { accountId: string; vaults: readonly OpenedVault[]; households?: Households };
  };
  identity.close();
  const vaults = joinedVaults(device.vaults, device.households ?? []);
  const library = await done(indexedDB.open('torisetsu-library'));
  const now = Date.now();
  for (const [place, opened] of vaults.entries()) {
    const vault = await recordVault(opened);
    const rows = await Promise.all(
      Array.from({ length: perVault }, async (_, index) => {
        const id = crypto.randomUUID();
        const month = String((index % 12) + 1).padStart(2, '0');
        const sealed = await sealRecord(vault, id, 1, {
          ...{ format: 1, name: `架空の製品 ${String(place + 1)}-${String(index + 1)}` },
          ...{ maker: 'ミナト電機', model: `MN-${String(index)}`, editedAt: now },
          purchasedOn: `20${String(10 + (index % 15))}-${month}-01`,
          warranties: [],
          documents: [],
          note: '架空の覚え書き。'.repeat(20),
          // 50 に 1 つ (5,000 個なら 100 個) は、買った記録がいっぱいの消耗品
          ...(index % 50 === 0 && { kind: 'supply', purchases: purchasesUntil(now) }),
        } as never);
        const state = { id, change: 1, changedAt: now, deletedAt: null, ...sealed };
        return { id, copy: { generation: 1, state }, unread: null };
      }),
    );
    const products = library.transaction('products', 'readwrite').objectStore('products');
    await Promise.all(
      rows.map((product) =>
        done(products.put({ format: 1, product }, [device.accountId, vault.id, product.id])),
      ),
    );
  }
  library.close();
  return vaults.length;
}
