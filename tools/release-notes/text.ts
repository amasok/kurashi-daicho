import type { ReleaseNote } from '../../apps/web/src/app/release-notes.ts';
import { parseVersion } from '../../apps/web/src/app/versions.ts';

const SECTIONS = [
  ['added', 'できるようになったこと'],
  ['fixed', '直したこと'],
  ['notes', '知っておいてほしいこと'],
] as const;

/**
 * GitHub の Release の文。
 * 版の形・その版の分・出した日・中身のどれかがなければ、例外にする
 */
export function releaseText(notes: readonly ReleaseNote[], version: string): string {
  if (!parseVersion(version)) throw new Error('版は vX.Y.Z の形で渡してください');
  const note = notes.find((one) => one.version === version);
  if (!note) throw new Error(`${version} の分がありません`);
  if (note.date === null) throw new Error(`${version} の出した日 (date) がありません`);
  const sections = SECTIONS.flatMap(([key, name]) => {
    const items = note[key] ?? [];
    return items.length > 0
      ? [[`**${name}**`, ...items.map((item) => `- ${item}`)].join('\n')]
      : [];
  });
  if (sections.length === 0) throw new Error(`${version} の中身がありません`);
  return sections.join('\n\n');
}
