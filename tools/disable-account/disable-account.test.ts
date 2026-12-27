import { spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { disableAccountsSql } from './sql.ts';

const KEY = Buffer.alloc(32, 7).toString('base64');
const EMAIL = 'user@example.com';

/** Worker が置く値と同じもの */
const hmacOf = (email: string) =>
  createHmac('sha256', Buffer.from(KEY, 'base64'))
    .update(JSON.stringify(['torisetsu/v1/email-lookup', email]))
    .digest('base64url');

function database() {
  const db = new DatabaseSync(':memory:');
  const migrations = new URL('../../apps/worker/migrations/', import.meta.url);
  for (const name of readdirSync(migrations).sort()) {
    db.exec(readFileSync(new URL(name, migrations), 'utf8'));
  }
  const insert = db.prepare(
    "INSERT INTO accounts (id, email_hmac, email_ciphertext, email_key_version, auth_key_hash, registration_id, created_at, disabled_at, detached_at, detached_by) VALUES (?, ?, '', 1, '', '', 1, ?, ?, ?)",
  );
  insert.run('attached', hmacOf(EMAIL), null, null, null);
  insert.run('detached', hmacOf(EMAIL), null, 5, 'reset');
  insert.run('already', hmacOf(EMAIL), 3, 6, 'restore');
  insert.run('other', hmacOf('other@example.com'), null, null, null);
  const allow = db.prepare("INSERT INTO allowed_people VALUES (?, ?, '', 1, 1)");
  allow.run('mine', hmacOf(EMAIL));
  allow.run('others', hmacOf('other@example.com'));
  return db;
}

describe('アカウントを無効にする SQL', () => {
  it('同じアドレスのものを、切り離したものも含めて無効にし、画面から足した許可も外す。ほかの人のものは変えない', async () => {
    const db = database();
    const sql = await disableAccountsSql(` ${KEY}\n`, ' USER@example.com ', 1000);
    const [forget = '', disable = ''] = sql.split('\n');
    db.exec(forget);
    expect(db.prepare('SELECT id FROM allowed_people').all().map(Object.values)).toEqual([
      ['others'],
    ]);
    expect(
      db
        .prepare(disable)
        .all()
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['attached', 'detached']);
    expect(
      db.prepare('SELECT id, disabled_at AS at FROM accounts ORDER BY id').all().map(Object.values),
    ).toEqual([
      ['already', 3],
      ['attached', 1000],
      ['detached', 1000],
      ['other', null],
    ]);
  });

  it.each([
    ['', EMAIL],
    ['!!!', EMAIL],
    [Buffer.alloc(31, 7).toString('base64'), EMAIL],
    [KEY, ''],
    [KEY, "user@example.com' OR '1'='1"],
    [EMAIL, KEY],
  ])('形が違えば断り、受け取った値を例外に入れない (%#)', async (key, email) => {
    await expect(disableAccountsSql(key, email, 1)).rejects.toThrow(
      /^(?:鍵|メールアドレス)の形が違います$/,
    );
  });
});

describe('道具', () => {
  const run = (input: string, args: string[] = []) => {
    const main = fileURLToPath(new URL('./main.ts', import.meta.url));
    const { status, stdout, stderr } = spawnSync(process.execPath, [main, ...args], {
      input,
      encoding: 'utf8',
    });
    return { status, stdout, stderr };
  };

  it('標準入力から受け取り、SQL だけを標準出力に出す', () => {
    const { status, stdout, stderr } = run(`${KEY}\n${EMAIL}\n`);
    expect(status).toBe(0);
    expect(stdout).toMatch(
      /^DELETE FROM allowed_people WHERE [^\n;]+;\nUPDATE accounts SET [^\n;]+;\n$/,
    );
    expect(stdout).toContain(hmacOf(EMAIL));
    for (const secret of [KEY, EMAIL]) expect(stdout + stderr).not.toContain(secret);
  });

  it.each([
    [`${KEY}\n`, []],
    [`${EMAIL}\n${KEY}\n`, []],
    [`${KEY}\n${EMAIL}\n`, [EMAIL]],
  ])('足りない・逆・引数で渡したときは、何も出さずに失敗し、値を見せない (%#)', (input, args) => {
    const { status, stdout, stderr } = run(input, args);
    expect([status, stdout]).toEqual([1, '']);
    for (const secret of [KEY, EMAIL]) expect(stderr).not.toContain(secret);
  });
});
