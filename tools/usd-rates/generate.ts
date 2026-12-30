// 欧州中央銀行 (ECB) のユーロの参照レートから、画面に付ける、1999 年からのドル円を作り直す。
// CI とビルドからは呼ばない。使い方 (docs/assets.md の「種類の分け直しとドル建て」):
//
//   curl -O https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip && unzip eurofxref-hist.zip
//   node tools/usd-rates/generate.ts eurofxref-hist.csv
import { readFile, writeFile } from 'node:fs/promises';
import { packRates } from '@torisetsu/domain/rates';
import { readHistory } from './history.ts';

const OUTPUT = new URL(
  '../../apps/web/src/contexts/rates/infrastructure/usd-history.json',
  import.meta.url,
);

const [path] = process.argv.slice(2);
if (path === undefined) throw new Error('eurofxref-hist.csv の場所を渡してください');
const rates = readHistory(await readFile(path, 'utf8'));
await writeFile(OUTPUT, `${JSON.stringify(packRates(rates), null, 2)}\n`);
const last = rates.at(-1);
console.log(`${String(rates.length)} 日分。最後は ${last?.on ?? ''} の ${String(last?.sen)} 銭`);
