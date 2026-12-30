// 道具の表 (`tool-table.ts`) が、決めたとおりであること。ほかのテストは表から一覧を作るので、許可を書き間違えても
// 気づけない。ここだけは、手で書いた見本と比べる
import { describe, expect, it } from 'vitest';
import { rehearseMcp } from '../src/app/rehearse-mcp.ts';
import {
  factsOf,
  REHEARSALS,
  TOOL_NAMES,
  type ToolFacts,
  type ToolName,
} from '../src/contexts/agent/http/tool-table.ts';
import { toolsFor } from '../src/contexts/agent/http/tools.ts';

/** 名前・すること・要るもの・資産との関わり。一覧に並ぶ順 */
const EXPECTED: readonly (readonly [string, ToolFacts['effect'], string, ToolFacts['assets']])[] = [
  ['list_vaults', 'read', 'shared', 'none'],
  ['find_products', 'read', '', 'some'],
  ['get_product', 'read', '', 'some'],
  ['add_product', 'write', 'canAdd', 'some'],
  ['record_purchase', 'write', 'canAdd', 'none'],
  ['record_stock', 'write', 'canAdd', 'none'],
  ['record_care', 'write', 'canAdd', 'none'],
  ['record_fuel', 'write', 'canAdd', 'none'],
  ['record_trade', 'write', 'canAdd', 'only'],
  ['record_stock_split', 'write', 'canAdd', 'only'],
  ['set_fund_plan', 'write', 'canAdd', 'only'],
  ['update_product', 'write', 'canAdd', 'some'],
  ['delete_product', 'delete', 'canDelete', 'some'],
  ['list_stale_assets', 'read', 'canAdd', 'prices'],
  ['update_assets', 'write', 'canAdd', 'prices'],
  ['update_prices', 'write', 'canAdd', 'prices'],
  ['find_reminders', 'read', 'reminders', 'none'],
  ['add_reminder', 'write', 'canAdd reminders', 'none'],
  ['update_reminder', 'write', 'canAdd reminders', 'none'],
  ['complete_reminder', 'write', 'canAdd reminders', 'none'],
];

describe('道具の表', () => {
  it('並ぶ順・許可・資産との関わりが、決めたとおり', () => {
    const rows = TOOL_NAMES.map((name) => {
      const { effect, needs, needsShared, needsReminders, assets } = factsOf(name);
      const all = [needs, needsShared && 'shared', needsReminders && 'reminders'];
      return [name, effect, all.filter(Boolean).join(' '), assets];
    });
    expect(rows).toEqual(EXPECTED);
  });

  it('変える道具には、どれも許可が要る', () => {
    const open = TOOL_NAMES.map(factsOf).filter(({ effect, needs }) =>
      effect === 'delete' ? needs !== 'canDelete' : effect === 'write' && needs !== 'canAdd',
    );
    expect(open).toEqual([]);
  });

  it('エージェントに伝える印 (readOnlyHint と destructiveHint) が、表と食い違わない', () => {
    const holder = { canAdd: true, canDelete: true, hasShared: true, reachesPeople: false };
    const tools = toolsFor(holder, { reminders: {} as never });
    expect(tools.map(({ name }) => name)).toEqual(TOOL_NAMES);
    for (const { name, annotations } of tools) {
      const { effect } = factsOf(name);
      expect([name, annotations.readOnlyHint]).toEqual([name, effect === 'read']);
      if (effect === 'read') expect([name, annotations.destructiveHint]).toEqual([name, false]);
      if (effect === 'delete') expect([name, annotations.destructiveHint]).toEqual([name, true]);
    }
  });
});

/** 予行が、狙った所まで進んだことを確かめる文。道具を足すと、ここに書くまで型エラーになる */
const REACHED: Readonly<Record<ToolName, RegExp>> = {
  list_vaults: /"canDelete":false/,
  find_products: /warm-up.*nextDeadline/,
  get_product: /warm-up.*expiresOn/,
  // 書くものは、起動中に作れない乱数の手前まで通る。ここでは乱数を作れるので、最後まで進む
  add_product: /"added":true/,
  record_purchase: /"recorded":true/,
  // 架空の製品は車なので、探し終わる所まで
  record_stock: /この名前の消耗品は/,
  record_care: /"recorded":false/,
  record_fuel: /"recorded":true/,
  record_trade: /"recorded":true/,
  record_stock_split: /"recorded":true/,
  set_fund_plan: /"set":true/,
  update_product: /"updated":true/,
  delete_product: /"deleted":true/,
  list_stale_assets: /2700\.5.*2025-12-22/,
  update_assets: /"updated":true(?!.*ignoredDates)/,
  update_prices: /"written":1/,
  find_reminders: /2026-01-05T07:15/,
  add_reminder: /"added":true/,
  update_reminder: /"updated":true/,
  complete_reminder: /"completed":true/,
};

describe('起動のときの予行', () => {
  it('どの道具も、予行するか、しないわけを書いてある', () => {
    const skipped = TOOL_NAMES.filter((name) => {
      const { rehearsal } = factsOf(name);
      return 'skipped' in rehearsal && rehearsal.skipped.trim() !== '';
    });
    expect([...REHEARSALS.map(({ name }) => name), ...skipped].sort()).toEqual(
      [...TOOL_NAMES].sort(),
    );
  });

  it.each(REHEARSALS)('$name は、架空の製品で、狙った所まで通る', async (rehearsal) => {
    const answer = await rehearseMcp(rehearsal);
    expect(answer).toMatchObject({ status: 200, body: { result: { content: [{}] } } });
    const { body } = answer as {
      body: { result: { content: { text: string }[]; isError?: true } };
    };
    expect(body.result.isError).toBeUndefined();
    expect(body.result.content[0]?.text).toMatch(REACHED[rehearsal.name]);
  });
});
