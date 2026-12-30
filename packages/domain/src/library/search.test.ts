import { expect, it } from 'vitest';
import { fold, matchesSearch, searchKeys } from './search.ts';
import { document, everything, product, without } from './test-support.ts';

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

it('種類・期限・支払い・書類の名前と、手放した相手でも探せる', () => {
  const found = searchKeys(everything);
  for (const word of ['車', '車検', '任意保険', '駐車場', '取扱説明書', 'ホシゾラ商店']) {
    expect([word, matchesSearch(found, word)]).toEqual([word, true]);
  }
  expect(matchesSearch(searchKeys(product), '製品')).toBe(true);
  expect(matchesSearch(searchKeys({ ...product, kind: 'pet' }), '製品')).toBe(true);
});

it('消した書類と、取り消した手放しの相手では、見つけない', () => {
  const removed = { ...document, name: '消した証券', deletedAt: 1 };
  const kept = searchKeys({
    ...without(everything, 'disposedOn', 'purchases', 'careLog', 'fuel'),
    documents: [removed],
  });
  expect(matchesSearch(kept, '証券')).toBe(false);
  expect(matchesSearch(kept, 'ほしぞら商店')).toBe(false);
});

it('買った店とメモでも探せる。金額と量では見つけない', () => {
  const purchases = [
    { id: 'p1', on: '2026-12-01', price: 1280, quantity: 15, shop: 'みどり薬局', note: '特売の日' },
  ] as unknown as NonNullable<(typeof product)['purchases']>;
  const keys = searchKeys({ ...product, purchases });
  for (const word of ['みどり', 'ミドリ薬局', '特売']) expect(matchesSearch(keys, word)).toBe(true);
  for (const word of ['1280', '15']) expect(matchesSearch(keys, word)).toBe(false);
});

it('メンテの名前と、やった店とメモでも探せる。金額・距離と、車の番号では見つけない', () => {
  const keys = searchKeys({
    ...without(everything, 'purchases', 'disposedOn', 'disposal'),
    vehicleNumbers: { plate: '架空 300 あ 00-01', chassis: 'KAKU-0000001' },
  });
  for (const word of ['オイル交換', '洗車', 'ホシゾラ商店', 'フィルター']) {
    expect([word, matchesSearch(keys, word)]).toEqual([word, true]);
  }
  for (const word of ['5500', '12000', 'KAKU', '00-01']) {
    expect([word, matchesSearch(keys, word)]).toEqual([word, false]);
  }
});

it('給油の店とメモでも探せる。金額・量・距離では見つけない', () => {
  const keys = searchKeys({
    ...without(everything, 'purchases', 'careLog', 'disposal', 'disposedOn'),
  });
  for (const word of ['ホシゾラ商店', '洗車も']) {
    expect([word, matchesSearch(keys, word)]).toEqual([word, true]);
  }
  for (const word of ['6500', '38.52', '12300']) {
    expect([word, matchesSearch(keys, word)]).toEqual([word, false]);
  }
});

it('設置場所でも探せる', () => {
  const keys = searchKeys({ ...product, place: '2 階のキッチン' });
  for (const word of ['きっちん', '２階']) expect(matchesSearch(keys, word)).toBe(true);
  expect(matchesSearch(searchKeys(product), 'キッチン')).toBe(false);
});

it('見えない文字を除くと離れていた文字がつながっても、比べる形は 2 度通して同じ', () => {
  for (const [text, folded] of [
    ['a\uDB40\u200B\uDC01b', 'a\uFFFD\uFFFDb'],
    ['か\u200B\u3099', 'ガ'],
    ['e-\u0301', '\u00E9'],
  ] as const) {
    expect(fold(text)).toBe(folded);
    expect(fold(folded)).toBe(folded);
  }
});
