/** 額の通貨。資産のほか、契約でも使う (docs/assets.md の「種類の分け直しとドル建て」)。記録になければ円 */
export const CURRENCIES = ['jpy', 'usd'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** 20 円から 1,000 円まで。桁の違う値を採らないための幅で、いままでの値は 75 円から 164 円 */
const MIN_USD_SEN = 2_000;
const MAX_USD_SEN = 100_000;
/** 1 ドルの銭として使えるか */
export const isUsdSen = (sen: number): boolean =>
  Number.isInteger(sen) && sen >= MIN_USD_SEN && sen <= MAX_USD_SEN;
