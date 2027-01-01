import { readFileSync } from 'node:fs';
import { MAX_AGENT_TOKENS } from '@torisetsu/domain/agent';
import { OWN_WRITES_PER_DAY, PENDING_WRITES, WAITLIST } from '@torisetsu/domain/identity';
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
    ['development', 'kurashi-daicho-dev'],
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
      expect(Object.keys(vars).filter((name) => secrets?.required?.includes(name))).toEqual([]);
    }
  });

  // 送り方を変えるときは、ここの値も変える (docs/self-host.md)
  it.each([
    ['development', 'resend'],
    ['production', 'resend'],
  ])('%s のメールは %s で送り、その送り方に要るものだけを置く', (environment, provider) => {
    const { env = {} } = parseJsonc(jsonc) as {
      env?: Record<
        string,
        { vars: Record<string, string>; secrets: { required: string[] }; send_email?: unknown }
      >;
    };
    const { vars = {}, secrets, send_email: binding } = env[environment] ?? {};
    expect(vars.EMAIL_PROVIDER).toBe(provider);
    expect(secrets?.required).toContain('EMAIL_SENDER');
    const resend = provider === 'resend';
    expect(secrets?.required.includes('RESEND_API_KEY')).toBe(resend);
    expect(binding).toEqual(resend ? undefined : [{ name: 'EMAIL' }]);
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
        Number(vars.ANONYMOUS_CHALLENGE_DAILY_LIMIT) * 3 +
        // waitlist.test.ts で測る
        Number(vars.WAITLIST_DAILY_LIMIT) * 4,
    );
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, count) => sum + count)).toBeLessThanOrEqual(10_000);
  });

  it('製品を書く API が 1 日に書く行は、2 つの環境を足しても D1 の無料の枠 (10 万行) の 2 割に収まる', () => {
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars: Record<string, string> }>;
    };
    // 1 回で書く行の数は apps/worker/test/library-cost.test.ts で測る
    const rows = Object.values(env).map(({ vars }) => Number(vars.LIBRARY_WRITE_DAILY_LIMIT) * 8);
    expect(rows).toHaveLength(2);
    expect(rows.reduce((sum, count) => sum + count)).toBeLessThanOrEqual(20_000);
  });

  describe('R2', () => {
    // R2 だけは、無料の枠を超えると止まらずに請求される (docs/cost.md)
    const FREE = { bytes: 10e9, writes: 1_000_000, reads: 10_000_000 };
    const { env = {}, ...top } = parseJsonc(jsonc) as Record<string, unknown> & {
      env?: Record<string, Record<string, unknown> & { vars: Record<string, string> }>;
    };
    const environments = Object.entries(env);
    const total = (name: string) =>
      environments.reduce((sum, [, { vars }]) => sum + Number(vars[name]), 0);

    it('2 つの環境の上限を足しても、無料の枠に余裕を残す', () => {
      expect(environments.map(([name]) => name)).toEqual(['development', 'production']);
      // 同じアカウントのほかのものが 1 GB まで使っても収まる
      expect(total('R2_STORAGE_LIMIT_BYTES')).toBeLessThanOrEqual(FREE.bytes - 1.5e9);
      // binding が中で送り直しても、日の区切りがずれても収まるように、1 割ほどに置く
      const writes = total('R2_WRITE_DAILY_LIMIT') * 31;
      expect(writes).toBeLessThanOrEqual(FREE.writes * 0.11);
      expect(total('R2_READ_DAILY_LIMIT') * 31).toBeLessThanOrEqual(FREE.reads * 0.11);
      // まとめて消す 1 回が、消した数だけ数えられていたとしても収まる
      const deletions = environments.length * 3 * 1_000 * 31;
      expect(writes + deletions).toBeLessThanOrEqual(FREE.writes * 0.3);
    });

    describe('1 日に D1 に書く行', () => {
      /**
       * 1 つのエージェントが 1 日に使われて増えるもの。使った記録を後で消す 6 行 (足すのは、呼んだ回数に入れる)、
       * 断った国を書いて消す 3 つずつ、断ったことの知らせを置く・消す・印の 3 行。agent-places.test.ts で測る
       */
      const ROWS_PER_USED_AGENT = 6 + 3 * 2 + 3;
      // 1 回で書く行の数は apps/worker/test/ の files-cost・library-cost・anonymous-limit・own-writes・waitlist・agent-tokens・mcp・mcp-add・mcp-edit・manuals・email-change・withdrawal・household-cost・shared-cost・allowed-people・signals-cost で測る
      const ROWS = {
        R2_WRITE_DAILY_LIMIT: 12,
        R2_READ_DAILY_LIMIT: 1,
        // エージェントが書くと、その日の回数の 1 行も書く。1 度の呼び出しで何件も書けるので、呼ぶ回数ではなく、ここに入れる
        LIBRARY_WRITE_DAILY_LIMIT: 8 + 1,
        ANONYMOUS_CODE_DAILY_LIMIT: 20,
        ANONYMOUS_CHALLENGE_DAILY_LIMIT: 3,
        // 共有の保管庫 10 個分の包みも足す。残りの 6 行は、止まるまでの日数を証しなしで 4 回短くし、
        // 止めて、止まっている間に使おうとされた分。agent-pause.test.ts で測る。
        // 国を外す 1 行と、1 日に使われる分 (下) も足す。同じ日に作り直しても収まるように
        // 資産を見せる範囲を証しなしで 2 回狭める分も足す。agent-asset-scope.test.ts で測る
        AGENT_TOKEN_DAILY_LIMIT: 32 + 6 + 1 + 2 + ROWS_PER_USED_AGENT,
        // 回数と、使った記録。agent-places.test.ts で測る
        AGENT_CALL_DAILY_LIMIT: 2,
        // エージェントが共有の保管庫に書くと、知らせと回数も書く。agent-shared.test.ts で測る
        AGENT_SHARED_WRITE_DAILY_LIMIT: 3,
        // 説明書を取りに行く前に、日ごとの回数を増やす
        MANUAL_FETCH_DAILY_LIMIT: 1,
        // メールアドレスの変更か、退会とその取り消し (新しい端末を覚え、外す) の 19 行 (送った知らせを数える分は、下の知らせに入れる) と、
        // 鍵を開く前の 16 行。1 回ごとに、届いたコードが 1 つ要る
        EMAIL_DAILY_LIMIT: 35,
        // パスキーを足し始めて、足して、消す。復旧キーの作り直しは 6 行
        KEY_CHANGE_DAILY_LIMIT: 11,
        // 送った知らせを数える、日・月・宛先の 3 行と、片付けの 1 行
        EMAIL_NOTICE_DAILY_LIMIT: 4,
        // 共有の保管庫の操作の、重さ 1 につき
        HOUSEHOLD_DAILY_LIMIT: 10,
        // 通知。知らせる日を書く、宛先を書く (いつか消す分も)、送った印を書く。reminder-cost で測る。
        // 印は 1 行で、残りの 1 行は、受ける人のいない保管庫の分の片付け (1 日 16 行まで) に充てる
        REMINDER_DAYS_DAILY_LIMIT: 2,
        PUSH_SUBSCRIPTION_DAILY_LIMIT: 3,
        PUSH_SEND_DAILY_LIMIT: 2,
        // リマインダー。決まりを書く (数える・いつか消す分も)、「やった」(数える分も)、
        // 合図を 1 つ進めるか、1 台に送る (印を付ける・消す)。signals-cost で測る
        SIGNAL_WRITE_DAILY_LIMIT: 3,
        SIGNAL_DONE_DAILY_LIMIT: 2,
        SIGNAL_SEND_DAILY_LIMIT: 2,
        // 運営者が、登録できる人を足す 3 行。待機リストから足すと、知らせを置いて消す 2 行も。外すのは 2 行。
        // 残りの 1 行は、数の片付けに充てる
        ALLOWED_PEOPLE_DAILY_LIMIT: 6,
        // 待機リストの申し込み。数える・置く・いつか消すの 3 行と、数の片付けの 1 行。waitlist.test.ts で測る
        WAITLIST_DAILY_LIMIT: 4,
      };
      /**
       * リマインダーを送る回ごとに書くもの。送った数を足す 1 日 96 回と片付け (100 行) と、
       * 署名 10 個を 1 日 3 回と片付け (40 行)。その日のドル円の 1 行。rates.test.ts で測る。
       * コードの間違いが続いたことを知らせた印を、1 日 1 度だけ置いて消す 2 行。code-failures.test.ts で測る
       */
      const ROWS_PER_ENVIRONMENT = 100 + 40 + 1 + 2;
      /**
       * 1 人の数だけで止めるもの。パスキーで入って端末を覚え、その端末を外す 1 回 16 行と、数の片付けの 1 行、パスキーで入った後に鍵を開く前の 16 行と、ほかをすべてログアウトする 16 行、止まっているエージェントが使おうとされた 1 つ 1 行と、使われた分。
       * ほかの人の回数で断らないように、アプリ全体の上限を置かない。人が増えたら、ここも増やす (docs/cost.md)
       */
      const ROWS_PER_PERSON =
        OWN_WRITES_PER_DAY['passkey-login'] * 16 +
        1 +
        PENDING_WRITES.limit +
        1 +
        OWN_WRITES_PER_DAY['end-others'] * 3 +
        1 +
        MAX_AGENT_TOKENS * (1 + ROWS_PER_USED_AGENT);
      const PEOPLE = total('ALLOWED_PEOPLE_LIMIT');
      const rowsOf = (vars: Partial<Record<string, string | number>>) =>
        Object.entries(ROWS).reduce((sum, [name, rows]) => sum + Number(vars[name]) * rows, 0);
      const current = environments.reduce(
        (sum, [, { vars }]) => sum + rowsOf(vars) + ROWS_PER_ENVIRONMENT,
        ROWS_PER_PERSON * PEOPLE,
      );

      it('登録できる人の上限は、cost.md で見込む人数と同じにする', () => {
        expect(environments.map(([name, { vars }]) => [name, vars.ALLOWED_PEOPLE_LIMIT])).toEqual([
          ['development', '3'],
          ['production', '8'],
        ]);
        const cost = readFileSync(new URL('../../docs/cost.md', import.meta.url), 'utf8');
        expect(cost).toContain('本番 8 人・開発環境 3 人');
      });

      it('2 つの環境を合わせても、無料の枠 (10 万行) に余裕を残す', () => {
        expect(current).toBe(95_729);
        expect(current).toBeLessThanOrEqual(96_000);
      });
    });

    it('環境ごとに 1 つのバケットだけを使い、名前のほかは何も付けない', () => {
      expect(
        [top, ...environments.map(([, value]) => value)].map((value) => value.r2_buckets),
      ).toEqual([
        [{ binding: 'FILES', bucket_name: 'torisetsu-local' }],
        [{ binding: 'FILES', bucket_name: 'kurashi-daicho-dev' }],
        [{ binding: 'FILES', bucket_name: 'kurashi-daicho' }],
      ]);
    });

    it('R2 につなぐ別の機能や、知らない設定を足さない', () => {
      // 足すときは、枠を超えたときに請求されるかを docs/cost.md に書いてから、ここに足す
      const known = ['name', 'vars', 'd1_databases', 'r2_buckets', 'ratelimits'];
      const shared = [
        ...['$schema', 'main', 'compatibility_date', 'workers_dev', 'preview_urls', 'minify'],
        ...['assets', 'observability', 'triggers'],
      ];
      expect(Object.keys(top).filter((key) => ![...known, ...shared].includes(key))).toEqual([]);
      for (const [, value] of environments) {
        // send_email は、上の「メールは」で確かめる
        const allowed = [...known, 'routes', 'secrets', 'send_email'];
        expect(Object.keys(value).filter((key) => !allowed.includes(key))).toEqual([]);
      }
    });

    it('手元と CI から、本物の R2 につながない', () => {
      const read = (path: string) =>
        readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
      expect(JSON.stringify(parseJsonc(jsonc))).not.toMatch(/remote|preview_bucket|jurisdiction/i);
      for (const path of ['vitest.config.ts', 'apps/worker/vitest.config.ts']) {
        const settings = read(path).match(/remoteBindings: \w+/g);
        expect([path, settings]).toEqual([path, ['remoteBindings: false']]);
      }
      const remote = [
        ...['package.json', 'apps/worker/package.json', 'apps/web/package.json'],
        ...['playwright.config.ts', 'playwright.room.config.ts'],
        ...['.github/workflows/ci.yml', '.github/workflows/release.yml'],
      ].flatMap((path) =>
        read(path)
          .split('\n')
          .filter((line) => /--remote|--x-remote|experimental-remote|wrangler r2/.test(line)),
      );
      // デプロイの前のマイグレーションだけが、本物の D1 につなぐ
      expect(remote).toEqual([expect.stringContaining('wrangler d1 migrations apply DB --remote')]);
    });
  });

  it('製品の API は、本番では入にする', () => {
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars: Record<string, string> }>;
    };
    // 開発環境は、D1 を戻すときに切るので固定しない (docs/release.md)
    expect(['true', 'false']).toContain(env.development?.vars.LIBRARY_ENABLED);
    // 本番を入にする PR で、開発環境と同じ確かめに変える。残すと、戻す手順が CI で止まる
    expect(env.production?.vars.LIBRARY_ENABLED).toBe('true');
  });

  it('エージェントをつなぐ機能は、どちらの環境でも入にする。作る数は、知らせのメールの枠の半分まで', () => {
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars: Record<string, string> }>;
    };
    expect(Object.keys(env)).toEqual(['development', 'production']);
    expect(env.production?.vars.AGENT_ENABLED).toBe('true');
    // 1 人が 1 日に書ける回数は、道具を呼べる回数より少なくする
    expect(Object.values(env).map(({ vars }) => vars.AGENT_ACCOUNT_WRITE_DAILY_LIMIT)).toEqual([
      '200',
      '200',
    ]);
    // 運営者の上限。消す回数は分けない
    expect(
      Object.values(env).map(({ vars }) => [
        vars.AGENT_OPERATOR_CALL_DAILY_LIMIT,
        vars.AGENT_OPERATOR_WRITE_DAILY_LIMIT,
        vars.AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT,
      ]),
    ).toEqual([
      ['900', '200', '50'],
      ['2200', '1000', '700'],
    ]);
    // 運営者が使い切っても、道具を呼ぶ回数は、ほかの 1 人が上限まで使える分を残す
    const production = env.production?.vars ?? {};
    expect(
      Number(production.AGENT_CALL_DAILY_LIMIT) -
        Number(production.AGENT_OPERATOR_CALL_DAILY_LIMIT),
    ).toBeGreaterThanOrEqual(Number(production.AGENT_ACCOUNT_CALL_DAILY_LIMIT));
    expect(Number(production.AGENT_OPERATOR_SHARED_WRITE_DAILY_LIMIT)).toBeLessThan(
      Number(production.AGENT_SHARED_WRITE_DAILY_LIMIT),
    );
    expect(Object.values(env).map(({ vars }) => vars.AGENT_ACCOUNT_DELETE_DAILY_LIMIT)).toEqual([
      '20',
      '20',
    ]);
    expect(Object.values(env).map(({ vars }) => vars.MANUAL_FETCH_DAILY_LIMIT)).toEqual([
      '30',
      '200',
    ]);
    // 説明書を取りに行かない自分のドメインは、最初の区切りを除いて作る
    const parents = Object.values(env).map(({ vars }) =>
      String(vars.PASSKEY_RP_ID).split('.').slice(1),
    );
    expect(parents[0]?.length).toBeGreaterThanOrEqual(2);
    expect(parents[0]).toEqual(parents[1]);
    for (const { vars } of Object.values(env)) {
      const [made, notices] = [vars.AGENT_TOKEN_DAILY_LIMIT, vars.EMAIL_NOTICE_DAILY_LIMIT];
      expect(Number(made)).toBeLessThanOrEqual(Number(notices) / 2);
    }
  });

  it('待機リストは、どちらの環境でも入にし、1 日の数と合計を置く', () => {
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars: Record<string, string> }>;
    };
    expect(
      Object.entries(env).map(([name, { vars }]) => [
        name,
        vars.WAITLIST_ENABLED,
        vars.WAITLIST_DAILY_LIMIT,
        vars.WAITLIST_LIMIT,
      ]),
    ).toEqual([
      ['development', 'true', '5', '50'],
      ['production', 'true', '20', '200'],
    ]);
    // 運営者に見えない行は、この日数で片付ける。それまでに、見えない行だけで合計が埋まらない
    const days = WAITLIST.tidyAfter / (24 * 60 * 60_000) + 1;
    for (const { vars } of Object.values(env)) {
      expect(Number(vars.WAITLIST_DAILY_LIMIT) * days).toBeLessThan(Number(vars.WAITLIST_LIMIT));
    }
  });

  it('共有の保管庫の機能は、どちらの環境でも入にする', () => {
    const { env = {} } = withDatabaseId(jsonc, 'development', ID) as {
      env?: Record<string, { vars: Record<string, string> }>;
    };
    expect(
      Object.entries(env).map(([name, { vars }]) => [
        name,
        vars.HOUSEHOLD_ENABLED,
        vars.HOUSEHOLD_DAILY_LIMIT,
      ]),
    ).toEqual([
      ['development', 'true', '30'],
      ['production', 'true', '120'],
    ]);
  });

  it('通知は、どちらの環境でも入にする。入の環境には、鍵が要る', () => {
    const { env = {}, vars: local } = parseJsonc(jsonc) as {
      env?: Record<string, { vars: Record<string, string>; secrets: { required: string[] } }>;
      vars: Record<string, string>;
    };
    expect(
      Object.entries(env).map(([name, { vars }]) => [
        name,
        vars.REMINDER_ENABLED,
        vars.REMINDER_DAYS_DAILY_LIMIT,
        vars.PUSH_SUBSCRIPTION_DAILY_LIMIT,
        vars.PUSH_SEND_DAILY_LIMIT,
      ]),
    ).toEqual([
      ['development', 'true', '50', '10', '20'],
      ['production', 'true', '300', '30', '80'],
    ]);
    for (const { vars, secrets } of Object.values(env)) {
      expect(vars).not.toHaveProperty('VAPID_PRIVATE_KEY');
      // だれでも秘密鍵を読める、手元の組を使わない
      expect(vars.VAPID_PUBLIC_KEY).not.toBe(local.VAPID_PUBLIC_KEY);
      // 入にするときは、公開鍵を書き、秘密鍵を置いていないとデプロイが失敗するようにする
      if (vars.REMINDER_ENABLED === 'true') {
        expect(vars.VAPID_PUBLIC_KEY).toMatch(/^B[\w-]{86}$/);
        expect(secrets.required).toContain('VAPID_PRIVATE_KEY');
      }
    }
  });

  it('リマインダーは、どちらの環境でも入にし、手元だけは切にする', () => {
    const { env = {}, vars: local } = parseJsonc(jsonc) as {
      env?: Record<string, { vars: Record<string, string> }>;
      vars: Record<string, string>;
    };
    expect(local.TODO_ENABLED).toBe('false');
    expect(
      Object.entries(env).map(([name, { vars }]) => [
        name,
        vars.TODO_ENABLED,
        vars.SIGNAL_WRITE_DAILY_LIMIT,
        vars.SIGNAL_DONE_DAILY_LIMIT,
        vars.SIGNAL_SEND_DAILY_LIMIT,
      ]),
    ).toEqual([
      ['development', 'true', '50', '40', '200'],
      ['production', 'true', '300', '200', '1000'],
    ]);
  });

  it('Cron は 1 個だけで、片付けと期限の通知の 23 分と、リマインダーの 15 分ごとを並べる', () => {
    const { triggers } = parseJsonc(jsonc) as { triggers: { crons: string[] } };
    expect(triggers).toEqual({ crons: ['1,16,23,31,46 * * * *'] });
  });

  it('画面のファイルより先に Worker に渡すのは、API・MCP・/.well-known/ だけ', () => {
    const { assets } = parseJsonc(jsonc) as { assets: { run_worker_first: string[] } };
    expect(assets.run_worker_first).toEqual([
      ...['/api', '/api/*'],
      ...['/mcp', '/mcp/*'],
      '/.well-known/*',
    ]);
  });

  // 変えると、作ったパスキーがすべて使えなくなる
  it.each([
    ['development', 'kurashi-dev.kounoco.net'],
    ['production', 'kurashi.kounoco.net'],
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
