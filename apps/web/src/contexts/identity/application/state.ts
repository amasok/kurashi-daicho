import { CryptoError } from '@torisetsu/crypto';
import type { AgentLoosening, AgentVaultSetting } from '@torisetsu/domain/agent';
import type { EmailAddress } from '@torisetsu/domain/identity';
import type { HouseholdKeys, OpenedVault } from '../../vault/index.ts';
import {
  ApiError,
  type AccountStanding,
  type ApiErrorCode,
  type Detached,
  type HouseholdChange,
  type NewAgent,
  type OpenableAccount,
  PasskeyError,
  type PasskeyErrorCode,
  type ResetStatus,
  StorageError,
  type StorageErrorCode,
  type StoredDevices,
} from './ports.ts';

/** 開いたアカウント。鍵は取り出せない */
export interface OpenedAccount {
  readonly accountId: string;
  /** 覚えない端末では null。鍵は、この画面を閉じるまでメモリだけにある */
  readonly deviceId: string | null;
  /** 自分だけの保管庫 */
  readonly vaults: readonly OpenedVault[];
  /** 共有の保管庫のうち、この端末で鍵を開いたことがあるか、参加を申し込んだもの */
  readonly households?: readonly HouseholdKeys[];
}

/**
 * サーバーとのつながり。鍵が端末にあれば、どの状態でも中身は見られる。
 * `signed-out` は、セッションが切れているとき
 */
export type Connection = 'checking' | 'online' | 'offline' | 'trouble' | 'signed-out';

/** 入口で伝えること */
export type EntryNotice =
  | 'signed-out'
  /** ログアウトしたが、サーバーにはまだ伝わっていない */
  | 'signed-out-here'
  | 'device-removed'
  /** 端末の鍵が、ブラウザに消されていた */
  | 'keys-lost'
  /** 「使わないときは鍵を閉じる」で、この端末の鍵を消した */
  | 'idle-locked'
  | 'session-expired'
  /** 登録か「開く」を送ったが、通ったかどうかが分からない */
  | 'unfinished'
  | 'withdrawn'
  /** 退会を送ったが、済んだかどうかが分からない */
  | 'withdrawal-uncertain';

/** 設定からの、鍵の変更 */
export type KeyChange =
  | { readonly kind: 'add-passkey' }
  | { readonly kind: 'remove-passkey'; readonly id: string; readonly label: string }
  | { readonly kind: 'replace-recovery-key' }
  | { readonly kind: 'remove-device'; readonly id: string; readonly label: string }
  /** いまのほかを、すべてログアウトする */
  | { readonly kind: 'end-other-sessions' }
  /** 作り直しで切り離されたこのアカウントに、アドレスを付け戻す */
  | { readonly kind: 'restore-account' }
  /** 確かめたコードで、`from` から `email` に変える */
  | {
      readonly kind: 'change-email';
      readonly from: string;
      readonly email: string;
      readonly requestId: string;
      readonly code: string;
    }
  /** 運営者が、使える人を足す */
  | { readonly kind: 'add-person'; readonly email: string }
  /** 運営者が、待っている人を使えるようにする */
  | { readonly kind: 'approve-waiting'; readonly id: string; readonly email: string }
  /** 退会する。`unsent` は、消してよいと決めてもらった、まだ送っていない変更 */
  | { readonly kind: 'withdraw'; readonly unsent: readonly string[] }
  /** AI のエージェントに渡す文字列を作る */
  | { readonly kind: 'connect-agent'; readonly agent: NewAgent }
  /** 自分だけの保管庫の、エージェントの設定を許す */
  | { readonly kind: 'allow-agents'; readonly setting: AgentVaultSetting }
  /** 一時停止したエージェントを再開するか、止まるまでの日数を長くする */
  | {
      readonly kind: 'loosen-agent';
      readonly id: string;
      readonly name: string;
      readonly change: AgentLoosening;
    }
  /** 共有の保管庫を作る、招く、参加する、など */
  | { readonly kind: 'household'; readonly change: HouseholdChange };

/** 設定に戻ったときに伝えること */
export type KeyChangeNotice =
  | 'passkey-removed'
  | 'device-removed'
  | 'other-sessions-ended'
  | 'account-restored'
  | 'email-changed'
  /** 使える人を足した。「使える人」の画面で伝える */
  | 'person-added'
  /** 待っている人を使えるようにした。伝える所は同じ */
  | 'person-approved'
  /** 鍵を開いて、退会を取り消した */
  | 'withdrawal-cancelled'
  /** 復旧キーの作り直しを、送る前にやめた */
  | 'recovery-key-abandoned'
  /** 新しい復旧キーを見せた後、アカウントの作り直しをやめた */
  | 'reset-abandoned'
  /** 作り直せたかどうかを確かめないまま、やめた */
  | 'recovery-key-uncertain';

export type View =
  | { readonly screen: 'starting' }
  /** ログインの機能が切になっている */
  | { readonly screen: 'closed' }
  | {
      readonly screen: 'unreachable';
      readonly reason: 'offline' | 'trouble' | StorageErrorCode;
    }
  | {
      readonly screen: 'entry';
      readonly notice: EntryNotice | null;
      /** 鍵が端末にあり、ログインせずに中身を見に戻れる */
      readonly canReturn: boolean;
    }
  | {
      readonly screen: 'code';
      readonly email: string;
      /** この時刻までは送り直せない */
      readonly resendAt: number;
      /** 送り直した回数 */
      readonly resent: number;
    }
  | {
      readonly screen: 'recovery-key';
      readonly purpose: 'registration' | 'reset';
      readonly text: string;
    }
  | {
      readonly screen: 'recovery-key-check';
      readonly purpose: 'registration' | 'reset';
      /** この端末に、別のアカウントの鍵が残っている。進むと消える */
      readonly replacesOther: boolean;
    }
  | { readonly screen: 'registration-unknown'; readonly purpose: 'registration' | 'reset' }
  /** いま控えた復旧キーは使えない。知らずに保管されないよう、必ず見せる */
  | {
      readonly screen: 'recovery-key-void';
      /** ほかで登録か作り直しが済んでいたか、作り直しが取り消されていたか */
      readonly reason: 'registered-elsewhere' | 'reset-elsewhere' | 'reset-refused';
    }
  | {
      readonly screen: 'unlock';
      readonly accountId: string;
      /** 覚えない端末で開き直すときは、端末を登録できない */
      readonly canRemember: boolean;
      readonly replacesOther: boolean;
      readonly deviceRemoved: boolean;
      /** 鍵を開けるパスキーがある */
      readonly canUsePasskey: boolean;
      /** 鍵をすべてなくしたとき、作り直しに進めるか */
      readonly canReset: boolean;
      /** 切り離したアカウントを選んでいる */
      readonly detached: Detached | null;
      /** ほかに選べる、同じアドレスのアカウント */
      readonly others: readonly OpenableAccount[];
    }
  /** 鍵をすべてなくした。作り直しを申し込むか、待つか、始める */
  | { readonly screen: 'lost-key'; readonly accountId: string; readonly reset: ResetStatus }
  /** 鍵を変える前に、復旧キーかパスキーで AK を開く */
  | {
      readonly screen: 'key-unlock';
      readonly change: KeyChange;
      readonly canUsePasskey: boolean;
    }
  /** 新しいメールアドレスを入れる */
  | {
      readonly screen: 'new-email';
      /** いまのアドレス */
      readonly from: string;
      /** 作り直す前のアカウントが、いまのアドレスに残っている */
      readonly previousDeletedAt: number | null;
    }
  /** 新しいアドレスに届いたコードを入れる */
  | {
      readonly screen: 'new-email-code';
      readonly from: string;
      readonly email: string;
      readonly resendAt: number;
      readonly resent: number;
    }
  /** パスキーで入っているので、付け戻す前に、メールのコードで入り直してもらう */
  | { readonly screen: 'restore-by-email' }
  /** 作り直した復旧キーを控えてもらう。まだ替わっていない */
  | { readonly screen: 'new-recovery-key'; readonly text: string }
  | { readonly screen: 'new-recovery-key-check' }
  | { readonly screen: 'recovery-key-replaced' }
  /** 新しい復旧キーを送ったが、替わったかどうかが分からない */
  | { readonly screen: 'recovery-key-unknown' }
  /** いま控えた新しい復旧キーは使えない。知らずに保管されないよう、必ず見せる */
  | {
      readonly screen: 'new-recovery-key-void';
      /** この端末からは替えていないか、ほかの端末が先に作り直したか */
      readonly reason: 'not-replaced' | 'replaced-elsewhere';
    }
  | {
      readonly screen: 'passkey-setup';
      readonly from: 'registration' | 'settings';
      /** 認証器には作り終えていて、続きから始める */
      readonly started: boolean;
      /** 覚えない端末は、共用かもしれない */
      readonly remembered: boolean;
    }
  /** 作ったパスキーは、ログインだけに使える */
  | { readonly screen: 'passkey-login-only' }
  | {
      readonly screen: 'open';
      readonly account: OpenedAccount;
      readonly connection: Connection;
      /** セッションが切れていて、端末の署名で聞いたとき。つながっている間は、画面が聞く */
      readonly standing: AccountStanding | null;
    };

export type Problem =
  | ApiErrorCode
  | StorageErrorCode
  | PasskeyErrorCode
  /** パスキーは使えたが、鍵は開けなかった */
  | 'passkey-no-keys'
  | 'passkey-not-added'
  | 'key-not-changed'
  | 'invalid-email'
  | 'same-email'
  | 'invalid-code'
  | 'ending-mismatch'
  | 'recovery-key-typo'
  | 'recovery-key-wrong'
  /** 端末の鍵を消せず、ログアウトできなかった */
  | 'cannot-erase'
  /** 退会は済んだが、端末の鍵を消せなかった */
  | 'keys-not-erased';

export interface IdentityState {
  readonly view: View;
  readonly busy: boolean;
  readonly problem: Problem | null;
  readonly notice: KeyChangeNotice | null;
  /** 画面に戻ってきて確かめ直した回数。サーバーに聞いて出しているものを、聞き直す合図 */
  readonly checks: number;
  /** 登録か復旧キーの作り直しの途中で、控えてもらった復旧キーがメモリにある。読み直すと、控えた復旧キーが使えなくなる */
  readonly drafting: boolean;
}

export interface Outcome {
  readonly view: View;
  readonly problem?: Problem;
  readonly notice?: KeyChangeNotice;
}

export const RESEND_INTERVAL = 60_000;

/** 開いた鍵で出している画面。ログアウトしたら、すぐに閉じる */
export const PRIVATE_SCREENS: readonly View['screen'][] = [
  'open',
  'unlock',
  'lost-key',
  'key-unlock',
  'new-email',
  'new-email-code',
  'restore-by-email',
  'new-recovery-key',
  'new-recovery-key-check',
  'passkey-setup',
  'passkey-login-only',
];

/** 復旧キーやパスキーは正しい形だが、いまの包みを開けない */
export class KeyMismatch extends Error {
  readonly code: 'recovery-key-wrong' | 'passkey-no-keys';

  constructor(code: KeyMismatch['code']) {
    super(code);
    this.code = code;
  }
}

export function problemOf(error: unknown): Problem {
  if (
    error instanceof ApiError ||
    error instanceof StorageError ||
    error instanceof PasskeyError ||
    error instanceof KeyMismatch
  ) {
    return error.code;
  }
  if (error instanceof CryptoError) {
    if (error.code === 'invalid-recovery-key') return 'recovery-key-typo';
    if (error.code === 'unsupported-format') return 'outdated';
  }
  return 'trouble';
}

export function openView(
  { accountId, deviceId, vaults, households }: OpenedAccount,
  connection: Connection,
  standing: AccountStanding | null = null,
): View {
  const account = { accountId, deviceId, vaults, ...(households && { households }) };
  return { screen: 'open', account, connection, standing };
}

export function entryView(notice: EntryNotice | null, canReturn = false): View {
  return { screen: 'entry', notice, canReturn };
}

export function codeView(request: { email: EmailAddress; at: number; resent: number }): View {
  const { email, at, resent } = request;
  return { screen: 'code', email, resendAt: at + RESEND_INTERVAL, resent };
}

export function unlockView(
  accountId: string,
  { current }: StoredDevices,
  {
    canUsePasskey,
    canRemember = true,
    deviceRemoved = false,
    openable = [],
  }: {
    canUsePasskey: boolean;
    canRemember?: boolean;
    deviceRemoved?: boolean;
    openable?: readonly OpenableAccount[];
  },
): Extract<View, { screen: 'unlock' }> {
  const detached = openable.find((account) => account.accountId === accountId)?.detached ?? null;
  return {
    screen: 'unlock',
    accountId,
    // 見るだけのアカウントには、端末を登録できない
    canRemember: canRemember && detached?.reason !== 'restore',
    // canRemember でないのは、もう開いているセッションの続き。作り直しは、入り直してから申し込む
    canReset: canRemember && detached === null,
    canUsePasskey,
    detached,
    others: openable.filter((account) => account.accountId !== accountId),
    replacesOther: current !== null && current.accountId !== accountId,
    deviceRemoved,
  };
}

export function unreachable(reason: Extract<View, { screen: 'unreachable' }>['reason']): Outcome {
  return { view: { screen: 'unreachable', reason } };
}
