import type { AgentAssetScope } from '@torisetsu/domain/agent';
import { type SQL, sql } from 'drizzle-orm';
import { agentTokens } from './schema.ts';

// 資産を見せる範囲の条件 (docs/stage-4.md の「資産を見せる範囲」)。どれも `agent_tokens` の行を見る。
// 資産かどうかは暗号文を開くまで分からないので、ここでは、範囲がまだその広さあるかだけを確かめる

const { assetScope } = agentTokens;

/** いまの範囲。まだ選んでいなければ、見せない */
export const currentAssetScope: SQL<AgentAssetScope> = sql`coalesce(${assetScope}, 'none')`;

/** いまの範囲が、`scope` と同じか、それより広いか */
export function reachesAssets(scope: AgentAssetScope): SQL {
  switch (scope) {
    case 'none':
      return sql`1`;
    case 'prices':
      return sql`${currentAssetScope} IN ('prices', 'all')`;
    case 'all':
      return sql`${currentAssetScope} = 'all'`;
  }
}
