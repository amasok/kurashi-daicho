// 種類ごとの登録と、期限・支払い・更新の記録の直し。中身は架空のもの
import { beforeEach, describe, expect, it } from 'vitest';
import {
  type CalendarDate,
  type Conflict,
  currentPrice,
  type Deadline,
  type HistoryEntry,
  type Kind,
  MAX_HISTORY,
  type Payment,
  type Product,
} from '@torisetsu/domain/library';
import {
  blankDeadline,
  deadlineInput,
  deadlineMistake,
  historyInput,
  noticeToKeep,
  renewalPayment,
  toDeadline,
  toHistory,
  toPayment,
  toPriceEntry,
  toRenewal,
} from '../src/contexts/library/application/entry-input.ts';
import {
  applyInput,
  firstMistake,
  newInput,
  type ProductInput,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import { defaultVault } from '../src/contexts/library/application/state.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { daysLeftText, sideText } from '../src/contexts/library/ui/messages.ts';
import { FakeDevice, FakeLibraryServer, flush, newAccount, only } from './support/library.ts';
import { jpeg } from './support/photos.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');
/** 一緒に払う支払いのない更新 */
const UNLINKED = { linked: undefined, today: TODAY };
const uuid = (digit: number) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;

const entered = (kind: Kind, part: Partial<ProductInput> = {}, first = {}): ProductInput => {
  const blank = newInput(kind, TODAY);
  return { ...blank, name: 'なまえ', ...part, first: blank.first && { ...blank.first, ...first } };
};

describe('種類ごとの登録', () => {
  it('名前だけで登録でき、空の項目は残さない', () => {
    for (const kind of ['product', 'car', 'home', 'contract', 'person'] as const) {
      expect(applyInput(null, entered(kind), 5)).toEqual({
        format: 1,
        ...(kind !== 'product' && { kind }),
        ...{ name: 'なまえ', documents: [], warranties: [], editedAt: 5 },
      });
    }
  });

  it('契約は、払う間隔で続く更新日と、いまの金額になる', () => {
    const input = entered('contract', {}, { dueOn: '2027-01-31', amount: '９８０円', every: 12 });
    const product = applyInput(null, input, 5);
    const [deadline] = product?.deadlines ?? [];
    expect(deadline).toMatchObject({ action: 'auto', dueOn: '2027-01-31', months: 12 });
    expect(deadline).not.toHaveProperty('notice');
    expect(product?.payments).toMatchObject([{ name: '年額', deadlineId: deadline?.id }]);
    expect(product?.history).toMatchObject([
      { on: TODAY, amount: 980, every: 12, paymentId: product?.payments?.[0]?.id },
    ]);
  });

  it('車にも、公式サイトを入れて、直して、消せる', () => {
    const siteUrl = 'https://a.example/cars/';
    const car = applyInput(null, entered('car', { siteUrl }), 5);
    expect(car).toMatchObject({ kind: 'car', siteUrl });
    const input = toInput(car);
    expect(input.siteUrl).toBe(siteUrl);
    expect(applyInput(car, { ...input, siteUrl: '' }, 6)).not.toHaveProperty('siteUrl');
    expect(firstMistake({ ...input, siteUrl: 'http://a.example/' })).toEqual({ item: 'siteUrl' });
  });

  it('種類に合わない項目は、渡されても入れない', () => {
    const extra = {
      note: '番号 123',
      price: '100',
      maker: 'ミナト',
      siteUrl: 'https://a.example/',
    };
    const product = applyInput(null, entered('person', extra, { amount: '500' }), 5);
    expect(product).not.toBeNull();
    expect(Object.keys(product ?? {}).sort()).toEqual(
      ['documents', 'editedAt', 'format', 'kind', 'name', 'warranties'].sort(),
    );
  });

  it('前から入っている、種類に合わない項目は、直しても消さない', () => {
    const before = {
      ...applyInput(null, entered('person'), 1),
      note: '前の画面のメモ',
    } as unknown as Product;
    const input = toInput(before);
    expect(input.note).toBe('');
    expect(applyInput(before, { ...input, name: '免許' }, 5)).toMatchObject({
      name: '免許',
      note: '前の画面のメモ',
      kind: 'person',
    });
  });

  it('解約のしかたは、読めない URL を断り、すべて空なら残さない', () => {
    const leave = { web: '', url: '', phone: '', fee: '', note: '' } as const;
    const wrong = entered('contract', { cancellation: { ...leave, url: 'http://a.example/' } });
    expect(firstMistake(wrong)).toEqual({ item: 'leaveUrl' });
    expect(applyInput(null, wrong, 5)).toBeNull();
    const base = applyInput(
      null,
      entered('contract', { cancellation: { ...leave, web: 'no' } }),
      5,
    );
    expect(base?.cancellation).toEqual({ web: false });
    expect(applyInput(base, { ...toInput(base), cancellation: leave }, 6)).not.toHaveProperty(
      'cancellation',
    );
  });
});

describe('期限の入力', () => {
  const product = applyInput(null, entered('car'), 1) as Product;
  const context = { product, today: TODAY };

  it('長さは、名前から決め、決めなければ外す', () => {
    const input = { ...blankDeadline('car'), name: ' 車検 ', dueOn: '2027-03-14' };
    expect(toDeadline('a', input, null, context)).toEqual({
      ...{ id: 'a', name: '車検', action: 'renew', dueOn: '2027-03-14', months: 24 },
    });
    expect(toDeadline('a', { ...input, months: null }, null, context)).not.toHaveProperty('months');
    expect(deadlineMistake({ ...input, action: 'auto', months: null }, 'car')).toBe('months');
    expect(toDeadline('a', { ...input, dueOn: '2027-02-30' }, null, context)).toBeNull();
  });

  it('自動で続くものは、次の日を見せ、触らなければ元の日を残す', () => {
    const seen = { id: 'a', name: '更新日', action: 'auto', dueOn: day('2026-01-31'), months: 1 };
    const input = deadlineInput(seen, TODAY);
    expect(input.dueOn).toBe('2026-12-31');
    const renamed = { ...input, name: '月の更新' };
    expect(toDeadline('a', renamed, seen, context)).toMatchObject({ dueOn: '2026-01-31' });
    expect(toDeadline('a', { ...input, dueOn: '2027-01-15' }, seen, context)).toMatchObject({
      dueOn: '2027-01-15',
    });
  });

  it('知らない動きは、触らなければ残す', () => {
    const seen = { id: 'a', name: '点検', action: 'later', dueOn: day('2027-01-31') };
    const input = { ...deadlineInput(seen, TODAY), name: '定期点検' };
    expect(toDeadline('a', input, seen, context)).toMatchObject({ action: 'later' });
  });

  it('初めの値と同じ知らせは、記録に入れない。知らせないは空で残す', () => {
    const contract = { name: '更新日', action: 'auto', months: 1 };
    expect(noticeToKeep(product, contract, [])).toBeUndefined();
    expect(noticeToKeep(product, contract, [7, 30, 7])).toEqual([30, 7]);
    expect(noticeToKeep(product, { name: '車検', action: 'renew', months: 24 }, [])).toEqual([]);
  });

  it('金額の記録から金額を外せず、空の欄は残さない', () => {
    const price = toPriceEntry('h', 'p', { amount: '980', every: 1, on: '2026-12-01' });
    expect(price).toEqual({ id: 'h', on: '2026-12-01', paymentId: 'p', amount: 980, every: 1 });
    const seen = price as HistoryEntry;
    expect(toHistory(seen, { ...historyInput(seen), amount: ' ' })).toBeNull();
    const plain = { on: '2026-12-01', amount: '', note: ' ', dueOn: '2027-12-01' };
    expect(toRenewal('h', 'd', plain, { paymentId: 'p', every: 1 })).toEqual({
      ...{ id: 'h', deadlineId: 'd', dueOn: '2027-12-01', on: '2026-12-01' },
    });
  });
});

describe('端末の記録を 1 つずつ変える', () => {
  let server: FakeLibraryServer;
  let hanako: LibraryAccount;
  let library: Library;

  const saved = async (kind: Kind, first = {}): Promise<string> => {
    const result = await library.edit().save(entered(kind, {}, first));
    if (result.status !== 'saved') throw new Error(JSON.stringify(result));
    await flush(library);
    return result.id;
  };
  const deadline = (): Deadline => {
    const [found] = only(library).product.deadlines ?? [];
    if (!found) throw new Error('期限がない');
    return found;
  };
  const renewal = (id: string, seen: Deadline, dueOn = '2029-01-10') => {
    const input = { dueOn, on: TODAY, amount: '', note: '' };
    const made = toRenewal(id, seen.id, input, undefined);
    if (!made) throw new Error('入力が合わない');
    return made;
  };

  beforeEach(async () => {
    server = new FakeLibraryServer();
    hanako = await newAccount('hanako');
    library = await new FakeDevice(server, ['hanako']).open(hanako);
  });

  it('更新すると、次の日付と記録が残り、同じものを 2 回押しても 1 回だけ進む', async () => {
    const id = await saved('car', { dueOn: '2027-01-10' });
    const seen = deadline();
    expect(await library.entries.renew(id, seen, renewal(uuid(1), seen), UNLINKED)).toBeNull();
    expect(await library.entries.renew(id, seen, renewal(uuid(2), seen), UNLINKED)).toBe('changed');
    expect(only(library).product).toMatchObject({
      deadlines: [{ dueOn: '2029-01-10', months: 24 }],
      history: [{ id: uuid(1), previousDueOn: '2027-01-10' }],
    });
    expect(
      await library.entries.renew(id, deadline(), renewal(uuid(3), seen, '2028-01-10'), UNLINKED),
    ).toBe('not-later');
  });

  it('オフラインの更新は端末に残り、つながると送られる', async () => {
    const id = await saved('car', { dueOn: '2027-01-10' });
    const before = server.sent.length;
    server.offline = true;
    expect(
      await library.entries.renew(id, deadline(), renewal(uuid(1), deadline()), UNLINKED),
    ).toBeNull();
    await flush(library);
    expect(only(library).waiting).toMatchObject({ step: 'send' });
    server.offline = false;
    await library.sync();
    await flush(library);
    expect(only(library).waiting).toBeNull();
    expect(server.sent.length).toBe(before + 1);
    const other = await new FakeDevice(server, ['hanako']).open(hanako);
    await flush(other);
    expect(only(other).product.deadlines?.[0]?.dueOn).toBe('2029-01-10');
  });

  it('「人」には、金額・更新のメモ・書類・リンクを入れない', async () => {
    const id = await saved('person', { dueOn: '2027-01-10' });
    const seen = deadline();
    const full = {
      ...renewal(uuid(1), seen),
      note: '番号',
      amount: 1,
      paymentId: uuid(4),
      every: 1,
    };
    expect(await library.entries.renew(id, seen, full, UNLINKED)).toBeNull();
    const [entry] = only(library).product.history ?? [];
    expect(Object.keys(entry ?? {}).sort()).toEqual(['deadlineId', 'id', 'on', 'previousDueOn']);
    const written = { ...(entry as HistoryEntry), note: '番号' };
    expect(await library.entries.editHistory(id, entry as HistoryEntry, written)).toBeNull();
    expect(only(library).product.history?.[0]).not.toHaveProperty('note');

    const payment = toPayment(uuid(4), {
      name: '手数料',
      deadlineId: '',
      stoppedOn: '',
      items: [],
    });
    const price = toPriceEntry(uuid(5), uuid(4), { amount: '1', every: 1, on: TODAY });
    expect(await library.entries.addPayment(id, payment as Payment, price as HistoryEntry)).toBe(
      'invalid',
    );
    const link = { type: 'other', name: 'a', url: 'https://a.example/' } as const;
    expect(await library.addLink(id, link)).toBe('invalid');
    expect(await library.addDocument(id, { type: 'other', name: 'a', pages: [jpeg()] })).toBe(
      'invalid',
    );
    expect(server.files.size).toBe(0);
  });

  it('見せていた金額が変わっていたら、更新で前の金額に戻さない', async () => {
    const id = await saved('car', { dueOn: '2027-01-10' });
    const seen = deadline();
    const payment = { id: uuid(4), name: '保険料', deadlineId: seen.id };
    const price = (digit: number, amount: number, on: string) => ({
      ...{ id: uuid(digit), on: day(on), paymentId: uuid(4), amount, every: 12 },
    });
    await library.entries.addPayment(id, payment, price(5, 980, '2026-01-01'));
    const linked = renewalPayment(only(library).product, seen.id, TODAY);
    const paid = { ...renewal(uuid(1), seen), paymentId: uuid(4), amount: 980, every: 12 };
    await library.entries.addPrice(id, payment, price(6, 1200, TODAY));
    expect(await library.entries.renew(id, seen, paid, { linked, today: TODAY })).toBe('changed');
    expect(currentPrice(only(library).product, uuid(4), TODAY)?.amount).toBe(1200);
    const now = renewalPayment(only(library).product, seen.id, TODAY);
    const right = { ...paid, amount: 1200 };
    expect(await library.entries.renew(id, seen, right, { linked: now, today: TODAY })).toBeNull();
  });

  it('壊れた文字は断り、記録を読めなくしない', async () => {
    const id = await saved('car');
    const broken = { id: uuid(1), name: 'a\uD800', action: 'renew', dueOn: day('2027-01-10') };
    expect(await library.entries.addDeadline(id, broken)).toBe('invalid');
    expect(only(library).product).not.toHaveProperty('deadlines');
  });

  it('「人」の記録の日付を直しても、前から入っているメモと金額は消えない', async () => {
    const id = await saved('person', { dueOn: '2027-01-10' });
    const old = {
      ...{ id: uuid(1), on: day('2026-01-10'), deadlineId: deadline().id },
      ...{ note: 'ま'.repeat(300), amount: 100 },
    };
    const { product } = only(library);
    await server.write(hanako, id, 2, JSON.stringify({ ...product, history: [old] }));
    await library.sync();
    await flush(library);
    const made = toHistory(old, { ...historyInput(old), on: '2026-01-11' });
    expect(await library.entries.editHistory(id, old, made as HistoryEntry)).toBeNull();
    expect(only(library).product.history).toEqual([{ ...old, on: '2026-01-11' }]);
  });

  it('続く支払いの記録は、払う間隔も直せる。ほかの記録には、間隔を入れない', () => {
    const price = { id: uuid(5), on: TODAY, paymentId: uuid(4), amount: 980, every: 1 };
    const read = historyInput(price);
    expect(toHistory(price, read)).toEqual(price);
    expect(toHistory(price, { ...read, every: 12 })).toEqual({ ...price, every: 12 });
    expect(toHistory(price, { ...read, every: 0 })).toBeNull();
    // 範囲を外れて入っていた間隔は、触っていなければ残す
    const odd = { ...price, every: 0 };
    expect(toHistory(odd, { ...historyInput(odd), amount: '1' })).toEqual({ ...odd, amount: 1 });
    const once = { id: uuid(6), on: TODAY, deadlineId: uuid(7), amount: 500 };
    expect(toHistory(once, { ...historyInput(once), every: 12 })).toEqual(once);
  });

  it('支払いは、はじめの金額と一緒に足し、消すと金額の記録も消える', async () => {
    const id = await saved('home');
    const payment = { id: uuid(4), name: '火災保険料' };
    const price = {
      id: uuid(5),
      on: day('2026-01-10'),
      paymentId: uuid(4),
      amount: 12000,
      every: 12,
    };
    expect(await library.entries.addPayment(id, payment, price)).toBeNull();
    // 応答を待たずにもう一度押しても、2 つにならない
    expect(await library.entries.addPayment(id, payment, price)).toBe('changed');
    const raised = { ...price, id: uuid(6), on: TODAY, amount: 15000 };
    expect(await library.entries.addPrice(id, payment, raised)).toBeNull();
    expect(only(library).product.history).toHaveLength(2);
    expect(await library.entries.removePayment(id, { ...payment, name: '違う' })).toBe('changed');
    expect(await library.entries.removePayment(id, payment)).toBeNull();
    expect(only(library).product).not.toHaveProperty('history');
    expect(only(library).product).not.toHaveProperty('payments');
  });

  it('記録の数の上限で断り、期限はそのまま残す', async () => {
    const id = await saved('car', { dueOn: '2027-01-10' });
    const { product } = only(library);
    const history = Array.from({ length: MAX_HISTORY }, (_, index) => ({
      id: crypto.randomUUID(),
      on: day('2026-01-10'),
      note: String(index),
    }));
    await server.write(hanako, id, 2, JSON.stringify({ ...product, history }));
    await library.sync();
    await flush(library);
    const seen = deadline();
    expect(await library.entries.renew(id, seen, renewal(uuid(1), seen), UNLINKED)).toBe(
      'too-many-history',
    );
    expect(deadline()).toEqual(seen);
  });
});

it('更新と一緒に払うものは、いま払っているものだけ', () => {
  const history = [{ id: 'h', on: day('2026-01-01'), paymentId: 'p', amount: 500, every: 12 }];
  const product = {
    ...(applyInput(null, entered('car'), 1) as Product),
    payments: [{ id: 'p', name: '保険料', deadlineId: 'd' }],
    history,
  };
  expect(renewalPayment(product, 'd', TODAY)?.price.amount).toBe(500);
  expect(renewalPayment(product, 'other', TODAY)).toBeUndefined();
  const stopped = [{ id: 'p', name: '保険料', deadlineId: 'd', stoppedOn: TODAY }];
  expect(renewalPayment({ ...product, payments: stopped }, 'd', TODAY)).toBeUndefined();
});

it('重なりの両側が別々の消したものを指していたら、見分けられる', () => {
  const price = { id: 'h', on: day('2026-01-01'), amount: 500, every: 1 };
  const conflict = {
    ...{ item: 'history', key: 'history h' },
    mine: { ...price, paymentId: 'a' },
    theirs: { ...price, paymentId: 'b' },
  } as unknown as Conflict;
  const [mine, theirs] = [sideText(conflict, 'mine'), sideText(conflict, 'theirs')];
  expect(theirs).toContain('別の消したもの');
  expect(mine).not.toBe(theirs);
  // もう片方に残っていれば、その名前を出す
  const other = { payments: [{ id: 'a', name: '月額' }] };
  expect(sideText(conflict, 'mine', {}, other)).toContain('月額');
});

it('自分だけの保管庫を開けないときは、共有の保管庫を黙って選ばない', () => {
  const [mine, shared] = [
    { id: 'mine', isPersonal: true, canChange: true, isOwned: true, name: null, people: [] },
    { id: 'shared', isPersonal: false, canChange: true, isOwned: false, name: null, people: [] },
  ];
  expect(defaultVault([mine, shared], null)).toBe(mine);
  expect(defaultVault([mine, shared], 'shared')).toBe(shared);
  expect(defaultVault([mine], 'shared')).toBe(mine);
  expect(defaultVault([shared], null)).toBeNull();
});

it('残りの日数を、近いものは日で、遠いものは月と年で出す', () => {
  expect([-3, 0, 1, 90, 200, 365, 730].map(daysLeftText)).toEqual([
    '3 日過ぎ',
    '今日',
    'あと 1 日',
    'あと 90 日',
    'あと 7 か月',
    'あと 12 か月',
    'あと 2 年',
  ]);
});
