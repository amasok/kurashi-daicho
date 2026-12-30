// エージェントと画面が D1 に送る文と値が、変わっていないこと。文は許可の条件そのものなので、
// 組み立て方だけを変えたつもりで、条件や値を変えてしまうのを見つける。
// 文を変えたときは、差分を読んで意図のとおりかを確かめてから、`vitest -u` で書き直す
import { createHash } from 'node:crypto';
import { latestRound, type SignalSchedule } from '@torisetsu/domain/reminder';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { libraryDependencies } from '../src/app/dependencies/library.ts';
import { mcpDependencies } from '../src/app/dependencies/mcp.ts';
import type { AgentSession, EditAction } from '../src/contexts/agent/application/ports.ts';
import type { OpenSession } from '../src/contexts/library/application/ports.ts';
import { recordingD1, recordingEnv, type Sent } from './support/recorded.ts';

const NOW = Date.UTC(2026, 5, 15, 3, 4, 5);
const SCHEDULE: SignalSchedule = {
  ...({ repeat: 'weekly', weekdays: [1, 4], to: 'all' } as const),
  ...{ time: '07:15', from: 0, again: 1 },
};
const ROUND = latestRound(SCHEDULE, NOW) ?? 0;

beforeEach(() => {
  let made = 0;
  vi.spyOn(crypto, 'randomUUID').mockImplementation(
    () => `00000000-0000-4000-8000-${String((made += 1)).padStart(12, '0')}`,
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});

const both = [false, true] as const;

/** 文の形を決めるものの、すべての組み合わせ */
const SESSIONS = (['none', 'prices', 'all'] as const).flatMap((assetScope) =>
  both.flatMap((showsPeople) =>
    both.flatMap((isShared) =>
      both.map((isOperator): AgentSession => {
        const home = { vaultId: 'home-vault', keyVersion: 3, keyWrap: 'home-wrap' };
        const used = isShared ? { vaultId: 'shared-vault', keyVersion: 5, keyWrap: 'wrap' } : home;
        return {
          ...{ id: 'token', name: 'name', accountId: 'account', isOperator, isShared },
          ...{ ...used, home, canWrite: true, showsPeople, assetScope, previousKeys: [] },
          ...{ canAdd: true, canDelete: true },
        };
      }),
    ),
  ),
);

const noticeOf = ({ isShared }: AgentSession) =>
  isShared ? ({ kind: 'agent-edited', id: 'notice', content: 'sealed' } as const) : undefined;

type Agent = ReturnType<typeof mcpDependencies>;

/** セッションごとに違う文 */
const CALLS: Record<string, (agent: Agent, session: AgentSession) => Promise<unknown>> = {
  countCall: ({ sessions }, session) => sessions.countCall(session, NOW),
  'countCall (保管庫は確かめない)': ({ sessions }, session) =>
    sessions.countCall(session, NOW, false),
  whyClosed: ({ sessions }, session) => sessions.whyClosed(session, NOW),
  chooseVault: ({ sessions }, session) => sessions.choose(session, 'wanted', NOW),
  vaults: ({ sessions }, session) => sessions.vaults(session, NOW),
  page: ({ products }, session) => products.page(session, 17, NOW),
  find: ({ products }, session) => products.find(session, 'product', NOW),
  choose: ({ products }, session) =>
    products.choose(session, [{ ids: ['a', 'b'], recordBytes: 4096 }, { ids: ['c'] }], NOW),
  'choose (並びなし)': ({ products }, session) => products.choose(session, [], NOW),
  'reminders.page': ({ reminders }, session) => reminders!.page(session, 17, NOW),
  'reminders.find': ({ reminders }, session) => reminders!.find(session, 'reminder', NOW),
  'reminders.complete': ({ reminders }, session) =>
    reminders!.complete(session, { recordId: 'reminder', through: ROUND }, NOW),
  ...Object.fromEntries(
    [undefined, SCHEDULE].flatMap((signal) => {
      const suffix = signal ? ' (合図)' : '';
      const written = { productId: 'product', writeId: 'write', record: 'r'.repeat(101), signal };
      return [
        [
          `add${suffix}`,
          ({ adder }: Agent, session: AgentSession) =>
            adder.add({ ...session, notice: noticeOf(session) }, { ...written, compared: 23 }, NOW),
        ],
        ...(['edit', 'empty', 'delete'] satisfies EditAction[]).map(
          (action) =>
            [
              `${action}${suffix}`,
              ({ editor }: Agent, session: AgentSession) =>
                editor.write(
                  { ...session, notice: noticeOf(session) },
                  { ...written, action, baseVersion: 7, fileIds: ['file-1', 'file-2'] },
                  NOW,
                ),
            ] as const,
        ),
      ];
    }),
  ),
};

const digest = (sent: readonly Sent[]) =>
  `${sent.length} ${createHash('sha256').update(JSON.stringify(sent)).digest('hex').slice(0, 24)}`;

/** 「やった」は、許されていて、合図があるときだけ、書く文まで進む */
const answer = ([sql]: Sent) => {
  if (sql.startsWith('select CASE')) return [{ outcome: null }];
  if (!sql.startsWith('select signal.schedule')) return [];
  return [{ schedule: JSON.stringify(SCHEDULE), nextAt: 1 }];
};

// 覚えられる国と、覚えられない国
it.each(['JP', 'T1'])('エージェントが送る文と値は変わらない (%s)', async (country) => {
  const { DB, take } = recordingD1(answer);
  const place = { country, asn: 64_500, network: 'Example Network' };
  const agent = () => mcpDependencies(recordingEnv(DB), () => NOW, place);
  const sent: Record<string, string> = {};
  for (const [name, call] of Object.entries(CALLS)) {
    for (const session of SESSIONS) await call(agent(), session);
    sent[name] = digest(take());
  }
  await agent().sessions.find('lookup', NOW);
  await mcpDependencies(recordingEnv(DB, ''), () => NOW, place).sessions.find('lookup', NOW);
  sent.find = digest(take());
  await agent().sessions.noteTried('token', NOW);
  sent.noteTried = digest(take());
  await agent().uses.note('token', { reads: 1, writes: 2, deletes: 3 }, NOW);
  sent.note = digest(take());
  const notice = { id: 'notice', accountId: 'account', createdAt: NOW, expiresAt: NOW + 1 };
  await agent().uses.noteBlocked('token', { ...notice, kind: 'agent-blocked' }, NOW);
  sent.noteBlocked = digest(take());
  expect(sent).toMatchSnapshot();
});

it('画面が製品を読み書きする文と値は変わらない', async () => {
  const { DB, take } = recordingD1();
  const { products } = libraryDependencies(recordingEnv(DB), () => NOW);
  const session: OpenSession = {
    ...({ state: 'open', verifiedBy: 'passkey' } as const),
    ...{ id: 'session', tokenHash: 'hash', accountId: 'account', deviceId: null },
    ...{ emailVerifiedAt: null, expiresAt: NOW + 1 },
  };
  const key = { vaultId: 'vault', productId: 'product' };
  const sent: Record<string, string> = {};
  for (const deleted of both) {
    for (const baseVersion of [0, 7]) {
      for (const signal of [undefined, SCHEDULE]) {
        const write = { ...key, writeId: 'write', baseVersion, keyVersion: 5, deleted, signal };
        await products.put(session, { ...write, record: 'r'.repeat(101), fileIds: ['file'] }, NOW);
      }
    }
    await products.list(session, 'vault', 17, deleted, NOW);
  }
  sent['put と list'] = digest(take());
  await products.purge(session, key, 7, NOW);
  sent.purge = digest(take());
  expect(sent).toMatchSnapshot();
});
