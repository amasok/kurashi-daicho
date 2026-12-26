import type { ScreenProps } from './entry.tsx';
import { BackBar, Heading, ProblemText } from './parts.tsx';
import { Icon } from './pictures.tsx';

/** パスキーで入っている人が、アカウントを元に戻そうとしたとき */
export function RestoreByEmailScreen({
  identity,
  state,
}: Pick<ScreenProps<'restore-by-email'>, 'identity' | 'state'>) {
  return (
    <>
      <BackBar title="アカウントを元に戻す" onBack={() => void identity.keys.leave()} />
      <main className="column screen">
        <Heading>
          メールのコードで
          <br />
          入り直してください
        </Heading>
        <p className="text">
          いまは、パスキーでログインしています。なくした端末のパスキーでメールアドレスを取られないように、元に戻すときは、メールのコードでのログインも確かめます。
        </p>
        <p className="note">
          コードを入れた後に鍵を聞かれたら、「作り直す前のアカウントを開く」を選んでください。開いたら、設定の「ログインと鍵」で、もう一度「このアカウントに戻す」を押します。
        </p>
        <div className="stack push-down">
          <ProblemText problem={state.problem} />
          <button
            type="button"
            className="button button-main"
            aria-disabled={state.busy}
            onClick={identity.signIn}
          >
            <Icon name="mail" />
            メールのコードでログインする
          </button>
        </div>
      </main>
    </>
  );
}
