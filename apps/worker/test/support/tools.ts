// 道具の一覧。名前と性質は `src/contexts/agent/http/tool-table.ts` の表から取り、テストに手で並べない。
// 表の中身が正しいことは `mcp-tool-table.test.ts` で、手で書いた見本と比べる
import {
  factsOf,
  TOOL_NAMES,
  type ToolFacts,
  type ToolName,
} from '../../src/contexts/agent/http/tool-table.ts';

export const toolsWhere = (is: (facts: ToolFacts) => boolean): ToolName[] =>
  TOOL_NAMES.filter((name) => is(factsOf(name)));

/** リマインダーを切り、共有の保管庫を使えないトークンに見える道具 */
export const toolsShownTo = ({ canAdd = true, canDelete = false }): ToolName[] =>
  toolsWhere(
    ({ needs, needsShared, needsReminders }) =>
      !needsShared && !needsReminders && (needs === undefined || { canAdd, canDelete }[needs]),
  );
