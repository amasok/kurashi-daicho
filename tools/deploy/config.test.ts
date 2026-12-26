import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withDatabaseId } from './config.ts';

const jsonc = readFileSync(new URL('../../apps/worker/wrangler.jsonc', import.meta.url), 'utf8');
const ID = '00000000-1111-2222-3333-444444444444';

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

  it('送信数の上限は、2 つの環境を足しても Resend の無料の枠 (1 日 100、1 か月 3,000) に収まる', () => {
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars: Record<string, string> }>;
    };
    const total = (name: string) =>
      Object.values(env).reduce((sum, { vars }) => sum + Number(vars[name]), 0);
    expect(total('EMAIL_DAILY_LIMIT')).toBeLessThan(100);
    expect(total('EMAIL_MONTHLY_LIMIT')).toBeLessThan(3000);
  });
});
