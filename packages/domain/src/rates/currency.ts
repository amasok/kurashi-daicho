/** 額の通貨。資産のほか、契約でも使う (docs/assets.md の「種類の分け直しとドル建て」)。記録になければ円 */
export const CURRENCIES = ['jpy', 'usd'] as const;
export type Currency = (typeof CURRENCIES)[number];
