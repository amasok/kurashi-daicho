// 通知の文を、乗っ取られたサーバーの答えと、壊れた push-view で攻める。中身は架空のもの
import type { CurrentSignalsResponse } from '@torisetsu/contract/reminder';
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import type { CalendarDate, Product } from '@torisetsu/domain/library';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeNotice, type NoticePorts, type OpenDevice } from '../src/app/push/compose.ts';
import type { ProductState } from '../src/contexts/library/application/ports.ts';
import { recordVault, sealRecord } from '../src/contexts/library/application/records.ts';
import type { PushView } from '../src/contexts/reminder/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';

const NOW = Date.parse('2026-12-28T12:00:00+09:00');
const TODAY = '2026-12-28';
const MINE = 'vault-mine';

const base: Product = {
  ...{ format: 1, name: '植木に水をやる', warranties: [], documents: [], editedAt: 1 },
};
const todo: Product = {
  ...base,
  kind: 'todo',
  schedule: { repeat: 'daily', time: '07:15', from: 0, again: 1, to: 'all' },
};
const car: Product = {
  ...base,
  name: 'あおぞら号',
  deadlines: [
    { id: 'd', name: '車検', action: 'renew', dueOn: '2027-01-04' as CalendarDate, notice: [7] },
  ],
};

let vault: OpenedVault;
const copies = new Map<string, ProductState>();
beforeAll(async () => {
  vault = {
    id: MINE,
    keyVersion: 1,
    key: await importVaultKey(generateVaultKey()),
  };
  const sealing = await recordVault(vault);
  for (const [id, product] of [
    ['water', todo],
    ['car', car],
  ] as const) {
    const sealed = await sealRecord(sealing, id, 1, product);
    copies.set(id, { id, change: 1, changedAt: 1, deletedAt: null, ...sealed });
  }
});

const view = (fields: Record<string, unknown> = {}) =>
  ({
    ...{ accountId: 'hanako', enabled: true, done: {}, unsent: {}, muted: [] },
    ...fields,
  }) as PushView;
let device: OpenDevice;
beforeEach(() => {
  device = { accountId: 'hanako', deviceId: 'phone', view: view(), vaults: [vault] };
});

const copy = vi.fn<NoticePorts['copy']>((_account, vaultId, id) =>
  Promise.resolve(vaultId === MINE ? (copies.get(id) ?? null) : null),
);
const answerOf = (
  ids: readonly string[],
  fields: Partial<CurrentSignalsResponse> = {},
): CurrentSignalsResponse => ({
  ...{ enabled: true, accountId: 'hanako', deadlines: false },
  vaults: [{ id: MINE, signals: ids.map((id) => ({ id, version: 1 })) }],
  ...fields,
});
const compose = (answer: CurrentSignalsResponse) =>
  composeNotice({
    device: () => Promise.resolve(device),
    ask: () => Promise.resolve(answer),
    copy,
    now: () => NOW,
  });

describe('乗っ取られたサーバーの答え', () => {
  it('とても多い合図でも、開くのは 3 つで、残りは数だけ', async () => {
    copy.mockClear();
    const ids = ['water', ...Array.from({ length: 50_000 }, (_, each) => `none-${String(each)}`)];
    const found = await compose(answerOf(ids));
    expect(found).toEqual({ title: '植木に水をやる', body: 'ほか 50000 件' });
    expect(copy).toHaveBeenCalledTimes(3);
  });

  it.each(['__proto__', 'constructor', 'toString', 'water car', ' water', 'water '])(
    'ID %j では、決まった文しか出ない',
    async (id) => {
      device = { ...device, view: view({ deadlines: {} }) };
      await expect(compose(answerOf([id]))).resolves.toEqual({
        title: 'リマインダーがあります',
        body: '',
      });
    },
  );

  it.each(['__proto__', 'constructor', `${MINE} car`])(
    '保管庫の ID が %j でも、控えを開かない',
    async (id) => {
      copy.mockClear();
      const found = await compose(
        answerOf([], { vaults: [{ id, signals: [{ id: 'water', version: 1 }] }] }),
      );
      expect(found).toEqual({ title: 'リマインダーがあります', body: '' });
      expect(copy).not.toHaveBeenCalled();
    },
  );

  it('リマインダーの合図に製品の ID を、期限の並びにリマインダーを置いても、文にしない', async () => {
    await expect(compose(answerOf(['car']))).resolves.toEqual({
      title: 'リマインダーがあります',
      body: '',
    });
    device = { ...device, view: view({ deadlines: { [TODAY]: [`${MINE} water`] } }) };
    await expect(compose(answerOf([], { deadlines: true }))).resolves.toEqual({
      title: '期限の近いものがあります',
      body: '',
    });
  });
});

describe('壊れた push-view', () => {
  it.each<[string, Record<string, unknown>]>([
    ['done がない', { done: undefined }],
    ['unsent がない', { unsent: undefined }],
    ['muted が null', { muted: null }],
    ['deadlines が配列', { deadlines: [`${MINE} car`] }],
    ['deadlines が null', { deadlines: null }],
    ['deadlines が文字列', { deadlines: '秘密' }],
    ['その日が数', { deadlines: { [TODAY]: 5 } }],
    ['その日が文字列', { deadlines: { [TODAY]: `${MINE} car` } }],
    ['その日が物', { deadlines: { [TODAY]: { length: 9 } } }],
    ['その日に空白のないキー', { deadlines: { [TODAY]: ['', ' ', 'car', MINE] } }],
  ])('失敗するか、決まった文だけになる: %s', async (_name, fields) => {
    device = { ...device, view: view(fields) };
    // 例外なら、push.js が決まった文にする
    const found = await compose(answerOf([], { deadlines: true })).catch(() => null);
    expect([undefined, '期限の近いものがあります']).toContain(found?.title);
    expect(found?.body ?? '').toBe('');
  });
});
