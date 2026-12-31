import { describe, expect, it } from 'vitest';
import { RELEASE_NOTES, type ReleaseNote } from '../src/app/release-notes.ts';
import { shownNotes } from '../src/app/shown-notes.ts';
import { compareVersions, parseVersion, type Version } from '../src/app/versions.ts';

const versionsIn = (notes: readonly ReleaseNote[]) => notes.map(({ version }) => version);

describe('書いてあるもの', () => {
  it('v0.1.0 から、新しい順に、重ならずに並ぶ', () => {
    const versions = RELEASE_NOTES.map(({ version }) => parseVersion(version));
    expect(versions).not.toContain(null);
    for (const [index, version] of versions.slice(1).entries()) {
      expect(compareVersions(versions[index] as Version, version as Version)).toBeGreaterThan(0);
    }
    expect(RELEASE_NOTES.at(-1)?.version).toBe('v0.1.0');
  });

  it('出した日が空なのは、いちばん新しい版だけ。日付は、あとの版ほど新しい', () => {
    const dates = RELEASE_NOTES.slice(RELEASE_NOTES[0]?.date === null ? 1 : 0).map((n) => n.date);
    for (const date of dates) {
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(date ?? '').toISOString().slice(0, 10)).toBe(date);
    }
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it.each(RELEASE_NOTES)('$version の文は、短く、重ならず、印や番地が残っていない', (note) => {
    const items = [note.added, note.fixed, note.notes].flatMap((list) => list ?? []);
    expect(items.length).toBeGreaterThan(0);
    expect(new Set(items).size).toBe(items.length);
    for (const item of items) {
      expect(item.length).toBeLessThanOrEqual(80);
      expect(item).not.toMatch(/^\s|\s$|\*\*|`|https?:|@|#\d|。$|\n/);
    }
  });
});

describe('画面に出す分', () => {
  const note = (version: string, date: string | null = '2026-01-01') => ({ version, date });
  const notes = [note('v0.11.0', null), note('v0.10.0'), note('v0.9.0')];

  it.each(['dev', '0123456789ab'])('開発環境 (%s) では、次の版も出す', (current) => {
    expect(versionsIn(shownNotes(notes, current))).toEqual(['v0.11.0', 'v0.10.0', 'v0.9.0']);
  });

  it('本番では、いまの版までを出す', () => {
    expect(versionsIn(shownNotes(notes, 'v0.10.0'))).toEqual(['v0.10.0', 'v0.9.0']);
    expect(versionsIn(shownNotes(notes, 'v0.9.0'))).toEqual(['v0.9.0']);
  });

  it('本番では、出した日のないものを、いまの版でも出さない', () => {
    expect(versionsIn(shownNotes(notes, 'v0.11.0'))).toEqual(['v0.10.0', 'v0.9.0']);
  });
});
