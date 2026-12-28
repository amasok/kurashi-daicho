import { describe, expect, it } from 'vitest';
import { createTrail } from '../src/app/motion/trail.ts';

const isTop = (path: string) => ['/', '/list', '/settings'].includes(path);
const trail = (start = '/') => createTrail<string>(isTop, start);

describe('画面の移り方', () => {
  it('先の画面へは進み、戻ると逆に動く', () => {
    const steps = trail();
    expect(steps.move('/a', 'push')).toBe('forward');
    expect(steps.move('/a/edit', 'push')).toBe('forward');
    expect(steps.move('/a', 'pop')).toBe('back');
    expect(steps.move('/', 'pop')).toBe('back');
    expect(steps.move('/a', 'pop')).toBe('forward');
  });

  it('タブの切り替えは、戻るときも動かさない', () => {
    const steps = trail();
    expect(steps.move('/a', 'push')).toBe('forward');
    expect(steps.move('/list', 'push')).toBe('none');
    expect(steps.move('/a', 'pop')).toBe('none');
    expect(steps.move('/', 'pop')).toBe('back');
  });

  it('履歴に足して戻る画面は、戻る動きにし、ブラウザの「戻る」では逆に動く', () => {
    const steps = trail('/settings');
    steps.move('/settings/security', 'push');
    expect(steps.move('/settings', 'push', true)).toBe('back');
    expect(steps.move('/settings/security', 'pop')).toBe('forward');
    expect(steps.move('/settings', 'pop')).toBe('back');
  });

  it('差し替えは、上の画面へ移るときだけ戻る動きにする', () => {
    const steps = trail('/settings');
    steps.move('/settings/vaults/x', 'push');
    steps.move('/settings/vaults/x/invite', 'push');
    expect(steps.move('/settings/vaults/x', 'replace')).toBe('back');
    // 同じ画面が 2 つ続くので、見た目は変わらない
    expect(steps.move('/settings/vaults/x', 'pop')).toBe('none');
    expect(steps.move('/settings', 'pop')).toBe('back');
    steps.move('/new', 'push');
    expect(steps.move('/a', 'replace')).toBe('none');
    expect(steps.move('/settings', 'pop')).toBe('back');
  });

  it('知らない所へ移ったら、動かさずに控えを作り直す', () => {
    const steps = trail('/a');
    expect(steps.move('/b', 'pop')).toBe('none');
    expect(steps.move('/c', 'push')).toBe('forward');
    expect(steps.move('/b', 'pop')).toBe('back');
    // 読み直した後でも、アプリの「戻る」で戻ったことは分かる
    expect(steps.move('/', 'pop', true)).toBe('back');
  });

  it('先へ進むときに残したものを、戻るまで持つ。古いものは捨てる', () => {
    const steps = trail();
    steps.move('/p0', 'push');
    steps.leave('はじめ');
    expect(steps.before()).toBe('はじめ');
    steps.move('/', 'pop');
    expect(steps.left()).toBe('はじめ');
    for (let index = 0; index < 9; index += 1) {
      steps.move(`/p${String(index)}`, 'push');
      steps.leave(String(index));
    }
    for (let index = 7; index >= 0; index -= 1) steps.move(`/p${String(index)}`, 'pop');
    expect(steps.before()).toBeNull();
  });

  it('残したものは、まとめて捨てられる。同じ道の前の画面のものは使わない', () => {
    const steps = trail();
    steps.move('/a', 'push');
    steps.leave('はじめ');
    steps.forget();
    expect(steps.before()).toBeNull();
    steps.move('/b', 'push');
    steps.leave('a');
    steps.move('/a', 'replace');
    expect(steps.before()).toBeNull();
  });
});
