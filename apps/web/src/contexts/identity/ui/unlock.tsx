import { useId, useState } from 'react';
import type { Detached, OpenableAccount } from '../application/ports.ts';
import type { ScreenProps } from './entry.tsx';
import { dateOf, KEY_CHANGE_NOTICES } from './messages.ts';
import { BackBar, Heading, MainButton, ProblemText, RememberChoice } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { ReplacesOther } from './recovery-key.tsx';

/** 鍵がない端末で、中身を開く。開く手段はここに並べる */
export function UnlockScreen({ identity, view, state }: ScreenProps<'unlock'>) {
  const [method, setMethod] = useState<'recovery-key' | null>(null);
  const [remember, setRemember] = useState(true);

  if (method === 'recovery-key') {
    return (
      <RecoveryKeyForm
        state={state}
        onBack={() => {
          setMethod(null);
        }}
        onSubmit={(text) => {
          void identity.unlockWithRecoveryKey(text, remember);
        }}
      />
    );
  }
  return (
    <main className="column screen">
      <div className="unlock-key">
        <Icon name="key" size={64} />
      </div>
      <Heading>
        この端末で
        <br />
        中身を開く
      </Heading>
      <div role="status">
        {state.notice && <p className="note">{KEY_CHANGE_NOTICES[state.notice]}</p>}
      </div>
      {view.deviceRemoved && view.detached?.reason !== 'withdrawal' && (
        <p className="note">
          この端末は、ほかの端末から外されました。続けて使うには、もう一度鍵を開いてください。
        </p>
      )}
      {view.detached && (
        <p className="note">
          {view.detached.reason === 'withdrawal'
            ? `退会したアカウントです。${dateOf(view.detached.deletedAt)}に、すべて消えます。鍵を開くと、退会を取り消します。`
            : view.detached.reason === 'reset'
              ? `作り直す前のアカウントです。${dateOf(view.detached.deletedAt)}に消えます。メールのコードでログインして鍵を開くと、元に戻せます。`
              : `作り直したほうのアカウントです。見ることだけができ、${dateOf(view.detached.deletedAt)}に消えます。`}
        </p>
      )}
      <p className="text">
        {view.canRemember || view.detached
          ? 'ログインできました。製品や説明書は暗号化しているので、初めての端末では鍵が要ります。'
          : 'この端末は覚えていないので、画面を開き直すと鍵が要ります。'}
      </p>
      <UnlockMethods
        canUsePasskey={view.canUsePasskey}
        busy={state.busy}
        onPasskey={() => {
          void identity.unlockWithPasskey(remember);
        }}
        onRecoveryKey={() => {
          setMethod('recovery-key');
        }}
      />
      {view.canRemember && (
        <RememberChoice checked={remember} onChange={setRemember}>
          次からは、メールのコードだけで開けます。共用の端末では外してください。
        </RememberChoice>
      )}
      {view.replacesOther && <ReplacesOther />}
      {!view.canReset && !view.detached && (
        <p className="aside">
          どちらもなくしたときは、下のボタンでログアウトし、メールのコードで入り直してください。
        </p>
      )}
      {view.detached?.reason === 'withdrawal' && (
        <p className="aside">
          パスキーも復旧キーもなくしたときは、取り消せません。消えた後に、同じメールアドレスで新しく登録できます。
        </p>
      )}
      <div className="stack push-down">
        <ProblemText problem={state.problem} />
        {view.others.map((account) => (
          <button
            key={account.accountId}
            type="button"
            className="button"
            aria-disabled={state.busy}
            onClick={() => {
              void identity.selectAccount(account.accountId);
            }}
          >
            {nameOf(account, view.others)}を開く
          </button>
        ))}
        {view.canReset && (
          <button
            type="button"
            className="button button-text"
            aria-disabled={state.busy}
            onClick={() => {
              void identity.reset.show();
            }}
          >
            どちらもなくしたとき
          </button>
        )}
        <button
          type="button"
          className="button button-text"
          aria-disabled={state.busy}
          onClick={() => {
            void identity.leaveUnlock();
          }}
        >
          別のメールアドレスでログインする
        </button>
      </div>
    </main>
  );
}

const NAMES: Record<Detached['reason'], string> = {
  reset: '作り直す前のアカウント',
  restore: '作り直したほうのアカウント',
  withdrawal: '退会したアカウント',
};

/** 作り直しを重ねていて同じ名前が並ぶときだけ、消える日で見分ける */
function nameOf({ detached }: OpenableAccount, all: readonly OpenableAccount[]): string {
  if (!detached) return 'いまのアカウント';
  const { reason, deletedAt } = detached;
  const name = NAMES[reason];
  const alone = all.filter((other) => other.detached?.reason === reason).length === 1;
  return alone ? name : `${name} (${dateOf(deletedAt)}まで) `;
}

/** 鍵を開く手段。パスキーがあれば、先に勧める */
export function UnlockMethods({
  canUsePasskey,
  busy,
  onPasskey,
  onRecoveryKey,
}: {
  canUsePasskey: boolean;
  busy: boolean;
  onPasskey: () => void;
  onRecoveryKey: () => void;
}) {
  return (
    <>
      {canUsePasskey && (
        <button
          type="button"
          className="button button-main"
          aria-busy={busy}
          aria-disabled={busy}
          onClick={onPasskey}
        >
          <Icon name="key" />
          パスキーで開く
        </button>
      )}
      <button
        type="button"
        className={canUsePasskey ? 'button' : 'button button-main'}
        aria-disabled={busy}
        onClick={() => {
          if (!busy) onRecoveryKey();
        }}
      >
        復旧キーで開く
      </button>
    </>
  );
}

export function RecoveryKeyForm({
  state,
  onBack,
  onSubmit,
}: {
  state: Pick<ScreenProps<'unlock'>['state'], 'busy' | 'problem'>;
  onBack: () => void;
  onSubmit: (text: string) => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const invalid = state.problem === 'recovery-key-typo' || state.problem === 'recovery-key-wrong';
  return (
    <>
      <BackBar title="復旧キーで開く" onBack={onBack} />
      <main className="column screen">
        <Heading>
          復旧キーを
          <br />
          入れてください
        </Heading>
        <p className="text">区切りや大文字、小文字は気にしなくて大丈夫です。</p>
        <form
          className="stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(text);
          }}
        >
          <div className="field">
            <label htmlFor={id}>復旧キー</label>
            <textarea
              id={id}
              rows={3}
              // 端末にも、文字を外に送って確かめる機能にも、残させない
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={text}
              aria-invalid={invalid}
              aria-describedby={`${id}-problem`}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </div>
          <ProblemText id={`${id}-problem`} problem={state.problem} />
          <MainButton busy={state.busy}>開く</MainButton>
        </form>
      </main>
    </>
  );
}
