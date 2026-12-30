import type { AgentPermissions } from '@torisetsu/domain/agent';

// 道具の性質を 1 つの表に置く。名前と、だれに見せるかと、起動のときの予行 (`app/rehearse-mcp.ts`) と、テストの一覧は、
// ここから作る。道具を足すときは、ここと `tools.ts` に書く。片方を忘れると、型エラーになる

/** 予行の記録に付ける ID。`app/rehearse-mcp.ts` の、作っておいた暗号文と同じもの */
export const REHEARSED_ID = '00000000-0000-4000-8000-000000000000';
const REHEARSED_LOT = '000000000001';

/** 起動のときに 1 回通す呼び出し。何をするものかは `app/rehearse-mcp.ts` */
export interface Rehearsal {
  readonly args: object;
  /** 保管庫のすべてを開いて比べる道を通す道具。架空の製品をたくさん開く。なければ 1 つ */
  readonly opensMany?: true;
}

export interface ToolFacts {
  /** 何も変えないか、足すか直すか、消すか */
  readonly effect: 'read' | 'write' | 'delete';
  /** 要る許可。閲覧 (必ず付く) だけで使えるなら、ない */
  readonly needs?: keyof AgentPermissions;
  /** 共有の保管庫を使えるトークンにだけ見せる */
  readonly needsShared?: true;
  /** リマインダーが入のときにだけ見せる */
  readonly needsReminders?: true;
  /**
   * 資産との関わり。`none` は、資産をないものとして扱う。`some` は、ほかの種類と一緒に扱う。`only` は、資産だけを扱う。
   * `prices` も資産だけで、「値段の更新だけ」の範囲でも使える
   */
  readonly assets: 'none' | 'some' | 'only' | 'prices';
  /** 予行の呼び出し。予行しないなら、そのわけ */
  readonly rehearsal: Rehearsal | { readonly skipped: string };
}

/** 道具の一覧に並ぶ順 */
export const TOOL_TABLE = {
  list_vaults: {
    ...{ effect: 'read', needsShared: true, assets: 'none' },
    rehearsal: { args: {} },
  },
  find_products: {
    ...{ effect: 'read', assets: 'some' },
    rehearsal: { args: { query: 'warm', expiresWithinDays: 1000 }, opensMany: true },
  },
  get_product: {
    ...{ effect: 'read', assets: 'some' },
    rehearsal: { args: { id: REHEARSED_ID } },
  },
  add_product: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'some' },
    rehearsal: {
      args: {
        name: 'rehearsal',
        kind: 'car',
        warranties: [{ type: 'maker', months: 12 }],
        deadlines: [{ name: 'due', action: 'renew', dueOn: '2027-01-31' }],
        payments: [{ name: 'fee', amount: 1000, every: 12 }],
        manualUrl: 'https://example.com/a.pdf',
      },
      opensMany: true,
    },
  },
  // 開いて比べる所は `add_product` で通してあるので、ほかは 1 つでよい
  record_purchase: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'none' },
    rehearsal: { args: { name: 'rehearsal', price: 100, quantity: 1, createIfMissing: true } },
  },
  record_stock: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'none' },
    rehearsal: { args: { name: 'rehearsal', quantity: 1 } },
  },
  record_care: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'none' },
    rehearsal: { args: { name: 'rehearsal', task: 'rehearsal', odometer: 1000, createTask: {} } },
  },
  record_fuel: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'none' },
    rehearsal: {
      args: {
        ...{ id: REHEARSED_ID, on: '2025-12-31', price: 5000 },
        ...{ quantity: 30, odometer: 1000, full: true },
      },
    },
  },
  record_trade: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'only' },
    rehearsal: {
      args: {
        ...{ id: REHEARSED_ID, kind: 'buy', on: '2025-12-31' },
        ...{ quantity: 10, price: 2700.5, lotId: REHEARSED_LOT },
      },
    },
  },
  record_stock_split: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'only' },
    rehearsal: { args: { id: REHEARSED_ID, on: '2025-12-30', from: 1, to: 2, checked: true } },
  },
  set_fund_plan: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'only' },
    rehearsal: {
      args: {
        ...{ id: REHEARSED_ID, lotId: REHEARSED_LOT, pastChecked: true },
        monthly: { amount: 12_345, day: 5 },
        reinvest: { day: 20, months: [6, 12] },
      },
    },
  },
  update_product: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'some' },
    // 足すものを渡すと、ID を作る所で終わり、比べるところまで進まない
    rehearsal: {
      args: {
        ...{ id: REHEARSED_ID, version: 1, note: 'rehearsal' },
        deadlines: [{ id: REHEARSED_ID, months: 12 }],
        payments: [{ id: REHEARSED_ID, name: 'rehearsal' }],
      },
    },
  },
  delete_product: {
    ...{ effect: 'delete', needs: 'canDelete', assets: 'some' },
    rehearsal: { args: { id: REHEARSED_ID, version: 1, name: 'warm-up' } },
  },
  list_stale_assets: {
    // 書けないものを返しても更新できないので、読むだけでも「追加」の許可が要る
    ...{ effect: 'read', needs: 'canAdd', assets: 'prices' },
    rehearsal: { args: {}, opensMany: true },
  },
  update_assets: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'prices' },
    rehearsal: {
      args: {
        updates: [
          {
            ...{ id: REHEARSED_ID, price: 2700.5, priceOn: '2026-01-01' },
            ...{ payoutRatio: 40, profile: 'rehearsal' },
            dividends: [
              { amount: 50, month: 6 },
              { amount: 50, month: 12 },
            ],
            dates: [
              { on: '2025-11-10', price: 2600 },
              { on: '2025-12-10', price: 2600 },
              { on: '2025-12-22', price: 2600, distribution: 50 },
            ],
          },
        ],
      },
    },
  },
  update_prices: {
    ...{ effect: 'write', needs: 'canAdd', assets: 'prices' },
    rehearsal: {
      args: { prices: [{ id: REHEARSED_ID, price: 2701.5, priceOn: '2026-01-01' }] },
    },
  },
  find_reminders: {
    ...{ effect: 'read', needsReminders: true, assets: 'none' },
    // 回の計算は、ほかの道具では通らない
    rehearsal: { args: { query: 'warm' }, opensMany: true },
  },
  add_reminder: {
    ...{ effect: 'write', needs: 'canAdd', needsReminders: true, assets: 'none' },
    rehearsal: { args: { name: 'rehearsal', repeat: 'daily', time: '08:00' } },
  },
  update_reminder: {
    ...{ effect: 'write', needs: 'canAdd', needsReminders: true, assets: 'none' },
    rehearsal: { args: { id: REHEARSED_ID, version: 1, name: 'rehearsal' } },
  },
  complete_reminder: {
    ...{ effect: 'write', needs: 'canAdd', needsReminders: true, assets: 'none' },
    rehearsal: { args: { id: REHEARSED_ID, round: '2026-01-01T07:15' } },
  },
} as const satisfies Readonly<Record<string, ToolFacts>>;

export type ToolName = keyof typeof TOOL_TABLE;
export const TOOL_NAMES = Object.keys(TOOL_TABLE) as readonly ToolName[];
export const factsOf = (name: ToolName): ToolFacts => TOOL_TABLE[name];

/** 起動のときに通す道具と、その呼び出し */
export const REHEARSALS = TOOL_NAMES.flatMap((name) => {
  const { rehearsal } = factsOf(name);
  return 'args' in rehearsal ? [{ name, ...rehearsal }] : [];
});
