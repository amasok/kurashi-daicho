// アカウントを無効にする SQL を出す。使い方は docs/release.md。DB にはつながない。
// 鍵とアドレスは、履歴やプロセスの一覧に残らないように標準入力だけから受け取り、画面にも出さない。
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { disableAccountsSql } from './sql.ts';

/** 聞きながら 1 行ずつ読む。打った文字は、どこにも出さない */
async function readSecrets(prompts: readonly string[]): Promise<string[]> {
  const lines = createInterface({
    input: process.stdin,
    output: new Writable({
      write: (_chunk, _encoding, done) => {
        done();
      },
    }),
    terminal: process.stdin.isTTY,
    historySize: 0,
  });
  const answers: string[] = [];
  process.stderr.write(prompts[0] ?? '');
  for await (const line of lines) {
    answers.push(line);
    process.stderr.write('\n');
    if (answers.length === prompts.length) break;
    process.stderr.write(prompts[answers.length] ?? '');
  }
  lines.close();
  if (answers.length < prompts.length) throw new Error('入力が足りないので、やめました');
  return answers;
}

try {
  if (process.argv.length > 2)
    throw new Error('引数では受け取りません。聞かれてから入れてください');
  const [key = '', address = ''] = await readSecrets([
    'EMAIL_LOOKUP_KEY (画面には出ません): ',
    'メールアドレス (画面には出ません): ',
  ]);
  console.log(await disableAccountsSql(key, address, Date.now()));
} catch (error) {
  console.error(error instanceof Error ? error.message : '失敗しました');
  process.exitCode = 1;
}
