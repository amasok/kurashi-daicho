import type { OpenSession } from '../contexts/library/application/ports.ts';
import { libraryDependencies } from './dependencies/library.ts';
import { mcpDependencies } from './dependencies/mcp.ts';
import { createApp } from './create-app.ts';
import { REHEARSED_SESSION, rehearseMcp } from './rehearse-mcp.ts';

/**
 * 起動のときに、よく使う道を 1 回通しておく。はじめての要求は、使う関数の読み込みと組み立てだけで、
 * 無料の枠の 10 ミリ秒に届くことがある。起動の時間は、要求の CPU 時間に数えられない。
 *
 * D1 は、呼ばれても何もしない偽物を渡す。R2 は渡さない。失敗しても、要求には影響しない。
 *
 * @param app 要求を受けるもの。行き先の表だけを組み立てる
 */
export async function warmUp(app: ReturnType<typeof createApp>): Promise<void> {
  const env = idleEnv();
  const session: OpenSession = {
    state: 'open',
    id: '',
    tokenHash: '',
    accountId: '',
    deviceId: null,
    verifiedBy: 'passkey',
    emailVerifiedAt: null,
    expiresAt: 0,
  };
  const key = { vaultId: '', productId: '' };
  const { products, files } = libraryDependencies(env, () => 0);
  const agents = mcpDependencies(env, () => 0, { country: 'JP', asn: 0, network: '' });
  app.router.match('GET', '/api/health');
  // 起動中は応答を作れないので、最後に必ず失敗する。知らせずに捨てる
  const rehearsal = createApp(
    () => 0,
    () => undefined,
  );
  await Promise.allSettled([
    // Cookie がないので、セッションを確かめるところで終わる
    rehearsal.request('https://localhost/api/library/usage', {}, env),
    products.list(session, '', 0, false, 0),
    products.put(
      session,
      {
        ...key,
        writeId: '',
        baseVersion: 0,
        keyVersion: 1,
        record: '',
        deleted: false,
        fileIds: [],
      },
      0,
    ),
    products.purge(session, key, 1, 0),
    files.readChunk(session, { fileId: '', number: 0 }, 0),
    files.remove(session, '', 0),
    rehearseMcp('find_products'),
    rehearseMcp('add_product'),
    rehearseMcp('update_product'),
    // 開いて比べる所は `add_product` で通してあるので、1 個でよい
    rehearseMcp('record_purchase', 1),
    rehearseMcp('record_stock', 1),
    rehearseMcp('record_care', 1),
    rehearseMcp('record_fuel', 1),
    // 資産の記録は、ほかの道具の予行では開かない
    rehearseMcp('list_stale_assets'),
    rehearseMcp('update_assets', 1),
    rehearseMcp('update_prices', 1),
    rehearseMcp('record_trade', 1),
    rehearseMcp('record_stock_split', 1),
    rehearseMcp('set_fund_plan', 1),
    // 回の計算は、ほかの道具では通らない
    rehearseMcp('find_reminders'),
    rehearseMcp('add_reminder', 1),
    agents.sessions.find('', 0),
    agents.uses.note('', { reads: 1, writes: 0, deletes: 0 }, 0),
    ...REHEARSED_SHAPES.flatMap((agent) => [
      agents.sessions.countCall(agent, 0),
      agents.products.page(agent, 0, 0),
      agents.products.find(agent, '', 0),
      agents.products.choose(agent, [{ ids: [] }, { ids: [], recordBytes: 0 }], 0),
      agents.adder.add(agent, { productId: '', writeId: '', record: '', compared: 0 }, 0),
      agents.editor.write(
        agent,
        {
          ...{ action: 'edit', productId: '', writeId: '' },
          baseVersion: 1,
          record: '',
          fileIds: [],
        },
        0,
      ),
    ]),
    agents.sessions.choose(REHEARSED_SESSION, '', 0),
  ]);
}

/**
 * 組み立てておく文の形。文は形ごとに使い回すので (`shared/statements.ts`)、よく使う、自分だけの保管庫の形だけを
 * 先に作る。ほかの形は、はじめて使うときに組み立てる。1 つの形につき、起動が 5 ミリ秒ほど延びる
 */
const REHEARSED_SHAPES = (['none', 'prices', 'all'] as const).map((assetScope) => ({
  ...REHEARSED_SESSION,
  assetScope,
}));

function idleEnv(): Env {
  const statement = {
    bind: () => statement,
    all: () => Promise.resolve({ results: [] }),
    run: () => Promise.resolve({ results: [] }),
    raw: () => Promise.resolve([]),
  };
  const limiter = { limit: () => Promise.resolve({ success: true }) };
  const key = (letter: string) => btoa(letter.repeat(32));
  return {
    APP_ENV: 'local',
    APP_VERSION: 'warm-up',
    IDENTITY_ENABLED: 'true',
    LIBRARY_ENABLED: 'true',
    AGENT_ENABLED: 'true',
    SIGNAL_WRITE_DAILY_LIMIT: '1',
    SIGNAL_DONE_DAILY_LIMIT: '1',
    SIGNAL_SEND_DAILY_LIMIT: '1',
    AGENT_TOKEN_DAILY_LIMIT: '1',
    AGENT_ACCOUNT_CALL_DAILY_LIMIT: '1',
    AGENT_OPERATOR_CALL_DAILY_LIMIT: '1',
    AGENT_CALL_DAILY_LIMIT: '1',
    AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '1',
    AGENT_OPERATOR_WRITE_DAILY_LIMIT: '1',
    AGENT_ACCOUNT_DELETE_DAILY_LIMIT: '1',
    AGENT_SHARED_WRITE_DAILY_LIMIT: '1',
    AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT: '1',
    HOUSEHOLD_DAILY_LIMIT: '1',
    MANUAL_FETCH_DAILY_LIMIT: '1',
    LIBRARY_GENERATION: '1',
    LIBRARY_WRITE_DAILY_LIMIT: '1',
    R2_STORAGE_LIMIT_BYTES: '1',
    R2_WRITE_DAILY_LIMIT: '1',
    R2_READ_DAILY_LIMIT: '1',
    EMAIL_DAILY_LIMIT: '1',
    EMAIL_MONTHLY_LIMIT: '1',
    EMAIL_NOTICE_DAILY_LIMIT: '1',
    EMAIL_NOTICE_MONTHLY_LIMIT: '1',
    ANONYMOUS_CODE_DAILY_LIMIT: '1',
    ANONYMOUS_CHALLENGE_DAILY_LIMIT: '1',
    KEY_CHANGE_DAILY_LIMIT: '1',
    ALLOWED_PEOPLE_LIMIT: '1',
    ALLOWED_PEOPLE_DAILY_LIMIT: '1',
    PASSKEY_RP_ID: 'localhost',
    PASSKEY_ORIGINS: 'https://localhost',
    EMAIL_RECIPIENT_ALLOWLIST: '',
    EMAIL_LOOKUP_KEY: key('a'),
    EMAIL_CODE_KEY: key('b'),
    EMAIL_ENCRYPTION_KEYS: `1:${key('c')}`,
    LIBRARY_LIMITER: limiter,
    // 許可の行が返らないので、R2 は呼ばれない
    DB: {
      prepare: () => statement,
      batch: (statements: unknown[]) => Promise.resolve(statements.map(() => ({ results: [] }))),
    },
  } as unknown as Env;
}
