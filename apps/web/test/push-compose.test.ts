// 通知を受けたときに、端末の控えから文を作るところ。暗号は本物で、サーバーと端末の DB は偽物。中身は架空のもの
import type { CurrentSignalsResponse } from '@torisetsu/contract/reminder';
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import type { CalendarDate, Product, Schedule } from '@torisetsu/domain/library';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeNotice, type NoticePorts, type OpenDevice } from '../src/app/push/compose.ts';
import type { ProductState } from '../src/contexts/library/application/ports.ts';
import {
  recordVault,
  type RecordVault,
  sealRecord,
} from '../src/contexts/library/application/records.ts';
import type { PushView } from '../src/contexts/reminder/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';

const NOW = Date.parse('2026-12-28T12:00:00+09:00');
const TODAY = '2026-12-28';
const ROUND = Date.parse('2026-12-28T07:15:00+09:00');
const [MINE, SHARED, OTHER] = ['vault-mine', 'vault-shared', 'vault-other'];

const schedule = (fields: object = {}): Schedule => ({
  repeat: 'daily',
  time: '07:15',
  from: 0,
  again: 1,
  to: 'all',
  ...fields,
});
const base: Product = {
  ...{ format: 1, name: '植木に水をやる', warranties: [], documents: [], editedAt: 1 },
};
const todo = (name: string, fields: object = {}): Product => ({
  ...base,
  ...{ name, kind: 'todo', schedule: schedule() },
  ...fields,
});
const car = (fields: object = {}): Product => ({
  ...base,
  name: 'あおぞら号',
  deadlines: [
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: '車検',
      action: 'renew',
      dueOn: '2027-01-04' as CalendarDate,
      notice: [7],
    },
  ],
  ...fields,
});

const vaults = new Map<string, { opened: OpenedVault; sealing: RecordVault }>();
beforeAll(async () => {
  for (const id of [MINE, SHARED, OTHER]) {
    const opened = {
      id,
      keyVersion: 1,
      key: await importVaultKey(generateVaultKey()),
    } as OpenedVault;
    vaults.set(id, { opened, sealing: await recordVault(opened) });
  }
});
const vaultOf = (id: string) => {
  const found = vaults.get(id);
  if (!found) throw new Error(id);
  return found;
};

let device: OpenDevice;
let copies: Map<string, ProductState>;
let answer: CurrentSignalsResponse;
const copy = vi.fn<NoticePorts['copy']>((account, vault, id) =>
  Promise.resolve(account === 'hanako' ? (copies.get(`${vault} ${id}`) ?? null) : null),
);
const ask = vi.fn<NoticePorts['ask']>(() => Promise.resolve(answer));
const compose = (ports: Partial<NoticePorts> = {}) =>
  composeNotice({ device: () => Promise.resolve(device), ask, copy, now: () => NOW, ...ports });

const view = (fields: Partial<PushView> = {}): PushView => ({
  ...{ accountId: 'hanako', enabled: true, done: {}, unsent: {}, muted: [] },
  ...fields,
});
/** 控えを置く */
async function put(vault: string, id: string, product: Product, fields: object = {}) {
  const sealed = await sealRecord(vaultOf(vault).sealing, id, 1, product);
  copies.set(`${vault} ${id}`, {
    ...{ id, change: 1, changedAt: 1, deletedAt: null, ...sealed },
    ...fields,
  });
}
/** サーバーが、いま知らせていると答える */
const ring = (vault: string, ...ids: string[]) => {
  answer = {
    ...answer,
    vaults: answer.vaults.map((one) =>
      one.id === vault ? { id: vault, signals: ids.map((id) => ({ id, version: 1 })) } : one,
    ),
  };
};
const dueToday = (...keys: string[]) => {
  answer = { ...answer, deadlines: true };
  device = { ...device, view: view({ ...device.view, deadlines: { [TODAY]: keys } }) };
};

const HIDDEN = { title: 'リマインダーがあります', body: '' };
const NEAR = { title: '期限の近いものがあります', body: '' };

beforeEach(() => {
  device = {
    ...{ accountId: 'hanako', deviceId: 'phone', view: view() },
    vaults: [vaultOf(MINE).opened, vaultOf(SHARED).opened],
  };
  copies = new Map();
  answer = {
    ...{ enabled: true, accountId: 'hanako', deadlines: false },
    vaults: [MINE, SHARED].map((id) => ({ id, signals: [] })),
  };
  copy.mockClear();
  ask.mockClear();
});

describe('リマインダー', () => {
  it('控えから文を出し、3 つまで並べて、残りは数だけにする', async () => {
    await put(MINE, 'a', todo('植木に水をやる'));
    ring(MINE, 'a');
    await expect(compose()).resolves.toEqual({ title: '植木に水をやる', body: '' });
    for (const id of ['b', 'c', 'd', 'e']) await put(SHARED, id, todo(`用事 ${id}`));
    ring(SHARED, 'b', 'c', 'd', 'e');
    copy.mockClear();
    await expect(compose()).resolves.toEqual({
      title: '植木に水をやる',
      body: '用事 b\n用事 c\nほか 2 件',
    });
    expect(copy).toHaveBeenCalledTimes(3);
  });

  it('1 行にし、向きを変える文字を除く', async () => {
    await put(MINE, 'a', todo('一\n二\u202e三🌱'));
    ring(MINE, 'a');
    await expect(compose()).resolves.toEqual({ title: '一 二 三🌱', body: '' });
  });

  it.each<[string, () => Promise<void>]>([
    ['控えがない', () => Promise.resolve()],
    ['版が古い', () => put(MINE, 'a', todo('秘密'), { version: 2 })],
    [
      '別の記録の中身',
      async () => {
        await put(MINE, 'b', todo('秘密'));
        const found = copies.get(`${MINE} b`);
        if (found) copies.set(`${MINE} a`, { ...found, id: 'a' });
      },
    ],
    ['消した', () => put(MINE, 'a', todo('秘密'), { deletedAt: 5 })],
    ['中に、消した日がある', () => put(MINE, 'a', todo('秘密', { deletedAt: 5 }))],
    [
      '文を出さない',
      () => put(MINE, 'a', todo('秘密', { schedule: schedule({ hidesText: true }) })),
    ],
    ['製品', () => put(MINE, 'a', { ...base, name: '秘密' })],
    ['種類だけが違う', () => put(MINE, 'a', todo('秘密', { kind: 'contract' }))],
    ['ほかの人あて', () => put(MINE, 'a', todo('秘密', { schedule: schedule({ to: ['taro'] }) }))],
    [
      '知らない繰り返し',
      () => put(MINE, 'a', todo('秘密', { schedule: schedule({ repeat: 'hourly' }) })),
    ],
    [
      'まだ時刻が来ていない',
      () => put(MINE, 'a', todo('秘密', { schedule: schedule({ from: NOW }) })),
    ],
  ])('文を出せなければ、あることだけを伝える: %s', async (_name, prepare) => {
    await prepare();
    ring(MINE, 'a');
    await expect(compose()).resolves.toEqual(HIDDEN);
  });

  it.each(['done', 'unsent'] as const)('この端末で済ませた回は出さない: %s', async (kind) => {
    await put(MINE, 'a', todo('水やり'));
    await put(MINE, 'b', todo('ごみ出し'));
    ring(MINE, 'a');
    const done = (round: number) => {
      device = { ...device, view: view({ [kind]: { [`${MINE} a`]: round } }) };
    };
    done(ROUND - 24 * 60 * 60_000);
    await expect(compose()).resolves.toMatchObject({ title: '水やり' });
    done(ROUND);
    await expect(compose()).resolves.toBeNull();
    ring(MINE, 'a', 'b');
    await expect(compose()).resolves.toEqual({ title: 'ごみ出し', body: '' });
  });

  it('押して送っていないものは、4 つ目からも数えない', async () => {
    const ids = ['a', 'b', 'c', 'd'];
    for (const id of ids) await put(MINE, id, todo(`用事 ${id}`));
    ring(MINE, ...ids);
    const unsent = (...done: string[]) => {
      const rounds = Object.fromEntries(done.map((id) => [`${MINE} ${id}`, ROUND]));
      device = { ...device, view: view({ unsent: rounds }) };
    };
    unsent(...ids);
    await expect(compose()).resolves.toBeNull();
    unsent('a');
    await expect(compose()).resolves.toEqual({ title: '用事 b', body: '用事 c\n用事 d' });
  });

  it('切った保管庫のものは数えない。切ったかが分からなければ、文を出さない', async () => {
    await put(SHARED, 'a', todo('秘密'));
    ring(SHARED, 'a');
    device = { ...device, view: view({ muted: [SHARED] }) };
    await expect(compose()).resolves.toBeNull();
    const { muted: _muted, ...before } = view();
    expect(_muted).toEqual([]);
    for (const found of [before, null]) {
      device = { ...device, view: found };
      await expect(compose()).resolves.toEqual(HIDDEN);
    }
    expect(copy).not.toHaveBeenCalled();
  });

  it('鍵のない保管庫を返されても、控えを開かない', async () => {
    await put(OTHER, 'a', todo('秘密'));
    answer = { ...answer, vaults: [{ id: OTHER, signals: [{ id: 'a', version: 1 }] }] };
    await expect(compose()).resolves.toEqual(HIDDEN);
    expect(copy).not.toHaveBeenCalled();
  });

  it('1 つを読めなくても、ほかの文は出す', async () => {
    await put(MINE, 'b', todo('ごみ出し'));
    ring(MINE, 'a', 'b');
    copy.mockRejectedValueOnce(new Error('読めない'));
    await expect(compose()).resolves.toEqual({ title: 'ごみ出し', body: 'ほか 1 件' });
  });
});

describe('決まった文にするとき', () => {
  beforeEach(async () => {
    await put(MINE, 'a', todo('秘密'));
    ring(MINE, 'a');
  });

  it('鍵を使えなければ、サーバーにも聞かない', async () => {
    await expect(compose({ device: () => Promise.resolve(null) })).resolves.toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it('別のアカウントの答えか、機能が切なら、控えを開かない', async () => {
    for (const change of [{ accountId: 'taro' }, { enabled: false }]) {
      const before = answer;
      answer = { ...answer, ...change };
      await expect(compose()).resolves.toBeNull();
      answer = before;
    }
    expect(copy).not.toHaveBeenCalled();
  });

  it('文を作る間に、ログアウトしたか、人が替わったら、使わない', async () => {
    const [mine, taro] = [device, { ...device, accountId: 'taro' }];
    for (const after of [null, taro, { ...device, deviceId: 'next' }]) {
      const found = vi.fn<NoticePorts['device']>().mockResolvedValueOnce(mine);
      await expect(compose({ device: found.mockResolvedValue(after) })).resolves.toBeNull();
    }
  });

  it('文を作る間に、保管庫を切ったら、使わない', async () => {
    const found = vi.fn<NoticePorts['device']>().mockResolvedValueOnce(device);
    found.mockResolvedValue({ ...device, view: view({ muted: [MINE] }) });
    await expect(compose({ device: found })).resolves.toBeNull();
  });

  it('知らせることが何もなければ、決まった文にする', async () => {
    ring(MINE);
    await expect(compose()).resolves.toBeNull();
  });
});

describe('期限', () => {
  it('期限の通知の日は、リマインダーの下に必ず足す', async () => {
    answer = { ...answer, deadlines: true };
    await expect(compose()).resolves.toEqual(NEAR);
    await put(MINE, 'a', todo('水やり'));
    ring(MINE, 'a');
    const body = '期限の近いものもあります';
    await expect(compose()).resolves.toEqual({ title: '水やり', body });
    copies.clear();
    await expect(compose()).resolves.toEqual({ ...HIDDEN, body });
  });

  it('名前を出す端末では、何の期限かを出す', async () => {
    await put(MINE, 'car', car());
    dueToday(`${MINE} car`);
    const title = 'あおぞら号の車検の期限が近づいています';
    await expect(compose()).resolves.toEqual({ title, body: '' });
    await put(MINE, 'a', todo('水やり'));
    ring(MINE, 'a');
    await expect(compose()).resolves.toEqual({ title: '水やり', body: title });
  });

  it('長い名前は、100 文字で切る', async () => {
    await put(
      MINE,
      'car',
      car({ deadlines: [{ ...car().deadlines?.[0], name: '🌱'.repeat(300) }] }),
    );
    dueToday(`${MINE} car`);
    expect((await compose())?.title).toMatch(/^あおぞら号の🌱{99}…の期限が近づいています$/u);
  });

  it('開けない保管庫の ID が先にあっても、開けるものの名前を出す', async () => {
    await put(MINE, 'car', car());
    dueToday('vault-gone 1', 'vault-gone 2', 'vault-gone 3', `${MINE} car`);
    await expect(compose()).resolves.toEqual({
      title: 'あおぞら号の車検の期限が近づいています',
      body: '',
    });
  });

  it('一部だけ開けたか、4 つ以上あれば、ほかにもあると伝える', async () => {
    const more = '期限の近いものが、ほかにもあります';
    await put(MINE, 'car', car());
    dueToday(`${MINE} car`, `${MINE} none`);
    await expect(compose()).resolves.toMatchObject({ body: more });
    const ids = ['1', '2', '3', '4'];
    for (const id of ids) await put(MINE, id, car({ name: `車${id}` }));
    dueToday(...ids.map((id) => `${MINE} ${id}`));
    copy.mockClear();
    const { title, body } = (await compose()) ?? {};
    expect([title, body?.split('\n')]).toEqual([
      '車1の車検の期限が近づいています',
      ['車2の車検の期限が近づいています', '車3の車検の期限が近づいています', more],
    ]);
    expect(copy).toHaveBeenCalledTimes(3);
  });

  it.each<[string, () => Promise<void> | void]>([
    [
      '切った保管庫',
      () => {
        device = { ...device, view: view({ ...device.view, muted: [SHARED] }) };
      },
    ],
    [
      '外した保管庫 (サーバーが返さない)',
      () => {
        answer = { ...answer, vaults: [{ id: MINE, signals: [] }] };
      },
    ],
    [
      '外した保管庫 (鍵がない)',
      () => {
        device = { ...device, vaults: [vaultOf(MINE).opened] };
      },
    ],
    [
      '今日ではなくなった',
      () => put(SHARED, 'car', car({ deadlines: [{ ...car().deadlines?.[0], notice: [30] }] })),
    ],
    ['手放した', () => put(SHARED, 'car', car({ disposedOn: '2026-12-01' }))],
    ['消した', () => put(SHARED, 'car', car(), { deletedAt: 5 })],
  ])('名前を出さない: %s', async (_name, change) => {
    await put(SHARED, 'car', car());
    dueToday(`${SHARED} car`);
    await expect(compose()).resolves.toMatchObject({
      title: expect.stringContaining('車検') as string,
    });
    await change();
    await expect(compose()).resolves.toEqual(NEAR);
  });

  it('期限の通知の日でなければ、並びにあっても出さない', async () => {
    await put(MINE, 'car', car());
    dueToday(`${MINE} car`);
    answer = { ...answer, deadlines: false };
    await expect(compose()).resolves.toBeNull();
  });
});

describe('契約に添える対象', () => {
  const [CAR, HOME, GONE] = [1, 2, 3].map(
    (each) => `${String(each).repeat(8)}-0000-4000-8000-000000000000`,
  ) as [string, string, string];
  const contract = (...targets: string[]): Product =>
    car({ name: '遠隔操作アプリ', kind: 'contract', targets: targets.map((id) => ({ id })) });
  const titleWith = async (...targets: string[]) => {
    await put(MINE, 'contract', contract(...targets));
    dueToday(`${MINE} contract`);
    return (await compose())?.title;
  };

  it('呼び名を優先して、はじめの対象と、残りの数を添える。開くのは 1 つだけ', async () => {
    await put(MINE, CAR, car({ kind: 'car', nickname: 'ファミリーカー' }));
    await put(MINE, HOME, { ...base, kind: 'home', name: '架空の家' });
    copy.mockClear();
    expect(await titleWith(CAR, HOME)).toBe(
      '遠隔操作アプリ（ファミリーカー ほか 1 件）の車検の期限が近づいています',
    );
    expect(copy.mock.calls.map(([, , id]) => id)).toEqual(['contract', CAR]);
  });

  it('手放した対象は添える', async () => {
    await put(MINE, CAR, car({ kind: 'car', disposedOn: TODAY }));
    expect(await titleWith(CAR)).toContain('遠隔操作アプリ（あおぞら号）');
  });

  it('消したか、ないか、違う保管庫か、対象になれない種類なら、契約の名前だけを出す', async () => {
    await put(MINE, CAR, car({ kind: 'car', deletedAt: 1 }));
    await put(SHARED, HOME, car({ kind: 'car' }));
    const ASSET = crypto.randomUUID();
    await put(MINE, ASSET, { ...base, kind: 'asset', name: '架空の株' });
    for (const id of [CAR, HOME, ASSET, GONE]) {
      expect(await titleWith(id)).toBe('遠隔操作アプリの車検の期限が近づいています');
    }
  });

  it('対象を読むのに失敗しても、契約の名前は出す', async () => {
    await put(MINE, 'contract', contract(CAR));
    dueToday(`${MINE} contract`);
    const found = await compose({
      copy: (account, vault, id) =>
        id === CAR ? Promise.reject(new Error('読めない')) : copy(account, vault, id),
    });
    expect(found?.title).toBe('遠隔操作アプリの車検の期限が近づいています');
  });
});
