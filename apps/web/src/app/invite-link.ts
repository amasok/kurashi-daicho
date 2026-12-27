import { JOIN_PATH } from '../contexts/household/ui/navigation.ts';

/** 招待のリンクの場所。秘密は `#` の後ろにあり、サーバーには届かない */
const INVITE_PATH = '/join';

export const inviteLink = (secret: string): string =>
  `${window.location.origin}${INVITE_PATH}#${secret}`;

/**
 * 招待のリンクで開いたなら、`#` の後ろを取り出し、アドレス欄と履歴から消す
 * @returns 招待のリンクでなければ null
 */
export function takeInviteLink(): string | null {
  const { pathname, hash } = window.location;
  if (pathname !== INVITE_PATH) return null;
  window.history.replaceState(null, '', JOIN_PATH);
  return hash;
}
