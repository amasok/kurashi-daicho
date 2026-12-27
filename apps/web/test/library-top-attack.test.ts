// 期限の分け方と、画面で選んだもの (保管庫・並び) を壊しにいく。中身は架空のもの
import { type CalendarDate } from '@torisetsu/domain/library';
import { generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { listDeadlines, search, listProducts } from '../src/contexts/library/application/lists.ts';
import { shownVaultOf } from '../src/contexts/library/application/state.ts';
import type { LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeDevice, FakeLibraryServer, input, newAccount } from './support/library.ts';

const day = (text: string) => text as CalendarDate;

const entry = (id: string, part: object = {}, deletedAt: number | null = null): ProductEntry => ({
  id,
  vaultId: 'personal',
  createdBy: null,
  version: 1,
  generation: 1,
  locked: null,
  waiting: null,
  unsentFiles: [],
  expired: [],
  deletedAt,
  product: { format: 1, name: id, warranties: [], documents: [], editedAt: 1, ...part },
});
const deadline = (id: string, dueOn: string, action = 'renew', part: object = {}) => ({
  id,
  name: id,
  action,
  dueOn: day(dueOn),
  months: 12,
  ...part,
});
const dues = (id: string, ...list: ReturnType<typeof deadline>[]) => entry(id, { deadlines: list });
const rowIds = (rows: readonly { readonly deadline: { readonly id: string } }[]) =>
  rows.map((row) => row.deadline.id);

describe('期限の分け方の境目', () => {
  it('うるう年と年末をまたいでも、30 日と 183 日の境目がずれない', () => {
    // 2027-12-31 から 30 日後は 2028-01-30、183 日後は 2028-07-01 (2 月 29 日を挟む)
    const list = listDeadlines(
      [
        dues(
          'a',
          deadline('30', '2028-01-30'),
          deadline('31', '2028-01-31'),
          deadline('183', '2028-07-01'),
          deadline('184', '2028-07-02'),
          deadline('0', '2027-12-31'),
          deadline('-1', '2027-12-30'),
        ),
      ],
      day('2027-12-31'),
    );
    expect(list.urgent?.deadline.id).toBe('-1');
    expect(list.moreUrgent).toBe(2);
    expect(rowIds(list.within30Days)).toEqual(['0', '30']);
    expect(rowIds(list.withinHalfYear)).toEqual(['31', '183']);
    expect(rowIds(list.later)).toEqual(['184']);
  });

  it('1 つの記録の複数の期限は、帯に 1 つだけ出し、残りは区分に残す', () => {
    const list = listDeadlines(
      [dues('a', deadline('x', '2027-01-01'), deadline('y', '2027-01-01'))],
      day('2027-01-01'),
    );
    expect(list.urgent?.deadline.id).toBe('x');
    expect(list.moreUrgent).toBe(1);
    expect(rowIds(list.within30Days)).toEqual(['y']);
  });

  it('同じ日は、呼び名があれば呼び名の順。手放した・消した記録は、件数にも入れない', () => {
    const due = [deadline('d', '2027-01-02')];
    const list = listDeadlines(
      [
        entry('あ', { nickname: 'ん', deadlines: due }),
        entry('い', { deadlines: due }),
        entry('手放した', { deadlines: due, disposedOn: '2026-12-01' }),
        entry('消した', { deadlines: due, deletedAt: 2 }, 2),
      ],
      day('2027-01-01'),
    );
    expect([list.urgent?.entry.id, list.within30Days[0]?.entry.id]).toEqual(['い', 'あ']);
    expect(list.moreUrgent).toBe(1);
  });

  it('毎月続くものは、月末をまたいでも次の日が過ぎたものにならない', () => {
    const list = listDeadlines(
      [dues('a', deadline('m', '2027-01-31', 'auto', { months: 1, notice: [7] }))],
      day('2027-03-01'),
    );
    expect(list.overdue).toEqual([]);
    expect(list.within30Days[0]?.deadline.dueOn).toBe('2027-03-31');
  });

  it('言葉が空白だけなら全部、記号や正規表現の文字は、そのままの文字として探す', () => {
    const items = listProducts([entry('(a+)+$'), entry('架空の本棚')], day('2027-01-01'));
    expect(search(items, ' \u3000 ')).toHaveLength(2);
    expect(search(items, '(a+)+$').map((item) => item.entry.id)).toEqual(['(a+)+$']);
    expect(search(items, '.*')).toEqual([]);
  });
});

describe('画面で選んだもの', () => {
  let server: FakeLibraryServer;
  let device: FakeDevice;
  let hanako: LibraryAccount;
  let household: OpenedVault;
  let both: LibraryAccount;

  beforeEach(async () => {
    server = new FakeLibraryServer();
    device = new FakeDevice(server, ['hanako', 'taro']);
    hanako = await newAccount('hanako');
    household = {
      id: crypto.randomUUID(),
      keyVersion: 1,
      key: await importVaultKey(generateVaultKey()),
    };
    both = { ...hanako, vaults: [...hanako.vaults, household] };
  });

  const choose = async (account = both) => {
    const library = await device.open(account);
    library.prefer({ shownVault: household.id, lastVault: household.id, order: 'purchase' });
    await device.idle();
    return library;
  };
  const chosen = { shownVault: null, lastVault: null, order: 'deadline' };

  it('閉じたら消え、違う人には引き継がない。同じ人が開き直せば戻る', async () => {
    const library = await choose();
    library.close();
    expect(library.state()).toMatchObject(chosen);
    library.open(await newAccount('taro'));
    expect(library.state()).toMatchObject(chosen);
    await library.sync();
    await device.idle();
    expect(library.state()).toMatchObject(chosen);
    library.open(both);
    await library.sync();
    await device.idle();
    expect(library.state()).toMatchObject({
      shownVault: household.id,
      lastVault: household.id,
      order: 'purchase',
    });
  });

  it('閉じずに違う人に替わっても、引き継がない', async () => {
    const library = await choose();
    library.open(await newAccount('taro'));
    expect(library.state()).toMatchObject(chosen);
    await library.sync();
    await device.idle();
    expect(library.state()).toMatchObject(chosen);
  });

  it('覚えない端末では、開き直しても画面の間は残し、端末には書かない', async () => {
    const forgetful = { ...both, remembered: false };
    device.remembered = null;
    const library = await choose(forgetful);
    library.open({ ...forgetful, vaults: hanako.vaults });
    await library.sync();
    await device.idle();
    expect(library.state()).toMatchObject({ shownVault: household.id, order: 'purchase' });
    // 開けなくなった保管庫では絞らない
    expect(shownVaultOf(library.state())).toBeNull();
    expect([...device.store.vaults.values()].filter((row) => row.chosen)).toEqual([]);
  });

  it('保管庫を抜けて 1 つになったら絞らず、登録したら選んだものを片付ける', async () => {
    await choose();
    const library = await device.open(hanako);
    expect(shownVaultOf(library.state())).toBeNull();
    const [personal] = hanako.vaults;
    // 1 つしかなければ、その保管庫を選んであっても絞らない
    library.prefer({ shownVault: personal?.id ?? null });
    expect(shownVaultOf(library.state())).toBeNull();
    library.prefer({ shownVault: household.id });
    await library.edit().save(input(), undefined, personal?.id);
    expect(library.state()).toMatchObject({ shownVault: null, lastVault: personal?.id });
  });

  it('ほかのタブが並びを選んでも、このタブで覚えた保管庫を消さない', async () => {
    const first = await device.open(both);
    const second = await device.open(both);
    first.prefer({ shownVault: household.id });
    second.prefer({ order: 'purchase' });
    await device.idle();
    const again = await device.open(both);
    expect(again.state()).toMatchObject({ shownVault: household.id, order: 'purchase' });
  });

  it('端末の控えが読み書きできなくても、選べて、画面の間は使える', async () => {
    const library = await device.open(both);
    device.store.broken = true;
    library.prefer({ shownVault: household.id });
    await device.idle();
    expect(shownVaultOf(library.state())?.id).toBe(household.id);
  });

  it('開いていないときに選んでも、何も変わらない', () => {
    const library = device.tab();
    library.prefer({ shownVault: household.id, order: 'purchase' });
    expect(library.state()).toMatchObject(chosen);
  });
});
