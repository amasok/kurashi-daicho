// 期限・支払い・記録を壊しにいく。2 つのタブと 2 台、オフラインと失った応答、境界の値、
// 知らない項目。中身は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type CalendarDate,
  type Deadline,
  type HistoryEntry,
  historyOf,
  type Kind,
  MAX_DEADLINES,
  MAX_PAYMENTS,
  parseProduct,
  type Product,
} from '@torisetsu/domain/library';
import {
  blankDeadline,
  renewalPayment,
  toDeadline,
  toHistory,
  paymentInput,
  toPayment,
  toPriceEntry,
  toRenewal,
} from '../src/contexts/library/application/entry-input.ts';
import {
  applyInput,
  newInput,
  type ProductInput,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { FakeDevice, FakeLibraryServer, flush, newAccount, only } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');
/** 一緒に払う支払いのない更新 */
const UNLINKED = { linked: undefined, today: TODAY };

const entered = (kind: Kind, part: Partial<ProductInput> = {}, first = {}): ProductInput => {
  const blank = newInput(kind, TODAY);
  return { ...blank, name: 'なまえ', ...part, first: blank.first && { ...blank.first, ...first } };
};

/** 保存した記録は、どの端末でも読み直せる */
const readable = (product: unknown) => parseProduct(JSON.stringify(product)).status === 'editable';

let server: FakeLibraryServer;
let hanako: LibraryAccount;
let device: FakeDevice;
let library: Library;

beforeEach(async () => {
  server = new FakeLibraryServer();
  hanako = await newAccount('hanako');
  device = new FakeDevice(server, ['hanako']);
  library = await device.open(hanako);
});

const saved = async (kind: Kind, first = {}, on = library): Promise<string> => {
  const result = await on.edit().save(entered(kind, {}, first));
  if (result.status !== 'saved') throw new Error(JSON.stringify(result));
  await flush(on);
  return result.id;
};
const product = (on = library) => only(on).product as Product;
const deadline = (on = library): Deadline => {
  const [found] = product(on).deadlines ?? [];
  if (!found) throw new Error('期限がない');
  return found;
};
const renewal = (seen: Deadline, dueOn = '2029-01-10', on = TODAY, amount = '') => {
  const input = { dueOn, on, amount, note: '' };
  const made = toRenewal(crypto.randomUUID(), seen.id, input, undefined);
  if (!made) throw new Error('入力が合わない');
  return made;
};
const secondDevice = async () => {
  const other = await new FakeDevice(server, ['hanako']).open(hanako);
  await flush(other);
  return other;
};

describe('同時に変える', () => {
  it('2 つのタブが同時に「更新した」を押しても、1 回分しか進まない', async () => {
    const id = await saved('car', { dueOn: '2027-01-10' });
    const tab = await device.open(hanako);
    const [seenHere, seenThere] = [deadline(), deadline(tab)];
    const results = await Promise.all([
      library.entries.renew(id, seenHere, renewal(seenHere), UNLINKED),
      tab.entries.renew(id, seenThere, renewal(seenThere), UNLINKED),
    ]);
    expect(results.filter((result) => result === null)).toHaveLength(1);
    expect(results).toContain('changed');
    await device.idle();
    await flush(library);
    const read = await secondDevice();
    expect(deadline(read).dueOn).toBe('2029-01-10');
    expect(product(read).history).toHaveLength(1);
  });

  /** 2 台がつながらないまま同じ「更新した」を押して、まとまった後の、2 台 */
  const renewedTwice = async () => {
    const id = await saved('car', { dueOn: '2027-01-10' });
    const other = await secondDevice();
    server.offline = true;
    expect(await library.entries.renew(id, deadline(), renewal(deadline()), UNLINKED)).toBeNull();
    const later = renewal(deadline(other), '2029-01-10', day('2026-12-28'));
    expect(await other.entries.renew(id, deadline(other), later, UNLINKED)).toBeNull();
    server.offline = false;
    await flush(library);
    await flush(other);
    await flush(library);
    expect(deadline(other).dueOn).toBe('2029-01-10');
    expect(product(other).history).toHaveLength(2);
    expect(historyOf(product(other))).toHaveLength(1);
    return { id, other };
  };
  const visible = (on: Library): HistoryEntry => {
    const [found] = historyOf(product(on));
    if (!found) throw new Error('記録がない');
    return found;
  };

  it('2 台の同じ更新が隠れているときに消すと、両方なくなり、戻らない', async () => {
    const { id, other } = await renewedTwice();
    expect(await other.entries.removeHistory(id, visible(other))).toBeNull();
    await flush(other);
    await flush(library);
    await flush(other);
    for (const on of [library, other, await secondDevice()]) {
      expect(product(on)).not.toHaveProperty('history');
      expect(deadline(on).dueOn).toBe('2029-01-10');
    }
  });

  it('隠れているときに直すと、直す前のものが別の記録として出てこない', async () => {
    const { id, other } = await renewedTwice();
    const seen = visible(other);
    const fixed = toHistory(seen, { on: '2026-12-20', amount: '12800', note: '直した' });
    expect(await other.entries.editHistory(id, seen, fixed as HistoryEntry)).toBeNull();
    await flush(other);
    await flush(library);
    for (const on of [library, other, await secondDevice()]) {
      expect(product(on).history).toMatchObject([{ on: '2026-12-20', amount: 12800 }]);
      expect(product(on).history).toHaveLength(1);
    }
  });

  it('ほかの端末が消した記録の期限は、更新できず、戻らない', async () => {
    const id = await saved('car', { dueOn: '2027-01-10' });
    const seen = deadline();
    const other = await secondDevice();
    expect(await other.remove(only(other))).toBeNull();
    await flush(other);
    await flush(library);
    expect(await library.entries.renew(id, seen, renewal(seen), UNLINKED)).toBe('changed');
    await flush(library);
    expect(product(await secondDevice()).deletedAt).toBeDefined();
  });
});

describe('オフラインと、失った応答', () => {
  /** 続けて 6 回変える */
  const changeMany = async (id: string) => {
    const payment = { id: crypto.randomUUID(), name: '保険料' };
    const price = (amount: string) =>
      toPriceEntry(crypto.randomUUID(), payment.id, {
        amount,
        every: 12,
        on: TODAY,
      }) as HistoryEntry;
    const { entries } = library;
    expect(await entries.renew(id, deadline(), renewal(deadline()), UNLINKED)).toBeNull();
    expect(
      await entries.renew(id, deadline(), renewal(deadline(), '2031-01-10'), UNLINKED),
    ).toBeNull();
    expect(await entries.addPayment(id, payment, price('100'))).toBeNull();
    expect(await entries.addPrice(id, payment, price('200'))).toBeNull();
    expect(await entries.setNotice(id, 'deadline', deadline(), [])).toBeNull();
    const renamed = { ...deadline(), name: '継続検査' };
    expect(await entries.editDeadline(id, deadline(), renamed)).toBeNull();
  };
  const expectAll = async () => {
    const read = await secondDevice();
    expect(product(read)).toEqual(product());
    expect(deadline(read)).toMatchObject({ name: '継続検査', dueOn: '2031-01-10', notice: [] });
    expect(product(read).history).toHaveLength(4);
    expect(product(read).payments).toHaveLength(1);
    expect(only(library).waiting).toBeNull();
  };

  it('つながらない間に続けて変えたものが、つながるとすべて送られる', async () => {
    const id = await saved('car', { dueOn: '2027-01-10' });
    server.offline = true;
    await changeMany(id);
    await flush(library);
    server.offline = false;
    await flush(library);
    await expectAll();
  });

  it('書けたのに応答が失われ、その後も変えても、2 重にならない', async () => {
    const id = await saved('car', { dueOn: '2027-01-10' });
    server.lose('put');
    await changeMany(id);
    await flush(library);
    await device.retry();
    await flush(library);
    await expectAll();
  });
});

describe('境界の値', () => {
  it.each([
    ['2028-02-29', true],
    ['2027-02-29', false],
    ['2027-04-31', false],
    ['1900-01-01', true],
    ['1899-12-31', false],
    ['1970-01-01', true],
    ['2999-12-31', true],
    ['9999-12-31', false],
    ['２０２７-０１-１０', false],
    [' 2027-01-10 ', false],
  ])('日付 %s を入れた期限', (dueOn, accepted) => {
    const input = { ...blankDeadline('car'), name: '車検', dueOn };
    const context = { product: applyInput(null, entered('car'), 1) as Product, today: TODAY };
    const made = toDeadline(crypto.randomUUID(), input, null, context);
    expect(made !== null).toBe(accepted);
    const first = applyInput(null, entered('car', {}, { dueOn }), 1);
    expect(first !== null).toBe(accepted);
    if (first) expect(readable(first)).toBe(true);
  });

  it('空白と全角の空白だけの名前は断り、長さは 100 文字まで', () => {
    const context = { product: applyInput(null, entered('car'), 1) as Product, today: TODAY };
    const named = (name: string) =>
      toDeadline('a', { ...blankDeadline('car'), name, dueOn: '2027-01-10' }, null, context);
    for (const name of ['', '  ', '\u3000\t', 'あ'.repeat(101)]) {
      expect(named(name)).toBeNull();
      expect(toPayment('p', { ...paymentInput(), name }, TODAY)).toBeNull();
      expect(applyInput(null, entered('car', { name }), 1)).toBeNull();
    }
    expect(named(` \u3000${'あ'.repeat(100)}\u3000 `)?.name).toHaveLength(100);
  });

  it('全角の空白だけの欄は、項目ごと残さず、読み直せる', () => {
    const blank = '\u3000 ';
    const made = applyInput(
      null,
      entered(
        'contract',
        {
          nickname: blank,
          note: blank,
          price: blank,
          siteUrl: blank,
          cancellation: { web: '', url: blank, phone: blank, fee: blank, note: blank },
        },
        { amount: blank },
      ),
      1,
    );
    expect(Object.keys(made ?? {}).sort()).toEqual(
      ['documents', 'editedAt', 'format', 'kind', 'name', 'warranties'].sort(),
    );
    expect(readable(made)).toBe(true);
    const price = toPriceEntry('h', 'p', { amount: blank, every: 1, on: TODAY });
    expect(price).toBeNull();
    for (const every of [0, -1, 1.5, 1201, NaN]) {
      expect(toPriceEntry('h', 'p', { amount: '1', every, on: TODAY })).toBeNull();
    }
  });

  it('期限と支払いは上限の数まで入り、超える分は何も残さない', async () => {
    const id = await saved('home');
    const addDeadline = () =>
      library.entries.addDeadline(id, {
        ...{ id: crypto.randomUUID(), name: '点検', action: 'renew' },
        dueOn: day('2027-01-10'),
      });
    const addPayment = () => {
      const payment = { id: crypto.randomUUID(), name: '保険料' };
      const input = { amount: '1', every: 1, on: TODAY };
      const price = toPriceEntry(crypto.randomUUID(), payment.id, input);
      return library.entries.addPayment(id, payment, price as HistoryEntry);
    };
    for (let count = 0; count < MAX_DEADLINES; count += 1) expect(await addDeadline()).toBeNull();
    expect(await addDeadline()).toBe('too-many-deadlines');
    for (let count = 0; count < MAX_PAYMENTS; count += 1) expect(await addPayment()).toBeNull();
    expect(await addPayment()).toBe('too-many-payments');
    expect(product().history).toHaveLength(MAX_PAYMENTS);
    expect(readable(product())).toBe(true);
    await flush(library);
    expect(only(await secondDevice()).locked).toBeNull();
  });
});

it('知らない項目・動き・種類は、どの操作でも消えない', async () => {
  const [d1, d2, p1, h1] = [1, 2, 3, 4].map(() => crypto.randomUUID()) as [
    string,
    string,
    string,
    string,
  ];
  const id = await saved('product');
  const extra = { unknown: { kept: true } };
  const seeded = {
    ...product(),
    ...extra,
    kind: 'boat',
    deadlines: [
      { id: d1, name: '検査', action: 'renew', dueOn: '2027-01-10', months: 12, ...extra },
      { id: d2, name: '謎', action: 'later', dueOn: '2027-03-01', months: 7, ...extra },
    ],
    payments: [{ id: p1, name: '保険料', deadlineId: d1, ...extra }],
    history: [{ id: h1, on: '2026-01-10', paymentId: p1, amount: 500, every: 12, ...extra }],
    cancellation: { phone: '000', ...extra },
  };
  await server.write(hanako, id, 2, JSON.stringify(seeded));
  await flush(library);

  const { entries } = library;
  const get = (deadlineId: string) =>
    product().deadlines?.find((found) => found.id === deadlineId) as Deadline;
  const context = () => ({ product: product(), today: TODAY });
  // 名前を直す
  const unknownAction = get(d2);
  const renamed = toDeadline(
    d2,
    { name: '別の謎', action: 'end', dueOn: '2027-03-01', months: 7, notice: undefined },
    unknownAction,
    context(),
  );
  expect(await entries.editDeadline(id, unknownAction, renamed as Deadline)).toBeNull();
  expect(await entries.setNotice(id, 'deadline', get(d2), [7])).toBeNull();
  expect(await entries.renew(id, get(d2), renewal(get(d2)), UNLINKED)).toBe('changed');
  const linked = { linked: renewalPayment(product(), d1, TODAY), today: TODAY };
  expect(await entries.renew(id, get(d1), renewal(get(d1)), linked)).toBeNull();
  const [payment] = product().payments ?? [];
  const stopped = toPayment(
    p1,
    { ...paymentInput(), name: '保険', deadlineId: d1, stoppedOn: '2027-12-01' },
    TODAY,
  );
  expect(await entries.editPayment(id, payment as never, stopped as never)).toBeNull();
  const price = product().history?.find((found) => found.id === h1) as HistoryEntry;
  const fixed = toHistory(price, { on: '2026-01-11', amount: '600', note: '' });
  expect(await entries.editHistory(id, price, fixed as HistoryEntry)).toBeNull();
  expect(await library.edit(id).save(toInput(product()))).toMatchObject({ status: 'saved' });
  await flush(library);

  const read = product(await secondDevice());
  expect(read).toMatchObject({ ...extra, kind: 'boat', cancellation: extra });
  expect(read.deadlines).toMatchObject([
    { id: d1, ...extra },
    { id: d2, action: 'later', months: 7, name: '別の謎', ...extra },
  ]);
  expect(read.payments).toMatchObject([{ id: p1, stoppedOn: '2027-12-01', ...extra }]);
  expect(read.history?.[0]).toMatchObject({ id: h1, amount: 600, ...extra });
});

it('前の画面で「人」に入っていた支払いには、金額を足せず、直せない。消すことはできる', async () => {
  const id = await saved('person', { dueOn: '2027-01-10' });
  const paymentId = crypto.randomUUID();
  const seeded = { ...product(), payments: [{ id: paymentId, name: '手数料' }] };
  await server.write(hanako, id, 2, JSON.stringify(seeded));
  await flush(library);
  const [payment] = product().payments ?? [];
  if (!payment) throw new Error('支払いがない');
  const input = { amount: '1', every: 1, on: TODAY };
  const price = toPriceEntry(crypto.randomUUID(), paymentId, input) as HistoryEntry;
  expect(await library.entries.addPrice(id, payment, price)).toBe('invalid');
  expect(await library.entries.editPayment(id, payment, { ...payment, name: 'a' })).toBe('invalid');
  expect(await library.entries.removePayment(id, payment)).toBeNull();
  expect(product()).not.toHaveProperty('payments');
});

it('契約の解約のしかたを直しても、知らない項目は残る', () => {
  const before = {
    ...(applyInput(null, entered('contract'), 1) as Product),
    cancellation: { phone: '000', unknown: { kept: true } },
  } as Product;
  const input = toInput(before);
  const next = applyInput(
    before,
    { ...input, cancellation: { ...input.cancellation, web: 'no' } },
    2,
  );
  expect(next?.cancellation).toEqual({ phone: '000', web: false, unknown: { kept: true } });
});
