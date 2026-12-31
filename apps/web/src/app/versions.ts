/** `vX.Y.Z` を数で比べる。0.10.0 は 0.9.0 より新しい */
export type Version = readonly [major: number, minor: number, patch: number];

const SHAPE = /^v(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

/** @returns 出した版の形でなければ null。開発環境のコミットの番号や `dev` も null */
export function parseVersion(text: string): Version | null {
  const [, major, minor, patch] = SHAPE.exec(text) ?? [];
  return major && minor && patch ? [Number(major), Number(minor), Number(patch)] : null;
}

/** @returns `a` が新しければ正、古ければ負 */
export const compareVersions = (a: Version, b: Version): number =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
