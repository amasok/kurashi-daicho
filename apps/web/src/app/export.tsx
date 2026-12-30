import { oneLine } from '@torisetsu/domain/library';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { HouseholdState } from '../contexts/household/index.ts';
import type { Identity, IdentityState, OpenedAccount } from '../contexts/identity/index.ts';
import { ProblemText } from '../contexts/identity/ui/parts.tsx';
import { useRemote } from '../contexts/identity/ui/use-remote.ts';
import { RecoveryKeyForm } from '../contexts/identity/ui/unlock.tsx';
import { distinctNames, type Library, type LibraryState } from '../contexts/library/index.ts';
import { ExportScreen } from '../contexts/library/ui/export.tsx';
import { vaultName } from '../contexts/library/ui/messages.ts';
import type { Navigation } from '../contexts/library/ui/navigation.ts';
import { joinedVaults } from '../contexts/vault/index.ts';

/** 復旧キーを入れてもらっている間の、答えの返し先 */
type AskState = ((isConfirmed: boolean) => void) | null;

/** すべての書き出し。始める前に、パスキーか復旧キーで、本人が鍵を開けることを確かめる */
export function ExportPage({
  identity,
  library,
  navigation,
  account,
  state,
  products,
  household: { list },
  online,
}: {
  identity: Identity;
  library: Library;
  navigation: Navigation;
  account: OpenedAccount;
  state: IdentityState;
  products: LibraryState;
  household: HouseholdState;
  online: boolean;
}) {
  const canUsePasskey = useRemote(identity.keys.canUsePasskey, online) === true;
  /** 復旧キーを入れてもらっている。答えを、書き出しに返す */
  const [asking, setAsking] = useState<AskState>(null);
  /** ここで試した。前の画面の失敗は出さない */
  const [tried, setTried] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    // 入力の画面は消えるので、押したボタンへ戻す
    if (!asking && wasAsking.current) {
      page.current?.querySelector<HTMLButtonElement>('.section button:last-of-type')?.focus();
    }
    wasAsking.current = asking !== null;
  }, [asking]);
  const found = typeof list === 'object' ? list.households : [];
  const ids = joinedVaults(account.vaults, account.households).map(({ id }) => id);
  const names = ids.map((id, index) => {
    const name = index === 0 ? undefined : found.find((one) => one.id === id)?.name;
    return vaultName({ isPersonal: index === 0, name: name == null ? null : oneLine(name) });
  });
  const labels = distinctNames(names);
  const answer = (isConfirmed: boolean) => {
    asking?.(isConfirmed);
    setAsking(null);
    setTried(false);
  };
  const recovery = {
    label: '復旧キーで確かめて書き出す',
    isMain: !canUsePasskey,
    confirm: () =>
      new Promise<boolean>((resolve) => {
        setTried(false);
        setAsking(() => resolve);
      }),
  };
  const passkey = {
    label: 'パスキーで確かめて書き出す',
    isMain: true,
    confirm: () => {
      setTried(true);
      return identity.keys.confirm('passkey');
    },
  };
  const problem: ReactNode = <ProblemText problem={tried && !asking ? state.problem : null} />;
  return (
    <>
      {/* 書き出しの途中なので、隠すだけで残す */}
      <div ref={page} className="covered" hidden={asking !== null}>
        <ExportScreen
          library={library}
          state={products}
          navigation={navigation}
          online={online}
          vaults={ids.map((id, index) => ({
            ...{ id, name: names[index] ?? '', label: labels[index] ?? '' },
          }))}
          locked={found.some(({ id }) => !ids.includes(id))}
          confirms={canUsePasskey ? [passkey, recovery] : [recovery]}
          problem={problem}
        />
      </div>
      {asking && (
        <RecoveryKeyForm
          state={tried ? state : { ...state, problem: null }}
          onBack={() => {
            answer(false);
          }}
          onSubmit={(recoveryKey) => {
            setTried(true);
            void identity.keys.confirm({ recoveryKey }).then((isConfirmed) => {
              if (!isConfirmed) return;
              asking(true);
              // 戻った後に届いたのなら、開き直した入力は閉じない
              setAsking((now: AskState) => (now === asking ? null : now));
            });
          }}
        />
      )}
    </>
  );
}
