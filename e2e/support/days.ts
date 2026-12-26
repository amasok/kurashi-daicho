import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const DAY = 24 * 60 * 60_000;

/** 作り直しの申し込みを、days 日前に申し込んだことにする。待たずに日数を進めるため */
export async function ageReset(accountId: string, days: number): Promise<void> {
  const state = process.env.E2E_STATE;
  if (!state || !/^[\w-]+$/.test(accountId)) throw new Error('テストの DB が分からない');
  const by = String(days * DAY);
  const command = `UPDATE resets SET requested_at = requested_at - ${by}, notified_at = notified_at - ${by} WHERE account_id = '${accountId}'`;
  await promisify(execFile)(
    'npx',
    ['wrangler', 'd1', 'execute', 'DB', '--local', '--persist-to', state, '--command', command],
    { cwd: 'apps/worker' },
  );
}
