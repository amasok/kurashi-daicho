import { expect, it } from 'vitest';
import { matchesSearch, searchKeys } from './search.ts';
import { product, without } from './test-support.ts';

const keys = searchKeys({
  ...product,
  name: 'ほしぞらヒーター',
  maker: 'ミナト電機',
  model: 'RC－55K',
});

it.each([
  ['名前の一部', 'ぞらヒ'],
  ['メーカーの一部', 'ミナト'],
  ['ひらがなとカタカナ', 'ホシゾラひーたー'],
  ['半角のカタカナ', 'ﾋｰﾀｰ'],
  ['全角の型番', 'ＲＣ－５５Ｋ'],
  ['小文字', 'rc-55k'],
  ['ハイフンなし', 'rc55'],
  ['空白で区切った型番', 'rc 55'],
  ['違う形のハイフン', 'RC‐55'],
  ['マイナスの記号', 'RC−55'],
  ['名前とメーカー', 'ミナト　ヒーター'],
  ['空', ''],
  ['空白だけ', ' 　'],
])('見つける: %s', (_name, query) => {
  expect(matchesSearch(keys, query)).toBe(true);
});

it.each([
  ['ない言葉', '炊飯器'],
  ['片方だけある', 'ミナト 炊飯器'],
  ['長音を省いた名前', 'ヒタ'],
  ['項目をまたぐ', 'ヒーターミナト'],
])('見つけない: %s', (_name, query) => {
  expect(matchesSearch(keys, query)).toBe(false);
});

it('呼び名とメモでも探せる', () => {
  const written = searchKeys({
    ...product,
    nickname: '寝室のエアコン',
    note: 'リモコンは\n引き出しの中',
  });
  expect(matchesSearch(written, 'しんしつ')).toBe(false);
  expect(matchesSearch(written, '寝室 えあこん')).toBe(true);
  expect(matchesSearch(written, 'ﾘﾓｺﾝ 引き出し')).toBe(true);
});

it('メーカーと型番がなくても探せる', () => {
  const named = searchKeys(without(product, 'maker', 'model'));
  expect(matchesSearch(named, '炊飯器')).toBe(true);
  expect(matchesSearch(named, '電機')).toBe(false);
});
