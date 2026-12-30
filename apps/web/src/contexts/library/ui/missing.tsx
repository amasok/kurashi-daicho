import { type ProductEntry, isDeleted } from '../application/state.ts';
import type { ScreenProps } from './library-screens.tsx';
import { LOCKED, nounOf } from './messages.ts';
import { DELETED_PATH } from './navigation.ts';
import { BackBar, Heading } from './parts.tsx';

/** 消したか、直せないか、まだ受け取っていないか、ない */
export function Missing({
  state,
  entry,
  navigation: { Link },
  onBack,
}: Pick<ScreenProps, 'state' | 'navigation'> & {
  entry: ProductEntry | null;
  onBack: () => void;
}) {
  return (
    <>
      <BackBar onBack={onBack} />
      <main className="column screen">
        {entry?.locked && !isDeleted(entry) ? (
          <>
            <Heading key="locked">いまは直せません</Heading>
            <p className="text">{LOCKED[entry.locked]}</p>
          </>
        ) : entry ? (
          <>
            <Heading key="deleted">この{nounOf(entry.product)}は消してあります</Heading>
            <p className="text">
              <Link to={DELETED_PATH}>「消したもの」</Link>から戻せます。
            </p>
          </>
        ) : state.complete ? (
          <Heading key="missing">この記録は見つかりません</Heading>
        ) : (
          <p role="status" className="aside">
            まだ読み込めていません。
          </p>
        )}
      </main>
    </>
  );
}
