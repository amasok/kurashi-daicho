import { useEffect, useState } from 'react';
import type { Connection, Identity, IdentityState, View } from '../contexts/identity/index.ts';
import { Heading, ProblemText } from '../contexts/identity/ui/parts.tsx';
import { Icon } from '../contexts/identity/ui/pictures.tsx';
import { useRemote } from '../contexts/identity/ui/security.tsx';
import { isDeleted, type LibraryState } from '../contexts/library/index.ts';
import { DELETED_PATH } from '../contexts/library/ui/navigation.ts';
import { Link } from './link.tsx';

const LOGIN: Record<Connection, string> = {
  checking: '確かめています',
  online: 'ログインしています',
  offline: 'オフラインです',
  trouble: 'いまは確かめられません',
  'signed-out': 'ログインが切れています',
};

export function Settings({
  identity,
  view,
  state,
  products,
}: {
  identity: Identity;
  view: Extract<View, { screen: 'open' }>;
  state: IdentityState;
  /** 製品の機能が切なら null */
  products: LibraryState | null;
}) {
  const { connection, account } = view;
  const online = connection === 'online';
  const email = useEmail(identity, online);
  const passkeys = useRemote(identity.passkeys, online);
  const remembered = account.deviceId !== null;
  return (
    <main className="column screen">
      <Heading>設定</Heading>
      <ul className="rows">
        <li>
          <Link to="/settings/security">
            <Icon name="key" />
            <div>
              <strong>ログインと鍵</strong>
              <span>
                {online && Array.isArray(passkeys)
                  ? `パスキー ${passkeys.length === 0 ? 'なし' : `${String(passkeys.length)} つ`}、復旧キーあり`
                  : 'パスキーと復旧キー'}
              </span>
            </div>
            <Icon name="forward" size={20} />
          </Link>
        </li>
        {products && (
          <li>
            <Link to={DELETED_PATH}>
              <Icon name="trash" />
              <div>
                <strong>消したもの</strong>
                <span>{products.entries.filter(isDeleted).length} 件。30 日の間は戻せます</span>
              </div>
              <Icon name="forward" size={20} />
            </Link>
          </li>
        )}
        <li>
          <Icon name="mail" />
          <div>
            <strong>メールアドレス</strong>
            <span className="email">{email ?? 'つながっているときに出ます'}</span>
          </div>
        </li>
        <li>
          <Icon name="link" />
          <div>
            <strong>ログイン</strong>
            <span>{LOGIN[connection]}</span>
          </div>
        </li>
        <li>
          <Icon name="device" />
          <div>
            <strong>この端末</strong>
            <span>
              {remembered
                ? '覚えています。次からは、メールのコードだけで開けます'
                : '覚えていません。画面を閉じると、鍵を消します'}
            </span>
          </div>
        </li>
      </ul>
      <form
        className="stack push-down"
        onSubmit={(event) => {
          event.preventDefault();
          void identity.signOut();
        }}
      >
        <ProblemText problem={state.problem} />
        <button type="submit" className="button" aria-disabled={state.busy}>
          ログアウト
        </button>
        <p className="aside centered">ログアウトすると、この端末の鍵と製品の控えを消します。</p>
        <p className="version">版 {__APP_VERSION__}</p>
      </form>
    </main>
  );
}

/** 端末には置かないので、出すたびにサーバーに聞く */
function useEmail(identity: Identity, online: boolean): string | null {
  const [email, setEmail] = useState<string | null>(null);
  useEffect(() => {
    if (!online) return;
    let stale = false;
    identity.email().then(
      (found) => {
        if (!stale) setEmail(found);
      },
      () => undefined,
    );
    return () => {
      stale = true;
    };
  }, [identity, online]);
  return email;
}
