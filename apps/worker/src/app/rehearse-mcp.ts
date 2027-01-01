import { answerMcp } from '../contexts/agent/http/mcp.ts';
import { factsOf, type REHEARSALS, REHEARSED_ID as ID } from '../contexts/agent/http/tool-table.ts';

// 起動中は乱数を作れず暗号化できないので、作っておいた暗号文を開く。
// トークンも保管庫の鍵も 0 だけの 32 バイトで、だれのものでもない
const TOKEN = `trs_${'A'.repeat(43)}`;
const KEY_WRAP =
  'AVFrI7ReNdfSDIC-3dvn3S6JLTEMbhyyVLtMj9PTbHM6zgbm4EO2UGBAjhp-m9GkjclEnwkqU3bZxtVTxA';
/** 車。保証のほかに、期限 2 つ (1 つは ID が上の `ID` と同じ)、支払い 1 つ、記録 2 つが入っている */
const RECORD =
  'AVpR_X1V6J80U37UQ_0cJQFQN5KdWu7IClqekVNUpp5a9HX7IA6FEl_LJwN128nHVYU-40uGL9-95mPWcGACUWGuC5wqHO7k9kk4z6Of_GUbARRizHHRdvEuIKzCpEq5hRm-WVK3kPNGVLc_tsyWe7y8SYWRDjvE44yv0pSBvynGenGK0L_dCg-m1NdSdzExy-qnAF2mQprb6fKekdUT_0MaAB8NZqclQaHYTXpcQx_DxZFkofZ44qJr5i1WdI4nZMXRDM-LwdClPfH9YclCxTNIGA-TbhPIsxFAnJp1NjgZWlpd9dPdCQHvHNOmtDotY97bf2tcMb5oK29EqSmPRSMHgkQT1XftCPr828MDr3N4NSdNGL9bItvNVOZf5T5GDx0mzXc9V6FiHT8rShn3gK9Ab0SN8xp19aKOg4bsiJhA9ASpQ7j-RGlbuhQl7eIM5Eed7fxtM13CaGvrdVqscsTX5dInCQ3kPGOWje-eluWetvuhzVy_Vz_g4MXtiQBdZeiTYUjoHDzII1CqXouijShKsr_CZrMrBRhP1ikbs75SDfTxHCUjzWlJlA5GAy3JHT5sOB2AD65GcO8WKssFQANFD03f2tpt6mLhA8uBqL0Z6tUMBI5LnSc6p6z1kStJFUgqvnfpD-jBtH7v80-MVAXj_Ml61cuYFa-s_3VrH6M3mZjR3M8CtN90iAMBk2KsU0YD9JzZ06z9qXaB4JSZBJrjwZxBAfDwxRSrDBA04vJgcLBm3ePLQ-uBNsCIPIpIMr209Dr0CLGjKOcMUj3ZpvphIZV03uv33SNbC7K1PAaCojNa-qBMu54821jkdKHEYRUr6meoPz0u9J6JmUQLNQAVT1_E3So0hAVHNFiDdKbXRSB1bHevTwjmamSelW2lMRRLY2uQ-AR86jKHbFJ5PQCjBSm6woHwz9dLAN6MlibBZpIOhXgFuT_eaTOMtojGD6uNVSeI1VvkZ9Hn_C-gg3l2dv-Zw8peuN3h6jdf8IGL-LFud5CJu4ihereG2QpJukbFBwPbBulisd9ByK-ovEuBqSAdZd1HtjBJz4f5NQvLY1UNrGdTGy6MtiXdFU9UH_4KB09ZF1nyC1bbfQfjMG8kGUGWJUGi7iAVsSW78XmNWXs0RzAfOaC3417H0DrD5PtxoqvaXMjCJfpnFcljhdtafAJGwXyyQhh4IvAorfE0eH6faNcJ_c25LPcfRU87SZbMjPwpQKvkqTWMI4YH1PeULR0K3Jl35fw8G_ne';
/** 投資信託。持ち分 2 つ (1 つは積立と再投資をする)、売買 2 つと、まとめた合計 1 つ、値段 2 つ、配当の予定 2 つと、入った額 1 つ */
const ASSET_RECORD =
  'AYc4lCAyj7GSU2c3UcpsooiyyY7VWTa_dB8D09QpIz5Lgki3pLLKuXbYM-6gH-1HNEGe5USuXbipegiy8qnaAgqUIpbfofpwW4DV48PPovlMRI_jWq-Ia6sxnNO_jfDvf-3snS6Dc67xcsvAgCDBXZzTfaexK-aqrTPqn7V7DuKNHv0Ws_01z-n3ya2smD-AS33bfKfWXPS1e79mNfj7RXbTRp3ARgDu0llariK_NPZaE0Xwhc8LQdzIqZP5Cyu-Zp5PCaNU-79iPVzPpX9BNA9YGWHOSRPzGNtHrBpJ_RPZcryi2LveyKT7oq5RP432azoerksORiMNgd2B2_PR-fDWSIvFzVtYow8v2lkd8tA8tYu1nccDrlSeJz4BVSeXQnCjb3ELJ0iHwIXNARdKB2gg3e-pSnZFHpEk7wscxyWObQShOimITfctmY8PXXLulvGlqp5tknV1-8CWA656uHs0myrrY5j1p7sRLSehdJwsZtYt4EzqTiRRAgILb2KYvIgR1FvgWsx5lUDs_maMjLFFMSDwdTu8d0kGPOPO0NRy1_MUt4CX2fNkMqcKjBhTC0cHq1s4thlE8kJECAs_hvbo8yQpIYAQKy02B8Moh9rXYQLust8ha1pM-79ZZB9TPJfZXkvtPDOhQ3u2Q2AoM1Tuu78PPJ58LqVSB0Ud361bUr51rfc37zpzAkfte2o8EXHGMbW6Mfb6CU8D6EGM6em_2KaoJGqI0MTfYIftK3plvJKKvwGiuOSza8JNasJtLb7c6bdtAbm_jKMSu3NNayRX1BeV517EaSCFBCdf5AuV_vHgkrnQUawK7npGsrOr7Rg5WuUwXh28t9qKP-Sov6VodSmA6-0z4sRSgRtYQsqDxC2u0Pbxz3vDcfB6Q7Z6QVdcxRjXYDTsXqipcsHJbApogAWJseOgcOPJs0-htsLGk_us_XuJKsStnynLn_P6e4tARWETVGTWp16rNmdp4HtwmJqEuNjDo4T1cTFSoc3bedESKuxkzznFrfwpe5OfCtD5k_KQ-EpIF6oYl-2Z76gPdnq6nWRzveSXi1s00QBjk-OGDmYFH96_bY21KuE5pszhm92GbzBABXpNzK-8enBgMo7DIL9Q4M5UQVu83NN7Pb8j9g7_wqG0RktS4P4zJ-uXwsz2ncgZCjYfGuXuiMEckMgt7_IX3cRKNgzOcPWPiIF8X2ojDY6h1-kEjtADWY5RVc6mXGlZd39OcXsfeMMTK3GYnismM0mDi5IJoVkU4OwjwMyJ5wzUcoqllyIL1LlU5I9MPbDZx0IYZM5Xxl7cbKigI0foaEMUlFcwo6rPQ_w8KGI4h3BF9CAMDV8Vgr7SIdH3eyoVTcGpRsSFvYbCLLgb8khzL-UlNEeBsuixPbn5mQp5ExC5qLzA2YMEaa7rwq05BmAGhgMhsmu4VvmwOjdPSM6YRlxTkBvUIq9F6xkOcRfMp8wZTyy7ZRAx5_4TQw8V7HJ70etBJyN_YLaxxOstBypvWi4OGzs-vydizWnto-1PYjN3Crs7pOaos_2X0UeFlmhWV-9bosQTbV8vmKHVthzkFvFexeaNtYdGBbDEuPP6o5So3RpnKSj6i4aayH5lyq-yTZ1RfAFKGlJTbXiPZcD3U9ETPw_JTS7nUtejFGckhMeTd8CswI8C341DaxC5igG3NheakdJlD1VSBioX9NNRKeYXe0jt4nj6TxF71XGW-NSbf9Vt4lrQ3gVDj4qdHZiFHJdlVFhLNZYpx5yuL6d-F0pF1tlJsXN-0KhvFwlmDTHSsPTDIXqfC9js-bWp5Op09lpMoDkreaVhXr6IFW3J4XEbRSml1bRZkWVifw5oBSU2JG6MVsWPdDDhQ6G65PXExo7cRhiRdZpP6nF4Pax5ha866x09Zeyz-r3sYuHvutSxy5Bq12l5OVUAUPsFft0ErrJQSt0-VZJCwg_4LYlUfJ5Cm-c';
/** 上の鍵の、2026 年の 1 つ目の値段の記録。銘柄 2 つ (1 つは上の `ID`) に、値段 2 つずつ */
const SHEET_ID = '375043b6-4b5a-4107-8e9a-43e540cb28bb';
const SHEET =
  'AUBKlMC8EWx4aTutLuiO0Z3SClhXn20vQx4ryjjL1mP24wU35G4Iw6lHMG9A0-AxGZVj70C1NsLff068C5PXrI5zOmDXLbfkt_bWZuZSQTykBFPehcLOQJU0LCjzI1guPgcsvbNsWB3xPn98IboNzy_cQFTy50qr32US_cPrm6i3sq1d6fQZnUpiD3lm1OPDIf3C6ffflzUBWlPlaIiJ_Ycu975200oxRyvouAVbL9fbx9_TaITAVPQ_ZIE7amh32uYlvpWFK3iYGeB8Y_X6vFoKvew44Lm3f-_Xk1WB2lYTE3rm5kcoeZyogWkV-yZP9SGhch5jINZRgNXcQz565Veq72CGs4Zy1wjvGUM1kq3FIRPNpqo1v-bNjCxILojFHwhI5_cFIX-3f8sjVwQBA9imYKCuEJ3pyStH5whsYMYYoLoyOQP8tBxCLHWpDMd2yQOsGw1wmZXd7XyrrEBrPbZJpWCWuf9uUUjsMTHESe7PGF3g_hK6O4_fEhKXJwxxAJ9KBYjM86GgDh3f2YPbMH1z0XHfPhQwwFOGNudj5lTNIuXDfzVDxj2j5ZG-H8jk-yXrB2P-MptKALLi3xkGOZbnFxyTaWE4eJs';
/** リマインダー。毎週のもの */
const REMINDER =
  'ARkoW-riTMqU7WthhYc0zpCN2rC_LJtYHXZt7xjreRvjotCSYtZ_bec0CyVCRLrKqlweke6liQ83ExwPcZnQ5xGsV81OaiNmWU7dWMqJam2TK-VtHUeRG946Q6MQfVuDMxv0WkVmiccjzbwuwugYUecyXknXnt86CbJXU4JxvD3zL9wacJP99E685QVunuqVd7hKykBVhsWOsy1wT2tdxxPp3Mpo-H_yrGkAWXT-K0obUBBTdLKj8xmUgBSpLwmB0LyWqgx9GF6iT32AZd0XTrHFDVbh5VfVig';

/** 上の記録の合図 */
const REMINDER_SIGNAL = JSON.stringify({
  ...{ repeat: 'weekly', time: '07:15', from: 0, again: 1, to: 'all', weekdays: [1, 4] },
});

const HOME = { vaultId: ID, keyVersion: 1, keyWrap: KEY_WRAP } as const;
export const REHEARSED_SESSION = {
  id: ID,
  name: '',
  accountId: ID,
  isOperator: false,
  ...HOME,
  home: HOME,
  isShared: false,
  canWrite: true,
  showsPeople: false,
  assetScope: 'all',
  previousKeys: [],
  canAdd: true,
  canDelete: false,
  held: null,
  hasShared: false,
  reachesPeople: false,
  notice: undefined,
} as const;

/**
 * 繰り返すと、JavaScript のエンジンが速い形に直す。多くしても、起動が延びるだけで、1 回目の要求は軽くならない。
 * 1 つまで減らすと、1 回目が重くなる (docs/architecture.md の「起動の CPU 時間」)
 */
const REHEARSED_PRODUCTS = 30;

/**
 * 架空の製品を、開いて比べるところまで通す。DB は呼ばない。足すのと直すのは、乱数を使う所で終わる
 */
export function rehearseMcp({
  name,
  args,
  opensMany,
}: (typeof REHEARSALS)[number]): ReturnType<typeof answerMcp> {
  const { assets, needs, needsShared = false } = factsOf(name);
  const count = opensMany ? REHEARSED_PRODUCTS : 1;
  const record = assets === 'only' || assets === 'prices' ? ASSET_RECORD : RECORD;
  // 道具ごとに、要る許可だけを足す
  const session = {
    ...REHEARSED_SESSION,
    canDelete: needs === 'canDelete',
    hasShared: needsShared,
  };
  const product = { id: ID, version: 1, keyVersion: 1, change: 1, record };
  const reminder = { ...product, record: REMINDER, signal: REMINDER_SIGNAL, doneThrough: null };
  const headers: Record<string, string> = {
    Authorization: `Bearer ${TOKEN}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  const params = { name, arguments: args };
  return answerMcp(
    {
      sessions: {
        find: () => Promise.resolve(session),
        noteTried: () => Promise.resolve(),
        countCall: () => Promise.resolve('counted'),
        choose: () => Promise.resolve(undefined),
        vaults: () => Promise.resolve({ home: true, shared: [] }),
        whyClosed: () => Promise.resolve('unauthenticated'),
      },
      uses: { note: () => Promise.resolve(), noteBlocked: () => Promise.resolve(false) },
      products: {
        page: () =>
          Promise.resolve({
            products: Array<typeof product>(count).fill(product),
            more: false,
            latest: 1,
          }),
        find: () => Promise.resolve({ ...product, deleted: false }),
        choose: (_, lists) =>
          Promise.resolve({
            lists: lists.map(({ ids }) =>
              [{ ...product, id: SHEET_ID, record: SHEET }, product]
                .filter(({ id }) => ids.includes(id))
                .map((row) => ({ ...row, deleted: false })),
            ),
            latest: 1,
          }),
      },
      adder: { add: () => Promise.resolve('done') },
      editor: { write: () => Promise.resolve('done') },
      reminders: {
        page: () =>
          Promise.resolve({
            products: Array<typeof reminder>(count).fill(reminder),
            more: false,
            latest: 1,
          }),
        find: () => Promise.resolve({ ...reminder, deleted: false }),
        complete: () => Promise.resolve('done'),
      },
      manuals: { check: () => Promise.resolve('unreachable') },
      rates: { on: () => Promise.resolve([]) },
      now: () => Date.UTC(2026, 0, 1),
      version: 'rehearsal',
      reportError: () => undefined,
      later: () => undefined,
      announce: () => undefined,
    },
    {
      header: (name) => headers[name],
      body: () =>
        Promise.resolve(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params })),
    },
  );
}
