import { type Kind, KINDS } from '@torisetsu/domain/library';
import { BackBar, Heading } from './parts.tsx';
import { ProductPicture } from './pictures.tsx';
import { useReminders } from './reminders.tsx';

/** 選べる種類と、その例 */
const EXAMPLES: Record<Kind, string> = {
  product: '保証・説明書',
  car: '車検・保険・税',
  home: '火災保険・点検・税',
  contract: 'サブスク・保険・ローン',
  person: '免許・パスポート',
  supply: '洗剤・電池・紙類',
  todo: '植木に水をやる',
};

/** 登録するものの種類を選ぶ。使っていない種類も、ここでは全部を出す */
export function KindChoice({
  onBack,
  onChoose,
}: {
  onBack: () => void;
  onChoose: (kind: Kind) => void;
}) {
  const { state } = useReminders();
  const kinds = (Object.keys(EXAMPLES) as Kind[]).filter(
    (kind) => kind !== 'todo' || state.enabled,
  );
  return (
    <>
      <BackBar title={<Heading>何を登録しますか</Heading>} onBack={onBack} />
      <main className="column screen product-form">
        <div className="kinds">
          {kinds.map((kind) => (
            <button
              key={kind}
              type="button"
              onClick={() => {
                onChoose(kind);
              }}
            >
              <ProductPicture name="" kind={kind} width={64} />
              <strong>{KINDS[kind].name}</strong>
              <span>{EXAMPLES[kind]}</span>
            </button>
          ))}
        </div>
        <p className="aside">種類は、後から変えられません。</p>
      </main>
    </>
  );
}
