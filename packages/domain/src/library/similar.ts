import type { NewerProduct, Product } from './product.ts';
import { fold } from './search.ts';

type Named = Pick<Product | NewerProduct, 'name' | 'model'>;

/** 比べる形。文字も数字もなければ空にする */
function comparable(text: string): string {
  const folded = fold(text);
  return /[\p{L}\p{N}]/u.test(folded) ? folded : '';
}

/** 記号だけの型番 (「-」や「?」など) は、ないのと同じ */
const comparableModel = ({ model }: Named): string =>
  model === undefined ? '' : comparable(model);

/**
 * 同じ製品かもしれないものを見分ける。比べ方は、画面の検索と同じ (docs/stage-4.md)。
 * 両方に型番があれば型番だけ、なければ名前で比べる
 * @returns いまある製品 1 つと比べる関数。何度も使うので、比べる形にするのは 1 度だけにする
 */
export function similarTo(candidate: Named): (product: Named) => boolean {
  const [name, model] = [comparable(candidate.name), comparableModel(candidate)];
  return (product) => {
    const other = comparableModel(product);
    if (model !== '' && other !== '') return model === other;
    const otherName = comparable(product.name);
    // 記号だけの名前は空になる。空の文字は、どの名前にも含まれてしまう
    if (name === '' || otherName === '') {
      return candidate.name.normalize('NFKC') === product.name.normalize('NFKC');
    }
    return name.includes(otherName) || otherName.includes(name);
  };
}

/** 名前が同じか。比べ方は `similarTo` と同じで、片方がもう片方を含むだけなら、同じとしない */
export function isSameName(a: string, b: string): boolean {
  const name = comparable(a);
  return name === '' ? a.normalize('NFKC') === b.normalize('NFKC') : name === comparable(b);
}
