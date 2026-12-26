import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parseJsonc, withDatabaseId } from './config.ts';

const jsonc = readFileSync(new URL('../../apps/worker/wrangler.jsonc', import.meta.url), 'utf8');
const ID = '00000000-1111-2222-3333-444444444444';

describe('JSONC を読む', () => {
  it('wrangler.jsonc を、TypeScript の読み方と同じに読む', () => {
    const { config } = ts.parseConfigFileTextToJson('wrangler.jsonc', jsonc) as { config: unknown };
    expect(parseJsonc(jsonc)).toEqual(config);
  });

  it('文字列の中の // と /* とカンマは残す', () => {
    const text = String.raw`{ /* a */ "url": "https://a/*b*/", // "c"
      "quote": "\"// ,]", "list": [1, 2, /* d */ ], }`;
    expect(parseJsonc(text)).toEqual({ url: 'https://a/*b*/', quote: '"// ,]', list: [1, 2] });
  });

  it('読めなければ、中身を出さずに断る', () => {
    expect(() => parseJsonc('{ "secret" ')).toThrow(/^wrangler\.jsonc を読めません$/);
  });
});

describe('デプロイの設定', () => {
  it.each(['development', 'production'])('%s の D1 にだけ ID を足す', (environment) => {
    const config = withDatabaseId(jsonc, environment, ID);
    expect(config.env?.[environment]?.d1_databases?.[0]).toMatchObject({
      binding: 'DB',
      database_id: ID,
    });
    expect(JSON.stringify(config).split(ID)).toHaveLength(2);
  });

  it.each([
    ['development', undefined],
    ['development', ''],
    ['development', 'torisetsu-dev'],
    ['staging', ID],
    [undefined, ID],
  ])('環境が %j で ID が %j なら、設定を作らない', (environment, id) => {
    expect(() => withDatabaseId(jsonc, environment, id)).toThrow();
  });

  it('リポジトリの設定には、D1 の ID も秘密の値も書かない', () => {
    expect(jsonc).not.toMatch(/"database_id"/);
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars?: Record<string, string>; secrets?: { required?: string[] } }>;
    };
    for (const { vars = {}, secrets } of Object.values(env)) {
      expect(secrets?.required).toContain('RESEND_API_KEY');
      expect(Object.keys(vars).filter((name) => secrets?.required?.includes(name))).toEqual([]);
    }
  });

  it('送信数の上限は、2 つの環境を足しても Resend の無料の枠 (1 日 100、1 か月 3,000) の半分に収まる', () => {
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars: Record<string, string> }>;
    };
    const total = (name: string) =>
      Object.values(env).reduce((sum, { vars }) => sum + Number(vars[name]), 0);
    // コードと、別に取っておく知らせの分を足す
    expect(total('EMAIL_DAILY_LIMIT') + total('EMAIL_NOTICE_DAILY_LIMIT')).toBeLessThanOrEqual(50);
    expect(total('EMAIL_MONTHLY_LIMIT') + total('EMAIL_NOTICE_MONTHLY_LIMIT')).toBeLessThanOrEqual(
      1500,
    );
  });

  it('だれでも書ける API が 1 日に書く行は、2 つの環境を足しても D1 の無料の枠 (10 万行) の 1 割に収まる', () => {
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars: Record<string, string> }>;
    };
    // 1 回で書く行の数は apps/worker/test/anonymous-limit.test.ts で測る
    const rows = Object.values(env).map(
      ({ vars }) =>
        Number(vars.ANONYMOUS_CODE_DAILY_LIMIT) * 20 +
        Number(vars.ANONYMOUS_CHALLENGE_DAILY_LIMIT) * 3,
    );
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, count) => sum + count)).toBeLessThanOrEqual(10_000);
  });

  it('製品を書く API が 1 日に書く行は、2 つの環境を足しても D1 の無料の枠 (10 万行) の 2 割に収まる', () => {
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars: Record<string, string> }>;
    };
    // 1 回で書く行の数は apps/worker/test/library-cost.test.ts で測る
    const rows = Object.values(env).map(({ vars }) => Number(vars.LIBRARY_WRITE_DAILY_LIMIT) * 7);
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, count) => sum + count)).toBeLessThanOrEqual(20_000);
  });

  it('製品の API は、本番では切っておく', () => {
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars: Record<string, string> }>;
    };
    expect(env.development?.vars.LIBRARY_ENABLED).toBe('true');
    expect(env.production?.vars.LIBRARY_ENABLED).toBe('false');
  });

  // 変えると、作ったパスキーがすべて使えなくなる
  it.each([
    ['development', 'torisetsu-dev.kounoco.net'],
    ['production', 'torisetsu.kounoco.net'],
  ])('%s のパスキーは %s だけで使え、出す先と同じ', (environment, host) => {
    const { env = {} } = withDatabaseId(jsonc, environment, ID) as {
      env?: Record<string, { vars: Record<string, string>; routes: { pattern: string }[] }>;
    };
    expect(env[environment]).toMatchObject({
      routes: [{ pattern: host }],
      vars: { PASSKEY_RP_ID: host, PASSKEY_ORIGINS: `https://${host}` },
    });
  });
});
