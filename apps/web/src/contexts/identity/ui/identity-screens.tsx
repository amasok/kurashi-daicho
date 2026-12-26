import type { Identity, IdentityState } from '../application/identity.ts';
import { CodeScreen } from './code.tsx';
import { EntryScreen } from './entry.tsx';
import { PasskeyLoginOnlyScreen, PasskeySetupScreen, PasskeyUnlockScreen } from './passkey.tsx';
import {
  RecoveryKeyCheckScreen,
  RecoveryKeyScreen,
  RecoveryKeyVoidScreen,
  RegistrationUnknownScreen,
} from './recovery-key.tsx';
import { UnlockScreen } from './unlock.tsx';

/** 登録とログインの画面。どれでもなければ null */
export function IdentityScreens({ identity, state }: { identity: Identity; state: IdentityState }) {
  const { view } = state;
  switch (view.screen) {
    case 'entry':
      return <EntryScreen identity={identity} view={view} state={state} />;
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
    case 'passkey-unlock':
      return <PasskeyUnlockScreen identity={identity} view={view} state={state} />;
    case 'passkey-setup':
      return <PasskeySetupScreen identity={identity} view={view} state={state} />;
    case 'passkey-login-only':
      return <PasskeyLoginOnlyScreen identity={identity} view={view} state={state} />;
    default:
      return null;
  }
}
