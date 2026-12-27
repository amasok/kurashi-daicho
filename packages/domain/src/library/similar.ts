import type { NewerProduct, Product } from './product.ts';
import { fold } from './search.ts';

type Named = Pick<Product | NewerProduct, 'name' | 'model'>;

/** 記号だけの型番 (「-」など) は、ないのと同じ */
const foldedModel = ({ model }: Named): string => (model === undefined ? '' : fold(model));

/**
 * 同じ製品かもしれないものを見分ける。比べ方は、画面の検索と同じ (docs/stage-4.md)。
 * 両方に型番があれば型番だけ、なければ名前で比べる
 * @returns いまある製品 1 つと比べる関数。何度も使うので、比べる形にするのは 1 度だけにする
 */
export function similarTo(candidate: Named): (product: Named) => boolean {
  const [name, model] = [fold(candidate.name), foldedModel(candidate)];
  return (product) => {
    const other = foldedModel(product);
    if (model !== '' && other !== '') return model === other;
    const otherName = fold(product.name);
    // 記号だけの名前は空になる。空の文字は、どの名前にも含まれてしまう
    if (name === '' || otherName === '') {
      return candidate.name.normalize('NFKC') === product.name.normalize('NFKC');
    }
    return name.includes(otherName) || otherName.includes(name);
  };
}
