import { expect, it } from 'vitest';
import { isSameName, similarTo } from './similar.ts';

const similar = (
  [name, model]: readonly [string, string?],
  [otherName, otherModel]: readonly [string, string?],
) =>
  similarTo({ name, ...(model !== undefined && { model }) })({
    name: otherName,
    ...(otherModel !== undefined && { model: otherModel }),
  });

it.each([
  // 両方に型番があれば、型番だけで決める。そろえ方は検索と同じ
  [['ほしぞら炊飯器', 'HZ-100'], ['炊飯ジャー', 'ｈｚ１００'], true],
  [['ほしぞら炊飯器', 'HZ-100'], ['ほしぞら炊飯器', 'HZ-200'], false],
  [['ほしぞら炊飯器', 'HZ-10'], ['ほしぞら炊飯器', 'HZ-100'], false],
  // どちらかになければ、名前が同じか、片方がもう片方を含む
  [['ほしぞら炊飯器', 'HZ-100'], ['ホシゾラ 炊飯器'], true],
  [['炊飯器'], ['ほしぞら炊飯器', 'HZ-100'], true],
  [['ほしぞら炊飯器'], ['炊飯器'], true],
  [['炊飯器'], ['加湿器'], false],
  // 記号だけの型番は、ないのと同じ。記号だけの名前は、ほかのすべてと似ていることにしない
  [['炊飯器', '-'], ['炊飯器', 'HZ-100'], true],
  [['炊飯器', '-'], ['加湿器', '-'], false],
  [['--'], ['加湿器'], false],
  [['--'], ['--'], true],
  [['炊飯器', '?'], ['炊飯器', 'HZ-100'], true],
  [['・'], ['ほしぞら・炊飯器'], false],
  // 見えない文字は、ないのと同じ
  [['ほしぞら\u00AD炊\u200B飯器'], ['ほしぞら炊飯器'], true],
] as const)('%j と %j', (candidate, other, expected) => {
  expect(similar(candidate, other)).toBe(expected);
  expect(similar(other, candidate)).toBe(expected);
});

it.each([
  ['架空の洗剤', '架空の 洗剤', true],
  ['ＡＢＣ', 'abc', true],
  ['架空の洗剤', '架空の洗剤 詰め替え', false],
  ['架空の洗剤', '-', false],
  ['-', '?', false],
  ['-', '-', true],
])('同じ名前か: %s と %s は %s', (a, b, same) => {
  expect([isSameName(a, b), isSameName(b, a)]).toEqual([same, same]);
});
