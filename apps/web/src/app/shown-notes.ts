import type { ReleaseNote } from './release-notes.ts';
import { compareVersions, parseVersion } from './versions.ts';

/**
 * 画面に出す分。出した版では、まだ出していないものと、いまより新しいものを除く。
 * 開発環境 (版の形でないもの) では、次の版の分も出す
 */
export function shownNotes(notes: readonly ReleaseNote[], current: string): readonly ReleaseNote[] {
  const running = parseVersion(current);
  if (!running) return notes;
  return notes.filter(({ version, date }) => {
    const found = parseVersion(version);
    return date !== null && found !== null && compareVersions(found, running) <= 0;
  });
}
