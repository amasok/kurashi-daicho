// 前に公開した版の画面とエージェントが送る形を、これからも受け付けること (docs/release.md)。
// 画面を開いたままの端末と、道具の説明を覚えているエージェントは、しばらく前の形で送ってくる。
// ここの JSON は、項目を足したり形を変えたりしても直さない。通らなくなったら、本体のほうを直す。値は架空のもの
import { describe, expect, it } from 'vitest';
import * as agent from './agent/index.ts';
import * as household from './household/index.ts';
import * as identity from './identity/index.ts';
import * as library from './library/index.ts';
import * as mcp from './mcp/index.ts';
import * as reminder from './reminder/index.ts';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const KEY = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE';
const SIGNATURE = `${'AQEB'.repeat(21)}AQ`;
const WRAP = `AVFr${'AQEB'.repeat(19)}AQ`;
const PUBLIC_KEY = `BAEB${'AQEB'.repeat(20)}AQE`;
const SEALED = `AVFr${'AQEB'.repeat(12)}`;

const device = { id: A, publicKey: PUBLIC_KEY, label: 'iphone' };
const keyPair = { publicKey: PUBLIC_KEY, wrap: WRAP };
const versioned = { version: 1, content: SEALED };
const event = { id: A, content: SEALED };
const keyedEvent = { ...event, keyVersion: 1 };

describe('画面が送るもの', () => {
  it.each([
    [
      '登録する',
      identity.registerRequestSchema,
      {
        registrationId: A,
        email: 'hanako@example.com',
        accountId: B,
        authKey: KEY,
        recoveryKeyWrap: WRAP,
        vault: { id: A, keyWrap: WRAP },
        device,
      },
    ],
    [
      '端末の鍵で開く',
      identity.unlockWithDeviceRequestSchema,
      { deviceId: A, challenge: KEY, signature: SIGNATURE },
    ],
    ['復旧キーで開く', identity.unlockWithAuthKeyRequestSchema, { authKey: KEY, device: null }],
    [
      '端末の様子を聞く',
      identity.deviceStatusRequestSchema,
      { accountId: A, deviceId: B, challenge: KEY, signature: SIGNATURE },
    ],
    [
      '製品を書く',
      library.putProductRequestSchema,
      {
        generation: 1,
        writeId: A,
        baseVersion: 3,
        keyVersion: 1,
        record: SEALED,
        fileIds: [B],
        deleted: false,
      },
    ],
    [
      'リマインダーを書く',
      library.putProductRequestSchema,
      {
        generation: 1,
        writeId: A,
        baseVersion: 0,
        keyVersion: 1,
        record: SEALED,
        fileIds: [],
        deleted: false,
        signal: {
          repeat: 'monthly',
          time: '08:00',
          from: 1_767_225_600_000,
          again: 2,
          to: [A],
          day: 31,
        },
      },
    ],
    ['一覧を受け取る', library.listProductsQuerySchema, { after: '12' }],
    [
      '製品を移す',
      library.moveProductRequestSchema,
      {
        generation: 1,
        version: 2,
        to: { vaultId: A, productId: B, keyVersion: 1, record: SEALED },
        event: null,
      },
    ],
    ['ファイルを登録する', library.registerFileRequestSchema, { id: A, bytes: 4_194_404 }],
    [
      'エージェントをつなぐ',
      agent.createAgentTokenRequestSchema,
      {
        id: A,
        name: SEALED,
        vaultId: B,
        keyVersion: 1,
        canAdd: true,
        canDelete: false,
        authKey: KEY,
        lookup: KEY,
        keyWrap: WRAP,
      },
    ],
    ['エージェントを止める', agent.changeAgentTokenRequestSchema, { change: 'pause' }],
    [
      '保管庫を作る',
      household.createHouseholdRequestSchema,
      {
        authKey: KEY,
        id: A,
        keyWrap: WRAP,
        keyPair,
        name: SEALED,
        memberName: SEALED,
        notes: SEALED,
      },
    ],
    [
      '参加を申し込む',
      household.requestToJoinRequestSchema,
      { authKey: KEY, lookup: KEY, keyPair, content: SEALED, notes: versioned },
    ],
    [
      '参加を認める',
      household.approveRequestSchema,
      {
        authKey: KEY,
        keyVersion: 1,
        request: SEALED,
        keyWrap: WRAP,
        memberName: versioned,
        notes: versioned,
        event,
      },
    ],
    [
      '人を外す',
      household.removeMembersRequestSchema,
      {
        authKey: KEY,
        keyVersion: 1,
        nextKeyVersion: 2,
        keyWrap: WRAP,
        previousKey: WRAP,
        name: versioned,
        memberName: versioned,
        notes: versioned,
        members: [],
        removed: [{ accountId: B, event }],
      },
    ],
    ['抜ける', household.leaveRequestSchema, { event: keyedEvent }],
    ['招待を断る', household.cancelDirectInviteRequestSchema, {}],
    [
      '通知を受ける',
      reminder.putSubscriptionRequestSchema,
      { endpoint: 'https://fcm.googleapis.com/fcm/send/made-up', mutedVaultIds: [A] },
    ],
    [
      '知らせる日を送る',
      reminder.putReminderDaysRequestSchema,
      { generation: 1, change: 12, days: ['2026-01-05', '2026-02-05'] },
    ],
  ])('%s', (_, schema, request) => {
    expect(schema.safeParse(request).error).toBeUndefined();
  });
});

describe('エージェントが送るもの', () => {
  it.each([
    ['list_vaults', mcp.listVaultsArgumentsSchema, {}],
    [
      'find_products',
      mcp.findProductsArgumentsSchema,
      { query: '架空 掃除機', kind: 'product', expiresWithinDays: 30, cursor: 'abc' },
    ],
    ['get_product', mcp.getProductArgumentsSchema, { id: A }],
    [
      'add_product (製品)',
      mcp.addProductArgumentsSchema,
      {
        name: '架空の掃除機',
        nickname: 'そうじき',
        maker: '架空電機',
        model: 'KD-100',
        place: '居間',
        purchasedOn: '2026-01-05',
        price: 29_800,
        note: 'フィルターは月に 1 回洗う',
        siteUrl: 'https://example.com/kd-100',
        warranties: [
          { type: 'maker', months: 12 },
          { type: 'extended', startsOn: '2026-01-05', endsOn: '2031-01-04' },
        ],
        links: [{ type: 'manual', name: '説明書', url: 'https://example.com/kd-100.html' }],
        manualUrl: 'https://example.com/kd-100.pdf',
        notDuplicateOf: [B],
      },
    ],
    [
      'add_product (契約)',
      mcp.addProductArgumentsSchema,
      {
        kind: 'contract',
        name: '架空の動画',
        deadlines: [{ name: '更新', action: 'renew', dueOn: '2027-01-31', months: 12 }],
        payments: [{ name: '月額', amount: 980, every: 1, startsOn: '2026-01-05' }],
        cancellation: { web: true, url: 'https://example.com/cancel', phone: '0120-000-000' },
      },
    ],
    [
      'add_product (資産)',
      mcp.addProductArgumentsSchema,
      {
        kind: 'asset',
        name: '架空の株',
        asset: { type: 'stock-jp', currency: 'jpy', code: '0000', payoutRatio: 35 },
        lots: [{ holder: '花子', account: '架空証券', quantity: 100, cost: 1200.5 }],
        dividends: [{ amount: 20, month: 6 }],
      },
    ],
    [
      'record_purchase',
      mcp.recordPurchaseArgumentsSchema,
      { name: '架空の洗剤', price: 398, quantity: 2, unit: '個', createIfMissing: true },
    ],
    ['record_stock', mcp.recordStockArgumentsSchema, { id: A, quantity: 1 }],
    [
      'record_care',
      mcp.recordCareArgumentsSchema,
      {
        name: '架空の車',
        task: 'オイル交換',
        on: '2026-01-05',
        price: 5000,
        odometer: 12_000,
        createTask: { every: 6, unit: 'month', distance: 5000 },
      },
    ],
    [
      'record_fuel',
      mcp.recordFuelArgumentsSchema,
      { id: A, on: '2026-01-05', price: 5000, quantity: 30.5, odometer: 12_000, full: true },
    ],
    [
      'record_trade',
      mcp.recordTradeArgumentsSchema,
      { id: A, kind: 'buy', on: '2026-01-05', quantity: 10, price: 1200.5, account: '架空証券' },
    ],
    [
      'update_product (製品)',
      mcp.updateProductArgumentsSchema,
      {
        id: A,
        version: 3,
        name: '架空の掃除機 2',
        place: null,
        warranties: [{ id: B, months: 24 }],
        removeWarrantyIds: [A],
      },
    ],
    [
      'update_product (契約)',
      mcp.updateProductArgumentsSchema,
      {
        id: A,
        version: 3,
        payments: [
          { id: B, amount: 1080, startsOn: '2026-04-01' },
          { name: '追加分', amount: 300, every: 1 },
        ],
        history: [{ id: B, on: '2026-01-01', amount: 980 }],
        renew: { deadlineId: B, dueOn: '2027-01-31', amount: 11_760 },
      },
    ],
    [
      'delete_product',
      mcp.deleteProductArgumentsSchema,
      { id: A, version: 3, name: '架空の掃除機' },
    ],
    ['list_stale_assets', mcp.listStaleAssetsArgumentsSchema, {}],
    [
      'update_assets',
      mcp.updateAssetsArgumentsSchema,
      { updates: [{ id: A, price: 1300.5, priceOn: '2026-01-05', payoutRatio: 40 }] },
    ],
    [
      'update_prices',
      mcp.updatePricesArgumentsSchema,
      { prices: [{ id: A, price: 1300.5, priceOn: '2026-01-05' }] },
    ],
    ['find_reminders', mcp.findRemindersArgumentsSchema, { query: '薬' }],
    [
      'add_reminder',
      mcp.addReminderArgumentsSchema,
      { name: '架空の薬', repeat: 'weekly', time: '08:00', weekdays: [1, 4] },
    ],
    ['update_reminder', mcp.updateReminderArgumentsSchema, { id: A, version: 2, time: '08:15' }],
    [
      'complete_reminder',
      mcp.completeReminderArgumentsSchema,
      { id: A, round: '2026-01-05T08:00' },
    ],
  ])('%s', (_, schema, given) => {
    expect(schema.safeParse(given).error?.issues).toBeUndefined();
  });

  it('要求の外側', () => {
    const params = { name: 'find_products', arguments: { query: '架空' } };
    const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params };
    expect(mcp.rpcMessageSchema.safeParse(message).success).toBe(true);
    expect(mcp.callToolParamsSchema.parse(params)).toEqual(params);
  });
});
