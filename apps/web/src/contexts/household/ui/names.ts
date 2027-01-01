import { looksLikeWord } from '@torisetsu/domain/household';
import type { Departure, Gone, Household } from '../application/state.ts';

// 保管庫と人の名前を出す文。最初に読む画面 (bars.tsx) でも使うので、後から読む画面だけの文は messages.ts に置く

export const UNKNOWN_NAME = '名前を開けない人';
/** 自分だけの保管庫の名前 */
export const PERSONAL_NAME = '自分';

/** 「キャンプの保管庫」。名前を開けなければ「共有の保管庫」 */
export function vaultTitle({ name }: Pick<Household, 'name'>): string {
  if (name === null) return '共有の保管庫';
  return name.endsWith('保管庫') ? name : `${sharedVaultName(name)}の保管庫`;
}

/** 共有の保管庫も「自分」と名付けられるので、自分だけの保管庫と見分けられるようにする */
export const sharedVaultName = (name: string): string =>
  looksLikeWord(name, PERSONAL_NAME) ? `${PERSONAL_NAME}（共有）` : name;

/** 「あおいさんとはるかさん」 */
export const namesText = (names: readonly (string | null)[]): string =>
  names.map((name) => (name === null ? UNKNOWN_NAME : `${name}さん`)).join('と');

export const CONFIRMED_NAME = '確かめたときの名前';

/** 「そらさん（確かめたときの名前：うみ）が抜けました。」。印だけが付いていて、だれかが分からなければ空 */
export const leftText = ({ left }: Pick<Household, 'left'>): string => {
  const names = left.map((gone) => {
    if (!isRenamed(gone)) return namesText([gone.name]);
    const { name, confirmedName } = gone;
    return name === null
      ? namesText([confirmedName])
      : `${namesText([name])}（${CONFIRMED_NAME}：${confirmedName}）`;
  });
  return names.length > 0 ? `${names.join('と')}が抜けました。` : '';
};

/** 確かめたときと、いまの名前が違う */
export const isRenamed = (
  member: Pick<Gone, 'name' | 'confirmedName'>,
): member is { name: string | null; confirmedName: string } =>
  member.confirmedName !== null && member.confirmedName !== member.name;

/** もう入っていない保管庫について、いちばん先に伝えること */
export function departedText({ name, reason }: Departure): string {
  const title = vaultTitle({ name });
  switch (reason) {
    case 'left':
      return `${title}から抜けました。中のものは、この端末からも消しました。`;
    case 'disbanded':
    case 'account-deleted':
      return `${title}はなくなりました。中のものは、この端末からも消しました。`;
    default:
      return `${title}から外れました。中のものは、この端末からも消しました。`;
  }
}
