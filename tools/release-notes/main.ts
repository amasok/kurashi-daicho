// アプリの「新しくなったこと」と同じデータから、GitHub の Release の文を出す。使い方は docs/release.md。
// 書き忘れていたら失敗するので、本番に出す前の確かめ (.github/workflows/release.yml) にも使う
import { RELEASE_NOTES } from '../../apps/web/src/app/release-notes.ts';
import { releaseText } from './text.ts';

try {
  console.log(releaseText(RELEASE_NOTES, process.argv[2] ?? ''));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error('apps/web/src/app/release-notes.ts に書いてください');
  process.exitCode = 1;
}
