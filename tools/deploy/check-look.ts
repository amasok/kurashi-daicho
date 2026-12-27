// 出す前に、build した画面の名前とアイコンが、出す先の環境のものかを確かめる
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const web = resolve(import.meta.dirname, '../../apps/web');
const environment = process.env.DEPLOY_ENVIRONMENT;
if (environment !== 'development' && environment !== 'production')
  throw new Error('DEPLOY_ENVIRONMENT は development か production にする');

const look = resolve(web, 'public', environment);
const dist = resolve(process.argv[2] ?? resolve(web, 'dist'));
for (const file of readdirSync(look)) {
  if (!readFileSync(resolve(look, file)).equals(readFileSync(resolve(dist, file))))
    throw new Error(`${file} が ${environment} のものではない`);
}
const { name } = JSON.parse(readFileSync(resolve(look, 'manifest.webmanifest'), 'utf8')) as {
  name: string;
};
if (!readFileSync(resolve(dist, 'index.html'), 'utf8').includes(`<title>${name}</title>`))
  throw new Error(`タイトルが ${environment} のものではない`);
