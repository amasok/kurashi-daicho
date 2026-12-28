import { sql } from 'drizzle-orm';
import type { AgentEdit, Refusal } from '../application/ports.ts';
import type { AgentAccess, AgentWriter } from './product-adder.ts';
import { productWriter, type RecordSignals } from './product-store.ts';

/**
 * エージェントが、いまある製品を直すか、「消したもの」に移す。書く文は画面と同じ
 * @param accessOf すること (許可) ごとの、だれが書けるかの条件
 * @param writesPerDay アプリ全体で、1 日に製品を書ける回数。画面からの分と合わせて数える
 */
export function productEditor<Writer extends AgentWriter>(
  d1: D1Database,
  accessOf: (action: AgentEdit['action']) => AgentAccess<Writer>,
  writesPerDay: number,
  signals: RecordSignals,
) {
  return {
    async write(
      writer: Writer,
      { action, ...edit }: AgentEdit,
      now: number,
    ): Promise<'done' | Refusal | 'account-daily-limit' | 'files-refused'> {
      const { vaultId, keyVersion } = writer;
      // 版 0 は「新しく足す」になる。足す道の、似たものの確かめを通らないので、ここでは受けない
      if (edit.baseVersion < 1) return 'version-conflict';
      const access = accessOf(action);
      const live = sql`EXISTS (SELECT 1 FROM products WHERE vault_id = ${vaultId} AND id = ${edit.productId} AND deleted_at IS NULL)`;
      const put = productWriter<Writer, 'version-conflict' | 'account-daily-limit'>(
        d1,
        {
          ...access,
          checks: () => [
            // 「消したもの」は、直せず、もう一度消すこともできない
            ['version-conflict', live],
            ['account-daily-limit', access.withinLimit(writer, now)],
          ],
        },
        writesPerDay,
        signals,
      );
      const result = await put(
        writer,
        { ...edit, vaultId, keyVersion, deleted: action === 'delete' },
        now,
      );
      if (typeof result === 'object') return 'files-refused';
      // 合図は渡していない
      if (result === 'too-many-reminders') throw new Error('unexpected refusal');
      return result;
    },
  };
}
