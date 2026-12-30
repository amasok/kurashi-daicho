import { isEqual } from '@torisetsu/domain/library';
import { useState } from 'react';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';

import { type Navigation, productPath } from './navigation.ts';
import { useShown } from './parts.tsx';

// 記録を 1 つ開いて直す画面の、どれにも同じ決まり。別々に使えるので、違う決まりが要る画面は、使わずに自分で書く。
// 何を探すか、開けないときの文、入力の欄は、画面ごとに決める

/** 直してよいもの。消してあるか、読めない変更があるか、なければ null。そのときは `Missing` を出す */
export const editable = (entry: ProductEntry | null): ProductEntry | null =>
  entry && !isDeleted(entry) && entry.locked === null ? entry : null;

/** 直す画面から、入力の部品に渡すもの */
export interface Editing {
  /** 見せているものが、ほかで変わった */
  readonly isMoved: boolean;
  /** 自分の保存を、ほかで変わったことにしない */
  readonly saveBy: (save: () => Promise<WriteProblem | null>) => Promise<WriteProblem | null>;
  readonly onBack: () => void;
  /** 保存か削除の後に戻る。待つ間にほかの画面へ移っていたら、引き戻さない */
  readonly onDone: () => void;
}

/**
 * 直すものを見張り、製品の画面へ戻る。消したものの入力の部品は先に消えるので、その外側で使う。
 * ほかで変わったら新しい内容から入れ直してもらうように、入力の部品の `key` は、直すものから作る
 * @param found 直すもの。足すときと、なくなったときは undefined
 */
export function useEditing(
  { entry, navigation }: { entry: ProductEntry | null; navigation: Pick<Navigation, 'goBack'> },
  found: object | undefined,
): Editing {
  const shown = useShown();
  const start = useStart(found);
  const onBack = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  return {
    ...start,
    onBack,
    onDone: () => {
      if (shown()) onBack();
    },
  };
}

/** 直し始めたときのもの。ほかで変わったら `isMoved` にする。自分の保存で変わったときは、知らせない */
function useStart(found: object | undefined): Pick<Editing, 'isMoved' | 'saveBy'> {
  const [start, setStart] = useState(found);
  const [saving, setSaving] = useState(false);
  if (!start && found) setStart(found);
  return {
    isMoved: !saving && found !== undefined && start !== undefined && !isEqual(found, start),
    saveBy: async (save) => {
      setSaving(true);
      const problem = await save();
      if (problem) setSaving(false);
      return problem;
    },
  };
}

/** ほかの画面か端末で変わったので、入力を作り直した */
export const Moved = () => (
  <p role="alert" className="note">
    ほかの画面か端末で変わっていました。新しい内容に替えました。
  </p>
);
