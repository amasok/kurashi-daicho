import { type Bytes, utf8 } from './bytes.ts';
import { derivePriceSheetIdKey } from './derive.ts';

/** 値段の記録の場所。年と、その年の何番目か */
export interface PriceSheetPlace {
  readonly year: number;
  readonly part: number;
}

/**
 * 値段の記録の ID。保管庫の鍵と場所だけで決まるので、別々に作っても同じになる。
 * 鍵を知らないサーバーには、ほかの記録の乱数の ID と見分けられない (docs/assets.md の「値段の記録」)
 * @param vaultKey importVaultKey の結果
 * @returns 渡した場所と同じ並び
 */
export async function priceSheetIds(
  vaultKey: CryptoKey,
  places: readonly PriceSheetPlace[],
): Promise<string[]> {
  const key = await derivePriceSheetIdKey(vaultKey);
  return Promise.all(
    places.map(async ({ year, part }) => {
      const name = utf8(`${String(year)} ${String(part)}`);
      return uuidOf(new Uint8Array(await crypto.subtle.sign('HMAC', key, name)));
    }),
  );
}

/** 先頭の 16 バイトを、UUID v4 の形にする */
function uuidOf(bytes: Bytes): string {
  const hex = [...bytes.subarray(0, 16)]
    .map((byte, index) => {
      const value = index === 6 ? (byte & 0x0f) | 0x40 : index === 8 ? (byte & 0x3f) | 0x80 : byte;
      return value.toString(16).padStart(2, '0');
    })
    .join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}
