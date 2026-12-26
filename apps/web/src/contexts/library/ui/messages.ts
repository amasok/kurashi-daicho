import type { CalendarDate, Product, Warranty } from '@torisetsu/domain/library';
import type { InputItem } from '../application/product-input.ts';
import type { WriteProblem } from '../application/state.ts';

/** 失敗の文。入力した値は入れない */
const PROBLEMS: Record<WriteProblem, string> = {
  unreachable: 'つながりませんでした。電波を確かめて、もう一度押してください。',
  'too-many-requests': '短い間に何度も送ったので、少し止めています。1 分ほど待ってください。',
  'daily-limit':
    '今日は、書き込める回数に達しました。日本時間の朝 9 時を過ぎてから、もう一度試してください。消すことはできます。',
  closed: 'いまは使えません。',
  unauthenticated: 'ログインが切れました。もう一度ログインしてください。',
  'read-only': 'このアカウントは、見ることだけができます。',
  'version-conflict': 'ほかの端末で変わっていました。もう一度押してください。',
  'generation-changed': 'サーバーのデータが入れ替わりました。もう一度押してください。',
  'too-many-products':
    '登録できる数に達しました。使わないものを消してから、設定の「消したもの」で完全に消すと、また登録できます。',
  'storage-full':
    '保存できる量に達しました。使わないものを消してから、設定の「消したもの」で完全に消すと、また保存できます。',
  trouble: 'うまくいきませんでした。少し待って、もう一度押してください。',
  changed: 'ほかの端末で変わっていました。新しい内容を確かめてから、もう一度押してください。',
  locked: 'この画面では、この製品を変えられません。アプリを新しくしてください。',
  'too-large': '入れた内容が多すぎて、保存できません。',
  invalid: '入れた内容を確かめてください。',
};

export const problemText = (problem: WriteProblem): string => PROBLEMS[problem];

/** 消すときは、空きがあっても断られることがある */
export const removalProblemText = (problem: WriteProblem): string =>
  problem === 'storage-full'
    ? '消した印を付ける場所がありません。設定の「消したもの」から何かを完全に消すと、消せるようになります。'
    : PROBLEMS[problem];

/** 端末の時差で日がずれないように、文字列のまま直す */
export function dateText(date: CalendarDate): string {
  const [year, month, day] = date.split('-').map(Number);
  return `${String(year)}年${String(month)}月${String(day)}日`;
}

export const WARRANTY_NAMES: Record<Warranty['type'], string> = {
  maker: 'メーカー保証',
  extended: '延長保証',
};

export const ITEM_NAMES: Record<InputItem, string> = {
  name: '製品の名前',
  maker: 'メーカー',
  model: '型番',
  purchasedOn: '購入日',
  warranties: '保証',
};

export function monthsText(months: number): string {
  const [years, rest] = [Math.floor(months / 12), months % 12];
  return [years > 0 && `${String(years)} 年`, rest > 0 && `${String(rest)} か月`]
    .filter(Boolean)
    .join(' ');
}

/** ほかの端末で変わった内容の、1 つの項目 */
export function itemText(product: Product, item: InputItem): string {
  if (item === 'purchasedOn') return product.purchasedOn ? dateText(product.purchasedOn) : 'なし';
  if (item !== 'warranties') return product[item] ?? 'なし';
  const warranties = product.warranties.map((warranty) => {
    const starts = warranty.startsOn ? `${dateText(warranty.startsOn)}から ` : '';
    const ends =
      warranty.endsOn === undefined
        ? monthsText(warranty.months)
        : `${dateText(warranty.endsOn)}まで`;
    return `${WARRANTY_NAMES[warranty.type]} ${starts}${ends}`;
  });
  return warranties.join('、') || 'なし';
}

export const productTitle = ({ name, model }: Pick<Product, 'name' | 'model'>): string =>
  model === undefined ? name : `${name} ${model}`;
