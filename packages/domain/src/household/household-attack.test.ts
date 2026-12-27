// 壊しにいく側のテスト。名前は、ほかの人の端末が好きな文字列を書ける
import { describe, expect, it } from 'vitest';
import {
  canInHousehold,
  canWithProduct,
  type HouseholdAction,
  type HouseholdRole,
  MAX_HOUSEHOLD_NAME_LENGTH,
  type OwnedAction,
  parseHouseholdName,
  shownHouseholdName,
} from './index.ts';

/** 名前に残してはいけない文字。改行・制御・行の区切り・向きを変える文字・壊れたサロゲート */
const FORBIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}\p{Surrogate}]/u;

function expectSafe(input: string) {
  for (const name of [parseHouseholdName(input), shownHouseholdName(input)]) {
    if (name === undefined) continue;
    expect(name).not.toMatch(FORBIDDEN);
    expect(name.length).toBeLessThanOrEqual(MAX_HOUSEHOLD_NAME_LENGTH);
    expect(name).toBe(name.trim());
    expect(name).not.toBe('');
    // 置いた名前は、もう一度入れても、出しても変わらない
    expect(parseHouseholdName(name)).toBe(name);
    expect(shownHouseholdName(name)).toBe(name);
  }
}

describe('名前', () => {
  it('危ない文字は、どこに何個あっても残らない', () => {
    const forbidden: string[] = [];
    for (let code = 0; code <= 0xffff; code++) {
      const letter = String.fromCharCode(code);
      if (FORBIDDEN.test(letter)) forbidden.push(letter);
    }
    for (const letter of forbidden) {
      for (const input of [letter, `${letter}あ${letter}`, `あ${letter.repeat(3)}い`]) {
        expectSafe(input);
      }
    }
  });

  it.each([
    '\u00ad',
    '\u034f',
    '\u115f\u1160',
    '\u180e',
    '\u200b\u200c\u200d',
    '\u2060\u2064',
    '\u2800\u2800',
    '\u3000',
    '\ufe0f',
    '\ufeff',
    '\uffa0',
    '\ue000',
    '\u{1d159}',
    '\u{1d173}',
    '\u{e0041}\u{e007f}',
    '\udc00\ud800',
  ])('目に見えない %j だけの名前は、入れられず、出さない', (input) => {
    expect(parseHouseholdName(input)).toBeUndefined();
    expect(shownHouseholdName(input)).toBeUndefined();
  });

  it('長さの境目。空白を除いた後の、UTF-16 の長さで数える', () => {
    const forty = 'a'.repeat(40);
    expect(parseHouseholdName(`${' '.repeat(100)}${forty}\n`)).toBe(forty);
    expect(parseHouseholdName('🍵'.repeat(20))).toBe('🍵'.repeat(20));
    expect(parseHouseholdName('🍵'.repeat(21))).toBeUndefined();
    expect(parseHouseholdName(`a${'\u0301'.repeat(40)}`)).toBeUndefined();
    // 続く空白は 1 つになってから数える
    expect(parseHouseholdName(`${'a'.repeat(20)}${' \n'.repeat(50)}${'b'.repeat(19)}`)).toBe(
      `${'a'.repeat(20)} ${'b'.repeat(19)}`,
    );
  });

  it.each([
    `${'a'.repeat(39)} b`,
    `${'a'.repeat(39)}\u{1f468}\u200d\u{1f469}`,
    `a${'🍵'.repeat(30)}`,
    `${' '.repeat(50)}そら`,
    `\udc00${'あ'.repeat(50)}`,
    `${'\u200b'.repeat(50)}そら`,
    `そら${'\u0301'.repeat(1000)}`,
  ])('届いた %j を切っても、決まりに合う形になる', (input) => {
    expectSafe(input);
  });

  it('途中で切れた絵文字があっても、前の文字は出す', () => {
    expect(shownHouseholdName(`a${'🍵'.repeat(30)}`)).toBe(`a${'🍵'.repeat(19)}`);
  });

  it('長い空白の並びでも、すぐに返る', () => {
    const input = `${' \u202e'.repeat(200_000)}a`;
    expect(parseHouseholdName(input)).toBe('a');
  });
});

describe('できることの表に、知らない値を渡す', () => {
  const roles = ['', 'owner', 'Manager', 'toString', 'constructor', '__proto__'];
  const actions: Exclude<HouseholdAction, OwnedAction>[] = [
    'use-products',
    'invite',
    'approve',
    'remove',
    'replace-key',
    'disband',
    'hand-over',
    'leave',
  ];

  it.each(roles)('役割が %j なら、何もできない', (role) => {
    for (const action of actions) {
      expect(canInHousehold(role as HouseholdRole, action)).toBe(false);
    }
    expect(canWithProduct(role as HouseholdRole, 'erase', true)).toBe(false);
    expect(canWithProduct(role as HouseholdRole, 'move-out', true)).toBe(false);
  });

  it('入れた人によって変わる操作は、入れた人を聞かない関数では、メンバーに許さない', () => {
    for (const action of ['erase', 'move-out']) {
      expect(canInHousehold('member', action as 'leave')).toBe(false);
    }
  });
});
