import { describe, expect, it } from 'vitest';
import {
  canInHousehold,
  canWithProduct,
  type HouseholdAction,
  type OwnedAction,
  parseHouseholdName,
  shownHouseholdName,
} from './index.ts';

describe('名前', () => {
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
  // docs/stage-5.md の「言葉と決まり」の表
  it.each<[Exclude<HouseholdAction, OwnedAction>, boolean, boolean]>([
    ['use-products', true, true],
    ['move-in', true, true],
    ['invite', true, false],
    ['approve', true, false],
    ['remove', true, false],
    ['replace-key', true, false],
    ['rename', true, false],
    ['disband', true, false],
    ['configure-agents', true, false],
    ['allow-agents', true, true],
    ['hand-over', true, false],
    ['answer-handover', false, true],
    ['leave', false, true],
  ])('%s は、管理者 %s・メンバー %s', (action, manager, member) => {
    expect(canInHousehold('manager', action)).toBe(manager);
    expect(canInHousehold('member', action)).toBe(member);
  });

  it.each<OwnedAction>(['move-out', 'erase'])(
    '%s は、管理者のほかは、自分が入れたものだけ',
    (action) => {
      expect(canWithProduct('manager', action, false)).toBe(true);
      expect(canWithProduct('manager', action, true)).toBe(true);
      expect(canWithProduct('member', action, true)).toBe(true);
      expect(canWithProduct('member', action, false)).toBe(false);
    },
  );
});
