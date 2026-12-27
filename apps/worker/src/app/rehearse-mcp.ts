import { answerMcp } from '../contexts/agent/http/mcp.ts';
import { AGENT_PAGE } from '../contexts/library/application/limits.ts';

// 起動中は乱数を作れず暗号化できないので、作っておいた暗号文を開く。
// トークンも保管庫の鍵も 0 だけの 32 バイトで、だれのものでもない
const ID = '00000000-0000-4000-8000-000000000000';
const TOKEN = `trs_${'A'.repeat(43)}`;
const KEY_WRAP =
  'AVFrI7ReNdfSDIC-3dvn3S6JLTEMbhyyVLtMj9PTbHM6zgbm4EO2UGBAjhp-m9GkjclEnwkqU3bZxtVTxA';
const RECORD =
  'AZ4zk1dIRL0cLVOYW6LfyPME1D78V4emCse5HI_jIZtgBsyJh7JDrwf1444pPTMmt_LJbjRKH_5qvyxkeIiAgXxhcf8pzpQq7NfZFkdX-6D0-g-iuO-21Z4rG8S5pvKcTteSCdFyQsvx3QTj2mS64yxiXBQQ_i_kbGRAe_az8QnKw0rGO_4xubJwVxXmVDfTeR9iV6OPtrTifaACeDLLK6EfYwiiOwQfbWCapvCRb8tmV48sVMP1GHx5O4RfKn-jpK07RozY4BNJ';

export const REHEARSED_SESSION = {
  id: ID,
  name: '',
  accountId: ID,
  vaultId: ID,
  keyVersion: 1,
  keyWrap: KEY_WRAP,
  canAdd: true,
  canDelete: false,
} as const;

/** 探すのと足すのは、架空の製品のすべてと比べる */
const CALLS = {
  find_products: { query: 'warm', expiresWithinDays: 1000 },
  add_product: {
    name: 'rehearsal',
    warranties: [{ type: 'maker', months: 12 }],
    manualUrl: 'https://example.com/a.pdf',
  },
  update_product: { id: ID, version: 1, note: 'rehearsal' },
} as const;

/**
 * 架空の製品を、開いて比べるところまで通す。DB は呼ばない。足すのと直すのは、乱数を使う所で終わる
 * @param count 1 回で読む数と同じだけ繰り返すと、JavaScript のエンジンが速い形に直し終わる
 */
export function rehearseMcp(name: keyof typeof CALLS, count = AGENT_PAGE.products) {
  const product = { id: ID, version: 1, keyVersion: 1, change: 1, record: RECORD };
  const headers: Record<string, string> = {
    Authorization: `Bearer ${TOKEN}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  const params = { name, arguments: CALLS[name] };
  return answerMcp(
    {
      sessions: {
        find: () => Promise.resolve(REHEARSED_SESSION),
        countCall: () => Promise.resolve('counted'),
      },
      products: {
        page: () =>
          Promise.resolve({
            products: Array<typeof product>(count).fill(product),
            more: false,
            latest: 1,
          }),
        find: () => Promise.resolve(product),
      },
      adder: { add: () => Promise.resolve('done') },
      editor: { write: () => Promise.resolve('done') },
      manuals: { check: () => Promise.resolve('unreachable') },
      now: () => Date.UTC(2026, 0, 1),
      version: 'rehearsal',
      reportError: () => undefined,
    },
    {
      header: (name) => headers[name],
      body: () =>
        Promise.resolve(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params })),
    },
  );
}
