import { describe, expect, it } from 'vitest';
import {
  canInHousehold,
  canWithProduct,
  type HouseholdAction,
  looksLikeWord,
  looksSame,
  type OwnedAction,
  parseHouseholdName,
  shownHouseholdName,
} from './index.ts';

describe('名前', () => {
  it.each([
    '\u200B',
    '\u2060',
    '\u3164',
    '\u115F',
    '\u180E',
    '\uFEFF',
    '\uFE0F',
    '\uFFF9',
    '\u2800',
    '\u{E0061}',
    '\u3000',
  ])('見えない文字 (%j) を足しても、同じ名前に見える', (unseen) => {
    for (const name of [`あおい${unseen}`, `${unseen}あおい`, `あ${unseen}おい`]) {
      expect(looksSame(name, 'あおい')).toBe(true);
      expect(looksLikeWord(name, 'あおい')).toBe(true);
    }
  });

  it('書き方だけが違う名前も同じに見え、違う名前と、開けない名前は分ける', () => {
    expect(looksSame('ＡＯＩ', 'AOI')).toBe(true);
    expect(looksSame('か\u200B\u3099', 'が')).toBe(true);
    expect(looksSame('あおい', 'あおいろ')).toBe(false);
    expect(looksSame(null, 'あおい')).toBe(false);
    expect(looksSame(null, null)).toBe(true);
  });

  it('絵文字をつなぐ文字は、入れた名前にも、届いた名前にも残す', () => {
    const family = 'みどり家👨\u200D👩\u200D👧';
    expect([parseHouseholdName(family), shownHouseholdName(family)]).toEqual([family, family]);
  });

  it('前後の空白を除き、1 行にする', () => {
    expect(parseHouseholdName('  みどり家\n')).toBe('みどり家');
    expect(parseHouseholdName('あおい\r\nそら')).toBe('あおい そら');
    expect(parseHouseholdName('あおい\u202eそら')).toBe('あおい そら');
  });

  it('40 文字まで', () => {
    expect(parseHouseholdName('あ'.repeat(40))).toBe('あ'.repeat(40));
    expect(parseHouseholdName('あ'.repeat(41))).toBeUndefined();
  });

  it.each(['', '  ', '\n', '\u200b', '\u3164', '\u2800', 'あ\ud800'])('%j を断る', (input) => {
    expect(parseHouseholdName(input)).toBeUndefined();
  });

  it('届いた名前は、長くても壊れていても、出せる形にする', () => {
    expect(shownHouseholdName('あおい\u202e\nそら')).toBe('あおい そら');
    expect(shownHouseholdName('あ'.repeat(1000))).toBe('あ'.repeat(40));
    // 絵文字の途中で切れても、壊れた文字を残さない
    expect(shownHouseholdName(`${'あ'.repeat(39)}🍵`)).toBe('あ'.repeat(39));
    expect(shownHouseholdName('あ\ud800い')).toBe('あい');
    expect(shownHouseholdName('\u200b')).toBeUndefined();
  });
});

describe('できること', () => {
  // docs/stage-5.md の「言葉と権限」の表
  it.each<[Exclude<HouseholdAction, OwnedAction>, boolean, boolean, boolean]>([
    ['view', true, true, true],
    ['change', true, true, false],
    ['invite', true, false, false],
    ['approve', true, false, false],
    ['remove', true, false, false],
    ['change-role', true, false, false],
    ['replace-key', true, false, false],
    ['rename', true, false, false],
    ['disband', true, false, false],
    ['configure-agents', true, false, false],
    ['hand-over', true, false, false],
    ['answer-handover', false, true, false],
    ['choose-successor', true, false, false],
    ['take-over', false, true, false],
    ['leave', false, true, true],
  ])('%s は、オーナー %s・編集できる人 %s・見るだけの人 %s', (action, manager, edit, view) => {
    expect(canInHousehold('manager', action)).toBe(manager);
    expect(canInHousehold('edit', action)).toBe(edit);
    expect(canInHousehold('view', action)).toBe(view);
  });

  it.each<OwnedAction>(['move', 'erase'])(
    '%s は、オーナーのほかは、編集できる人が自分で入れたものだけ',
    (action) => {
      expect(canWithProduct('manager', action, false)).toBe(true);
      expect(canWithProduct('manager', action, true)).toBe(true);
      expect(canWithProduct('edit', action, true)).toBe(true);
      expect(canWithProduct('edit', action, false)).toBe(false);
      // 「見るだけ」に下げられた人は、自分が入れたものでもできない
      expect(canWithProduct('view', action, true)).toBe(false);
      expect(canWithProduct('view', action, false)).toBe(false);
    },
  );
});
