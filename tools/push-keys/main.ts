// 通知の鍵の組を作る。使い方は docs/release.md。
// 秘密鍵は標準出力だけに出し、つないだ先 (wrangler secret put) に渡す。画面やファイルに出る形では動かない
import { fstatSync } from 'node:fs';
import { createPushKeys } from './keys.ts';

if (!fstatSync(1).isFIFO()) {
  console.error(
    '秘密鍵が画面かファイルに残るので、やめました。docs/release.md のとおり、パイプでつないでください',
  );
  process.exitCode = 1;
} else {
  const { publicKey, privateKey } = await createPushKeys();
  process.stdout.write(privateKey);
  console.error(`公開鍵 (wrangler.jsonc の VAPID_PUBLIC_KEY に書く): ${publicKey}`);
}
