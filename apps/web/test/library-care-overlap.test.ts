// メンテと車両情報が重なったときに、画面に出す文 (docs/care.md)。値は架空のもの
import { type Conflict, parseCalendarDate, type Product } from '@torisetsu/domain/library';
import { expect, it } from 'vitest';
import {
  HIDDEN_AMOUNT,
  showsAmount,
  sideText,
  uncheckedText,
} from '../src/contexts/library/ui/messages.ts';

const on = parseCalendarDate('2026-12-01');
if (!on) throw new Error('暦にない日');
const task = { id: '000000000001', name: 'オイル交換', every: 6, unit: 'month', distance: 5000 };
const record = { id: '000000000011', taskId: task.id, on, price: 5500, odometer: 45_210 };
const mineOf = (conflict: Conflict, own = {}, other = {}, hides = false) =>
  sideText(conflict, 'mine', own, other, hides);

it('やることと記録を、名前と間隔が分かる文にする', () => {
  const care: Conflict = { key: 'care:1', item: 'care', mine: task, theirs: undefined };
  expect(mineOf(care)).toBe('オイル交換\n6 か月ごと\n5,000 km ごと');
  expect(sideText(care, 'theirs')).toBe('なし');
  const careLog: Conflict = { key: 'careLog:1', item: 'careLog', mine: record, theirs: undefined };
  // 片方でやることを消していても、もう片方から名前を出す
  const text = mineOf(careLog, {}, { care: [task] });
  expect(text).toContain('「オイル交換」をやった\n5,500円\n45,210 km');
  expect(showsAmount(careLog)).toBe(true);
  expect(mineOf(careLog, {}, {}, true)).toContain(HIDDEN_AMOUNT);
});

it('給油を、量と走行距離が分かる文にする', () => {
  const fill = { id: '000000000021', on, price: 6500, quantity: 38.52, odometer: 45_210 };
  const partial = { id: fill.id, on, partial: true, shop: 'ほしぞら商店' };
  const fuel: Conflict = { key: 'fuel:1', item: 'fuel', mine: fill, theirs: partial };
  expect(mineOf(fuel)).toContain('に給油\n6,500円\n38.52 L\n45,210 km');
  expect(sideText(fuel, 'theirs')).toContain('に給油\n満タンではない\nほしぞら商店');
  expect(showsAmount(fuel)).toBe(true);
  expect(mineOf(fuel, {}, {}, true)).toContain(HIDDEN_AMOUNT);
});

it('車両情報と番号を、項目の名前を付けて出す', () => {
  const vehicle = { firstRegistered: '2026-03', fuel: 'regular', tank: 42, oilQuantity: 3.5 };
  expect(mineOf({ key: 'vehicle', item: 'vehicle', mine: vehicle, theirs: undefined })).toBe(
    '初度登録 2026年3月\n燃料 レギュラー\nタンクの容量 42 L\nオイルの量 3.5 L',
  );
  const numbers = { plate: '架空 300\nあ 00-00', chassis: 'ABC00-0000000' };
  expect(
    mineOf({ key: 'vehicleNumbers', item: 'vehicleNumbers', mine: numbers, theirs: undefined }),
  ).toBe('ナンバー 架空 300 あ 00-00\n車台番号 ABC00-0000000');
});

it('エージェントが入れて、まだ確かめていないメンテを、名前で出す', () => {
  const unchecked = [
    'care:000000000001',
    'careLog:000000000011',
    'careLog:000000000012',
    'fuel:000000000021',
  ];
  const product: Product = {
    ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
    ...{ care: [task], careLog: [record] },
    agent: { name: 'お手伝い', at: 1, action: 'edited', unchecked },
  };
  expect(uncheckedText(product)).toBe(
    'メンテ 1 つ、メンテの記録 1 つ、消したメンテの記録 1 つ、消した給油 1 つ',
  );
});
