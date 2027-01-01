// マイグレーション (制約を決める側) と、Drizzle の schema.ts (問い合わせの側) がずれていないか
import { env } from 'cloudflare:workers';
import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import * as agent from '../src/contexts/agent/infrastructure/schema.ts';
import * as household from '../src/contexts/household/infrastructure/schema.ts';
import * as identity from '../src/contexts/identity/infrastructure/schema.ts';
import * as library from '../src/contexts/library/infrastructure/schema.ts';
import * as rates from '../src/contexts/rates/infrastructure/schema.ts';
import * as reminder from '../src/contexts/reminder/infrastructure/schema.ts';
import * as vault from '../src/contexts/vault/infrastructure/schema.ts';

const tables = Object.values({
  ...agent,
  ...household,
  ...identity,
  ...library,
  ...rates,
  ...reminder,
  ...vault,
}).filter((value) => is(value, SQLiteTable));

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  pk: number;
}

describe('schema.ts とマイグレーション', () => {
  it('表がすべてそろっている', async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'",
    ).all<{ name: string }>();
    expect(tables.map((table) => getTableConfig(table).name).sort()).toEqual(
      results.map(({ name }) => name).sort(),
    );
  });

  it.each(tables.map((table) => [getTableConfig(table).name, table] as const))(
    '%s の列の名前・順番・型・NOT NULL・主キーが同じ',
    async (name, table) => {
      const config = getTableConfig(table);
      const primary = new Set(
        config.primaryKeys.flatMap((key) => key.columns.map((column) => column.name)),
      );
      const { results } = await env.DB.prepare(`PRAGMA table_info(${name})`).all<ColumnInfo>();
      // INSERT ... SELECT は列を順番で渡すので、順番も比べる
      expect(
        config.columns.map((column) => ({
          name: column.name,
          type: column.getSQLType().toUpperCase(),
          notnull: column.notNull || column.primary || primary.has(column.name),
          pk: column.primary || primary.has(column.name),
        })),
      ).toEqual(
        results.map((column) => ({
          name: column.name,
          type: column.type,
          notnull: column.notnull === 1,
          pk: column.pk > 0,
        })),
      );
    },
  );
});

describe('制約', () => {
  const run = (statement: string) => env.DB.prepare(statement).run();
  const account = () =>
    run("INSERT INTO accounts VALUES ('a', 'h', 'c', 1, 'k', 'r', 0, NULL, NULL, NULL, NULL)");

  it.each([
    ["'registration', NULL, NULL, NULL"],
    ["'registration', 'a', 'h', NULL"],
    ["'key-pending', NULL, NULL, NULL"],
    ["'key-pending', 'a', 'h', NULL"],
    ["'key-pending', 'a', NULL, 'd'"],
    ["'open', NULL, NULL, NULL"],
    ["'open', 'a', 'h', NULL"],
    ["'other', 'a', NULL, NULL"],
    ["'open', 'missing', NULL, NULL"],
    ["'open', 'a', NULL, 'missing'"],
  ])('状態と持ち主が合わないセッション (%s) は置けない', async (values) => {
    await account();
    await run("INSERT INTO devices VALUES ('d', 'a', 'p', 'mac', 0, 0, NULL)");
    await expect(
      run(`INSERT INTO sessions VALUES ('t', 'i', ${values}, 1, NULL, NULL)`),
    ).rejects.toThrow(/constraint/i);
  });

  it.each([
    "INSERT INTO accounts VALUES ('b', 'h', 'c', 1, 'k', 'r', 0, NULL, NULL, NULL, NULL)",
    "INSERT INTO accounts VALUES ('b', 'x', 'c', 1, 'k', 'r', 0, NULL, 1, NULL, NULL)",
    "INSERT INTO accounts VALUES ('b', 'x', 'c', 1, 'k', 'r', 0, NULL, NULL, 'reset', NULL)",
    "INSERT INTO resets VALUES ('missing', 0, NULL, NULL, NULL)",
    "INSERT INTO resets VALUES ('a', 0, NULL, 1, NULL)",
    "INSERT INTO recovery_keys VALUES ('a', 0, 'w', 0)",
    "INSERT INTO recovery_keys VALUES ('missing', 1, 'w', 0)",
    "INSERT INTO email_codes VALUES ('c', 'r', 'h', 'x', 2, 0, 0, 1)",
    "INSERT INTO email_codes VALUES ('c', 'r', 'h', 'x', 1, 0, 2, 1)",
    "INSERT INTO challenges VALUES ('v', 'unlock', NULL, 1)",
    "INSERT INTO challenges VALUES ('v', 'device-status', 's', 1)",
    "INSERT INTO challenges VALUES ('v', 'other', NULL, 1)",
    "INSERT INTO challenges VALUES ('v', 'passkey-registration', NULL, 1)",
    "INSERT INTO challenges VALUES ('v', 'passkey-login', 's', 1)",
    "INSERT INTO passkeys VALUES ('p', 'missing', 'k', 0, 'mac', NULL, 0)",
    "INSERT INTO passkeys VALUES ('p', 'a', 'k', -1, 'mac', NULL, 0)",
    "INSERT INTO sessions VALUES ('t', 'i', 'open', 'a', NULL, NULL, 1, 'missing', NULL)",
    "INSERT INTO notices VALUES ('n', 'missing', 'passkey-added', 0, 1, NULL, NULL)",
    "INSERT INTO notices VALUES ('n', 'a', 'passkey-added', 0, 1, 'c', NULL)",
    "INSERT INTO notices VALUES ('n', 'a', 'passkey-added', 0, 1, NULL, 1)",
    "INSERT INTO vaults VALUES ('v', 'personal', 0, 0, NULL, 0)",
    "INSERT INTO vault_key_wraps VALUES ('account', 'a', 'missing', 1, 'w', 0)",
    "INSERT INTO account_key_pairs VALUES ('missing', 'p', 'w', 0)",
    "INSERT INTO households VALUES ('v', 'a', 0, 'n', 1, 1, 0, 0, 0, 0, NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)",
    "INSERT INTO household_members VALUES ('v', 'a', 'n', 1, 1, 'c', 0, 1, 0, NULL, 'edit', NULL, 0)",
    "INSERT INTO household_members VALUES ('v', 'a', 'n', 1, 1, 'c', 1, 1, 0, NULL, 'manager', NULL, 0)",
    "INSERT INTO household_invites VALUES ('missing', 'i', 1, 'l', 'c', 's', 1, NULL, NULL, NULL, NULL, NULL, 'edit')",
    "INSERT INTO household_events VALUES ('missing', 0, 'e', 'joined', 'a', 1, 'c')",
    "INSERT INTO agent_tokens VALUES ('t', 'missing', 'l', 'n', 'v', 1, 0, 0, 0, 1, NULL, NULL, 0, 0, 0, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL)",
    "INSERT INTO agent_tokens VALUES ('t', 'a', 'l', 'n', 'v', 0, 0, 0, 0, 1, NULL, NULL, 0, 0, 0, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL)",
    "INSERT INTO agent_tokens VALUES ('t', 'a', 'l', 'n', 'v', 1, 2, 0, 0, 1, NULL, NULL, 0, 0, 0, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL)",
    "INSERT INTO agent_tokens VALUES ('t', 'a', 'l', 'n', 'v', 1, 0, 0, 0, 1, NULL, NULL, 0, 0, 0, NULL, 5, NULL, NULL, NULL, 0, NULL, NULL)",
    "INSERT INTO agent_tokens VALUES ('t', 'a', 'l', 'n', 'v', 1, 0, 0, 0, 1, NULL, NULL, 0, 0, 0, NULL, NULL, NULL, NULL, 'JP,US,FR,DE', 0, NULL, NULL)",
    "INSERT INTO agent_tokens VALUES ('t', 'a', 'l', 'n', 'v', 1, 0, 0, 0, 1, NULL, NULL, 0, 0, 0, NULL, NULL, NULL, NULL, NULL, 2, NULL, NULL)",
    "INSERT INTO agent_tokens VALUES ('t', 'a', 'l', 'n', 'v', 1, 0, 0, 0, 1, NULL, NULL, 0, 0, 0, NULL, NULL, NULL, NULL, NULL, 0, NULL, 'some')",
    "INSERT INTO agent_uses VALUES ('missing', '2026-12-30', 'JP', 1, '', 0, 1, 0, 0, 1)",
    "INSERT INTO agent_blocks VALUES ('missing', 'JP', 1)",
  ])('%s は置けない', async (statement) => {
    await account();
    await expect(run(statement)).rejects.toThrow(/constraint/i);
  });

  it('1 アカウントが、いくつもの保管庫のメンバーになれる。同じ保管庫の行は 1 つ', async () => {
    const member = (vault: string) =>
      run(
        `INSERT INTO household_members VALUES ('${vault}', 'a', 'n', 1, 1, 'c', 1, 1, 0, NULL, 'view', NULL, 0)`,
      );
    await member('v');
    await member('w');
    await expect(member('w')).rejects.toThrow(/constraint/i);
  });

  it.each(['requested_by', 'requested_at', 'request', 'notes', 'notes_version'])(
    '申し込みの %s だけが欠けた招待は置けない',
    async (missing) => {
      await run("INSERT INTO vaults VALUES ('v', 'household', 1, 0, NULL, 0)");
      await run(
        "INSERT INTO household_invites VALUES ('v', 'i', 1, 'l', 'c', 's', 1, 'a', 1, 'r', 'n', 1, 'edit')",
      );
      await expect(run(`UPDATE household_invites SET ${missing} = NULL`)).rejects.toThrow(
        /constraint/i,
      );
    },
  );
});
