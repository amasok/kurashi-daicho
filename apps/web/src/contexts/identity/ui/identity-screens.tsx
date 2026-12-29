import type { ReactNode } from 'react';
import type { Identity } from '../application/identity.ts';
import type { IdentityState } from '../application/state.ts';
import { CodeScreen, NewEmailCodeScreen } from './code.tsx';
import { EntryScreen } from './entry.tsx';
import { KeyUnlockScreen } from './key-unlock.tsx';
import { LostKeyScreen } from './lost-key.tsx';
import {
  NewRecoveryKeyCheckScreen,
  NewRecoveryKeyScreen,
  NewRecoveryKeyVoidScreen,
  RecoveryKeyReplacedScreen,
  RecoveryKeyUnknownScreen,
} from './new-recovery-key.tsx';
import { NewEmailScreen } from './new-email.tsx';
import { PasskeyLoginOnlyScreen, PasskeySetupScreen } from './passkey.tsx';
import {
  RecoveryKeyCheckScreen,
  RecoveryKeyScreen,
  RecoveryKeyVoidScreen,
  RegistrationUnknownScreen,
} from './recovery-key.tsx';
import { RestoreByEmailScreen } from './restore-by-email.tsx';
import { UnlockScreen } from './unlock.tsx';

/** 登録とログインの画面。どれでもなければ null */
export function IdentityScreens({
  identity,
  state,
  unsent,
  invite,
  trial,
  afterKeyChange,
}: {
  identity: Identity;
  state: IdentityState;
  /** この端末に残っている、まだ送っていない変更の数 */
  unsent: number;
  /** 入口に足す、インストールの案内。app/ が渡す */
  invite: ReactNode;
  /** 入口の、アドレスの欄の上に出す、試験中の案内。app/ が渡す */
  trial: ReactNode;
  /** 鍵を変え終わった画面に足すもの。app/ が渡す */
  afterKeyChange: ReactNode;
}) {
  const { view } = state;
  switch (view.screen) {
    case 'entry':
      return (
        <EntryScreen
          identity={identity}
          view={view}
          state={state}
          unsent={unsent}
          invite={invite}
          trial={trial}
        />
      );
    case 'code':
      return <CodeScreen identity={identity} view={view} state={state} />;
    case 'recovery-key':
      return <RecoveryKeyScreen identity={identity} view={view} state={state} />;
    case 'recovery-key-check':
      return <RecoveryKeyCheckScreen identity={identity} view={view} state={state} />;
    case 'registration-unknown':
      return <RegistrationUnknownScreen identity={identity} view={view} state={state} />;
    case 'recovery-key-void':
      return <RecoveryKeyVoidScreen identity={identity} view={view} state={state} />;
    case 'unlock':
      return <UnlockScreen identity={identity} view={view} state={state} />;
    case 'lost-key':
      return <LostKeyScreen identity={identity} view={view} state={state} />;
    case 'key-unlock':
      return <KeyUnlockScreen identity={identity} view={view} state={state} />;
    case 'new-email':
      return <NewEmailScreen identity={identity} view={view} state={state} />;
    case 'new-email-code':
      return <NewEmailCodeScreen identity={identity} view={view} state={state} />;
    case 'restore-by-email':
      return <RestoreByEmailScreen identity={identity} state={state} />;
    case 'new-recovery-key':
      return <NewRecoveryKeyScreen identity={identity} view={view} state={state} />;
    case 'new-recovery-key-check':
      return <NewRecoveryKeyCheckScreen identity={identity} view={view} state={state} />;
    case 'recovery-key-replaced':
      return (
        <RecoveryKeyReplacedScreen identity={identity} view={view} state={state}>
          {afterKeyChange}
        </RecoveryKeyReplacedScreen>
      );
    case 'recovery-key-unknown':
      return <RecoveryKeyUnknownScreen identity={identity} view={view} state={state} />;
    case 'new-recovery-key-void':
      return <NewRecoveryKeyVoidScreen identity={identity} view={view} state={state} />;
    case 'passkey-setup':
      return <PasskeySetupScreen identity={identity} view={view} state={state} />;
    case 'passkey-login-only':
      return <PasskeyLoginOnlyScreen identity={identity} view={view} state={state} />;
    default:
      return null;
  }
}
