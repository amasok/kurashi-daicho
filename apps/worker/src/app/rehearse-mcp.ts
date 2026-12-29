import { answerMcp } from '../contexts/agent/http/mcp.ts';

// 起動中は乱数を作れず暗号化できないので、作っておいた暗号文を開く。
// トークンも保管庫の鍵も 0 だけの 32 バイトで、だれのものでもない
const ID = '00000000-0000-4000-8000-000000000000';
const TOKEN = `trs_${'A'.repeat(43)}`;
const KEY_WRAP =
  'AVFrI7ReNdfSDIC-3dvn3S6JLTEMbhyyVLtMj9PTbHM6zgbm4EO2UGBAjhp-m9GkjclEnwkqU3bZxtVTxA';
/** 車。保証のほかに、期限 2 つ (1 つは ID が上の `ID` と同じ)、支払い 1 つ、記録 2 つが入っている */
const RECORD =
  'AVpR_X1V6J80U37UQ_0cJQFQN5KdWu7IClqekVNUpp5a9HX7IA6FEl_LJwN128nHVYU-40uGL9-95mPWcGACUWGuC5wqHO7k9kk4z6Of_GUbARRizHHRdvEuIKzCpEq5hRm-WVK3kPNGVLc_tsyWe7y8SYWRDjvE44yv0pSBvynGenGK0L_dCg-m1NdSdzExy-qnAF2mQprb6fKekdUT_0MaAB8NZqclQaHYTXpcQx_DxZFkofZ44qJr5i1WdI4nZMXRDM-LwdClPfH9YclCxTNIGA-TbhPIsxFAnJp1NjgZWlpd9dPdCQHvHNOmtDotY97bf2tcMb5oK29EqSmPRSMHgkQT1XftCPr828MDr3N4NSdNGL9bItvNVOZf5T5GDx0mzXc9V6FiHT8rShn3gK9Ab0SN8xp19aKOg4bsiJhA9ASpQ7j-RGlbuhQl7eIM5Eed7fxtM13CaGvrdVqscsTX5dInCQ3kPGOWje-eluWetvuhzVy_Vz_g4MXtiQBdZeiTYUjoHDzII1CqXouijShKsr_CZrMrBRhP1ikbs75SDfTxHCUjzWlJlA5GAy3JHT5sOB2AD65GcO8WKssFQANFD03f2tpt6mLhA8uBqL0Z6tUMBI5LnSc6p6z1kStJFUgqvnfpD-jBtH7v80-MVAXj_Ml61cuYFa-s_3VrH6M3mZjR3M8CtN90iAMBk2KsU0YD9JzZ06z9qXaB4JSZBJrjwZxBAfDwxRSrDBA04vJgcLBm3ePLQ-uBNsCIPIpIMr209Dr0CLGjKOcMUj3ZpvphIZV03uv33SNbC7K1PAaCojNa-qBMu54821jkdKHEYRUr6meoPz0u9J6JmUQLNQAVT1_E3So0hAVHNFiDdKbXRSB1bHevTwjmamSelW2lMRRLY2uQ-AR86jKHbFJ5PQCjBSm6woHwz9dLAN6MlibBZpIOhXgFuT_eaTOMtojGD6uNVSeI1VvkZ9Hn_C-gg3l2dv-Zw8peuN3h6jdf8IGL-LFud5CJu4ihereG2QpJukbFBwPbBulisd9ByK-ovEuBqSAdZd1HtjBJz4f5NQvLY1UNrGdTGy6MtiXdFU9UH_4KB09ZF1nyC1bbfQfjMG8kGUGWJUGi7iAVsSW78XmNWXs0RzAfOaC3417H0DrD5PtxoqvaXMjCJfpnFcljhdtafAJGwXyyQhh4IvAorfE0eH6faNcJ_c25LPcfRU87SZbMjPwpQKvkqTWMI4YH1PeULR0K3Jl35fw8G_ne';
/** 株。持ち分 2 つ、値段 2 つ、配当の予定 2 つと、入った額 1 つ */
const ASSET_RECORD =
  'AfhnVrp7JFD-7mVJKqlNIDfmebVPgjJ_ZP2DU0vEA90-wlHJe_FJa054lT16GSiinK6GG4u1G1sYXHfl56ovVvp77ldttyvbru5gbt8tDbAeGnno7C3ozL7w2n6JjyAv3A1s6-1ygTUvXl1g2h43wFvU3US2yYNDoZTK5_mh3tPcrj4OBNRBUq3OVhNXgC3Ah75ctaK0GOXWFjgY8Ih-yNAjqFMd0PPRiiBuPM3UKa9ELZ9s430PebGb45WLZ51kR306LIqv2raI0ypUumXzlG-NeRd-R8xWAQ0q2axNfFPyuscqZqa3qiZi_3aJ0EU6V0MKw1FE2NlAxfCbpR51g0XVzjkucCbnc_nGIoFwmq88CCoxVDPUKZxhnYfruwenLsRt6DsddU_57oUpgxHlxtO6tQ4rFTMmx6lS8PgYbKidFzNc1oZ0Lx4vSgyeAkKcjQQMuaocBLvYy3vgj4fK6pKnHTMQYPAit9lnnOhTf0QRrtoHzieyJebx84rsCIv1VjqKUhefILcNDJt__vK_lBHmukjDhEQWE5u_OFJJT1HMslro0A9NL8T5njaUYu10E5a4jBfAC2SmZgPqKilsfVxbLQz-TAHjpntI2oyL2QQpOI6ZU27TUSauQTwCN-uHoPuSoJNXbuUISVklg8TcH7Hbm4YHIaAn34EuJR0Wns1ZctepNRZ97eAyF6l-BjgZH3Iyb_fabPX41B1_Rj0EzzChcdvMY0RV-hz_S7LWHrBCKTSvOwLurgETP76aKHj5jJidYxPEtfReTqxdm1sVRdyzmWhLL04HhhwUQqPta8ArOBUFblT_SvBfqEvOliUl6QLic8qxWQ8-VVR83ahThI0ZPVxlvmuiemVAcvmXouom7XBAqYOB-cTSwmRLQOoYhy1zFaMVWcWwPolxHpe0Rgn0lut0gjKBe-ieV43FZy6K_Y3Rdp9sWF8nKX6rIoHRliI2GTHitK6ipnNGv-AvEI44TvZ6UJ2bipTuv0XveDXo14GBt_SCdayscB0czIHRN2sSGM6ORFxhV4rNX1bQnkm3D1_izpnGC-wU6MwYkCfAR2gSIqicP-n0ntlAgZSwtYDN7shE_M1OFc5Gme5qRqg3kZ1g_ZNd8GYU-k7p7FsemmB1zeeOIMrTM6atHaOhasixI16NeE-dwArqLHeX9eEyTiCVJ3-Ykz5qLa_ZOeRXcVYaW9MKtG6pN3N4vFEsUwiW3bokecncNLTrrgsWq1-hVCkzfs19z38K6tXDvFKejGFf6vdIoFajZtDgSLhQGA';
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
  ...HOME,
  home: HOME,
  isShared: false,
  canWrite: true,
  showsPeople: false,
  previousKeys: [],
  canAdd: true,
  canDelete: false,
  hasShared: false,
  reachesPeople: false,
  notice: undefined,
} as const;

/** 探すのと足すのは、架空の製品のすべてと比べる */
const CALLS = {
  find_products: { query: 'warm', expiresWithinDays: 1000 },
  add_product: {
    name: 'rehearsal',
    kind: 'car',
    warranties: [{ type: 'maker', months: 12 }],
    deadlines: [{ name: 'due', action: 'renew', dueOn: '2027-01-31' }],
    payments: [{ name: 'fee', amount: 1000, every: 12 }],
    manualUrl: 'https://example.com/a.pdf',
  },
  record_purchase: { name: 'rehearsal', price: 100, quantity: 1, createIfMissing: true },
  record_stock: { name: 'rehearsal', quantity: 1 },
  record_care: { name: 'rehearsal', task: 'rehearsal', odometer: 1000, createTask: {} },
  record_fuel: { id: ID, on: '2025-12-31', price: 5000, quantity: 30, odometer: 1000, full: true },
  // 足すものを渡すと、ID を作る所で終わり、比べるところまで進まない
  update_product: {
    ...{ id: ID, version: 1, note: 'rehearsal' },
    deadlines: [{ id: ID, months: 12 }],
    payments: [{ id: ID, name: 'rehearsal' }],
  },
  list_stale_assets: {},
  update_assets: {
    updates: [
      {
        ...{ id: ID, price: 2700.5, priceOn: '2026-01-01', payoutRatio: 40, profile: 'rehearsal' },
        dividends: [
          { amount: 50, month: 6 },
          { amount: 50, month: 12 },
        ],
      },
    ],
  },
  find_reminders: { query: 'warm' },
  add_reminder: { name: 'rehearsal', repeat: 'daily', time: '08:00' },
} as const;

/** 1 回で読む数 (AGENT_PAGE) より多い。繰り返すほど、JavaScript のエンジンが速い形に直す */
const REHEARSED_PRODUCTS = 100;
/** 資産の記録で通す道具 */
const FOR_ASSETS: readonly string[] = ['list_stale_assets', 'update_assets'];

/**
 * 架空の製品を、開いて比べるところまで通す。DB は呼ばない。足すのと直すのは、乱数を使う所で終わる
 * @param count 開く製品の数
 */
export function rehearseMcp(name: keyof typeof CALLS, count = REHEARSED_PRODUCTS) {
  const record = FOR_ASSETS.includes(name) ? ASSET_RECORD : RECORD;
  const product = { id: ID, version: 1, keyVersion: 1, change: 1, record };
  const reminder = { ...product, record: REMINDER, signal: REMINDER_SIGNAL, doneThrough: null };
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
        choose: () => Promise.resolve(undefined),
        vaults: () => Promise.resolve({ home: true, shared: [] }),
        whyClosed: () => Promise.resolve('unauthenticated'),
      },
      products: {
        page: () =>
          Promise.resolve({
            products: Array<typeof product>(count).fill(product),
            more: false,
            latest: 1,
          }),
        find: () => Promise.resolve({ ...product, deleted: false }),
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
