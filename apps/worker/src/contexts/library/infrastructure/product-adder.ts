import { type SQL, sql } from 'drizzle-orm';
import type { AddRefusal, AgentWrite } from '../application/ports.ts';
import { latestChange } from './conditions.ts';
import { productWriter, type RecordSignals, type WriteAccess } from './product-store.ts';

export interface AgentWriter {
  readonly accountId: string;
  readonly vaultId: string;
  readonly keyVersion: number;
}

/** だれが書けるかの条件と、その人の 1 日の回数。agent と vault の表を使うので、app/ が渡す */
export interface AgentAccess<Writer> extends Pick<
  WriteAccess<Writer>,
  'open' | 'writable' | 'vaultOpenable' | 'vaultWritable'
> {
  readonly withinLimit: (writer: Writer, now: number) => SQL;
  readonly count: NonNullable<WriteAccess<Writer>['count']>;
}

/**
 * エージェントが製品を足す。書く文は画面と同じで、だれが書けるかの条件だけを、セッションの代わりに
 * `access` が決める
 * @param writesPerDay アプリ全体で、1 日に製品を書ける回数。画面からの分と合わせて数える
 */
export function productAdder<Writer extends AgentWriter>(
  d1: D1Database,
  access: AgentAccess<Writer>,
  writesPerDay: number,
  signals: RecordSignals,
) {
  return {
    async add(
      writer: Writer,
      { compared, ...write }: AgentWrite,
      now: number,
    ): Promise<'done' | AddRefusal> {
      const { vaultId, keyVersion } = writer;
      const put = productWriter<Writer, 'vault-changed' | 'account-daily-limit'>(
        d1,
        {
          ...access,
          checks: () => [
            ['account-daily-limit', access.withinLimit(writer, now)],
            // 似たものがないと確かめた後に、何か足されていないか
            ['vault-changed', sql`${latestChange(vaultId)} = ${compared}`],
          ],
        },
        writesPerDay,
        signals,
      );
      const result = await put(
        writer,
        { ...write, vaultId, keyVersion, baseVersion: 0, deleted: false, fileIds: [] },
        now,
      );
      // ファイルも合図も渡していないので、そのせいで断られることはない
      if (typeof result === 'object' || result === 'too-many-reminders') {
        throw new Error('unexpected refusal');
      }
      return result;
    },
  };
}
