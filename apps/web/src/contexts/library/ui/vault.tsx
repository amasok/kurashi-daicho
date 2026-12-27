import { type ReactNode, useState } from 'react';
import { type ProductEntry, type VaultChoice, vaultOf } from '../application/state.ts';
import type { ScreenProps } from './library-screens.tsx';
import { creatorText, vaultTitle, viewersText, viewOnlyText } from './messages.ts';
import { productPath } from './navigation.ts';
import { BackBar, Heading } from './parts.tsx';

/** どの保管庫のもので、だれが見られるか。共有のものは、入れた人も */
export function VaultFacts({ entry, vault }: { entry: ProductEntry; vault: VaultChoice }) {
  const creator = vault.isPersonal ? null : creatorText(entry, vault);
  return (
    <p className="vault-facts">
      {vaultTitle(vault)}。{viewersText(vault)}
      {creator !== null && (
        <>
          <br />
          入れた人：{creator}
        </>
      )}
    </p>
  );
}

/**
 * 「見るだけ」の保管庫のものは、足す・直す画面を開かせない。
 * 開いた後で「見るだけ」になったら、入力を消さずに残し、保存するときに断る
 */
export function EditGate({
  state,
  entry,
  navigation,
  children,
}: Pick<ScreenProps, 'state' | 'navigation'> & {
  entry: ProductEntry | null;
  children: ReactNode;
}) {
  const vault = entry && vaultOf(state, entry);
  const [passed, setPassed] = useState(false);
  if (vault?.canChange && !passed) setPassed(true);
  if (!entry || !vault || vault.canChange || passed) return children;
  return (
    <>
      <BackBar
        onBack={() => {
          navigation.goBack(productPath(entry.id));
        }}
      />
      <main className="column screen">
        <Heading>ここでは直せません</Heading>
        <p className="text">{viewOnlyText(vault)}</p>
      </main>
    </>
  );
}
