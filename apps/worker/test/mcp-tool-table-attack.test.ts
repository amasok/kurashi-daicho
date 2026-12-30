// 道具の表を、壊しにいくテスト。見える道具の組み合わせ・ない名前での呼び出し・予行で足した許可が残らないこと
import { describe, expect, it } from 'vitest';
import { REHEARSED_SESSION, rehearseMcp } from '../src/app/rehearse-mcp.ts';
import { REHEARSALS } from '../src/contexts/agent/http/tool-table.ts';
import { toolNamed, toolsFor } from '../src/contexts/agent/http/tools.ts';
import { Agent, connect, rpc, setUp } from './support/mcp.ts';

/** 前の版の一覧を、手で写したもの。表からは作らない */
const ALL: readonly (readonly [string, ...('add' | 'delete' | 'shared' | 'reminders')[]])[] = [
  ['list_vaults', 'shared'],
  ['find_products'],
  ['get_product'],
  ['add_product', 'add'],
  ['record_purchase', 'add'],
  ['record_stock', 'add'],
  ['record_care', 'add'],
  ['record_fuel', 'add'],
  ['record_trade', 'add'],
  ['record_stock_split', 'add'],
  ['set_fund_plan', 'add'],
  ['update_product', 'add'],
  ['delete_product', 'delete'],
  ['list_stale_assets', 'add'],
  ['update_assets', 'add'],
  ['update_prices', 'add'],
  ['find_reminders', 'reminders'],
  ['add_reminder', 'add', 'reminders'],
  ['update_reminder', 'add', 'reminders'],
  ['complete_reminder', 'add', 'reminders'],
];

const BITS = [false, true];
const COMBINATIONS = BITS.flatMap((add) =>
  BITS.flatMap((remove) =>
    BITS.flatMap((shared) => BITS.map((reminders) => ({ add, delete: remove, shared, reminders }))),
  ),
);
const UNKNOWN = [
  ...['', ' ', 'toString', '__proto__', 'constructor', 'hasOwnProperty', 'valueOf'],
  ...['prototype', 'LIST_VAULTS', 'find_products ', 'find_products\u0000', '0', 'length'],
];

describe('見える道具と、呼べる道具', () => {
  it.each(COMBINATIONS)('%o', (has) => {
    const holder = {
      ...{ canAdd: has.add, canDelete: has.delete, hasShared: has.shared },
      reachesPeople: false,
    };
    const switches = { reminders: has.reminders ? ({} as never) : null };
    const expected = ALL.filter(([, ...needs]) => needs.every((need) => has[need])).map(
      ([name]) => name,
    );
    expect(toolsFor(holder, switches).map(({ name }) => name)).toEqual(expected);
    const callable = ALL.map(([name]) => name).filter((name) => toolNamed(name, holder, switches));
    expect(callable).toEqual(expected);
    expect(UNKNOWN.filter((name) => toolNamed(name, holder, switches))).toEqual([]);
  });
});

describe('呼び出しの断り方', () => {
  it('ない名前と、許可のない道具は、同じ断り方。予行を通したあとも変わらない', async () => {
    const { server, browser, account } = await setUp();
    const made = await connect(browser, account, { canAdd: false, canDelete: false });
    const agent = new Agent(server, made.text);
    const list = async () => {
      const response = await agent.send(rpc('tools/list'));
      const { result } = await response.json<{ result: { tools: { name: string }[] } }>();
      return result.tools.map(({ name }) => name);
    };
    const call = async (name: string) => {
      const response = await agent.send(rpc('tools/call', { name, arguments: {} }));
      return [response.status, await response.json()];
    };
    const seen = await list();
    expect(seen).not.toContain('delete_product');
    expect(seen).not.toContain('list_vaults');

    // 予行で足した許可は、もとの値に残らない
    for (const rehearsal of REHEARSALS) {
      await rehearseMcp(rehearsal);
      expect(REHEARSED_SESSION).toMatchObject({ canDelete: false, hasShared: false });
    }
    expect(await list()).toEqual(seen);
    const refused = await call('no_such_tool');
    expect(refused).toEqual([200, expect.objectContaining({ error: expect.anything() as object })]);
    for (const name of [...UNKNOWN, 'delete_product', 'list_vaults', 'add_product']) {
      expect([name, await call(name)]).toEqual([name, refused]);
    }
  });
});
