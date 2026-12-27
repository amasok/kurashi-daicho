import { type ReactNode, useId, useState, useSyncExternalStore } from 'react';
import { Icon } from '../contexts/identity/ui/pictures.tsx';
import type { Install, InstallWay } from './install.ts';

interface Props {
  install: Install;
  /** この端末に残っていて、これから送れる変更の数 */
  unsent: number;
}

/** 押したボタンが消えたら、画面の見出しに移る */
function focusHeading() {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) document.querySelector('h1')?.focus();
  });
}

/** 入口と一覧に出す案内。閉じると、しばらく出さない */
export function InstallBar({ install, unsent }: Props) {
  const { closed } = useSyncExternalStore(install.subscribe, install.state);
  if (closed) return null;
  return (
    <InstallGuide install={install} unsent={unsent}>
      <button
        type="button"
        className="install-close"
        aria-label="インストールの案内を閉じる"
        onClick={() => {
          install.close();
          focusHeading();
        }}
      >
        <Icon name="close" />
      </button>
    </InstallGuide>
  );
}

/** インストールのボタンと、iPhone と iPad での手順。入れられないときは何も出さない */
export function InstallGuide({ install, unsent, children }: Props & { children?: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const { way } = useSyncExternalStore(install.subscribe, install.state);
  if (way === null) return null;
  return (
    <section className="install" aria-label="アプリのインストール">
      <div className="column">
        <div className="install-actions">
          {way === 'prompt' ? (
            <button
              type="button"
              className="button button-small"
              onClick={() => {
                void install.prompt().then(focusHeading);
              }}
            >
              <Icon name="device" size={20} />
              アプリをインストール
            </button>
          ) : (
            <button
              type="button"
              className="button button-small"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => {
                setOpen(!open);
              }}
            >
              <Icon name="device" size={20} />
              ホーム画面に追加
            </button>
          )}
          {children}
        </div>
        {way !== 'prompt' && (
          <div id={id} hidden={!open}>
            <Steps way={way} unsent={unsent} />
          </div>
        )}
      </div>
    </section>
  );
}

function Steps({ way, unsent }: { way: Exclude<InstallWay, 'prompt'>; unsent: number }) {
  return (
    <div className="install-steps">
      {unsent > 0 && (
        <p>
          <strong>
            まだ送っていない変更が {unsent}{' '}
            件あります。先に、いま開いているこちらで、送り終えてください。
          </strong>
        </p>
      )}
      {way === 'other-app' && (
        <p>
          いまは、ほかのアプリの中で開いています。先に、メニューの「Safari
          で開く」や「ブラウザで開く」を押してください。見当たらなければ、Safari で{' '}
          <strong className="email">{window.location.host}</strong> を開いてください。
        </p>
      )}
      <ol>
        <li>
          共有ボタン <Icon name="share" size={20} />{' '}
          を押します。画面の下か上、または「…」の中にあります。
        </li>
        <li>「ホーム画面に追加」を選びます。見当たらなければ、下のほうまで動かしてください。</li>
        <li>「追加」を押します。</li>
      </ol>
      {way === 'home-screen' && (
        <p>「ホーム画面に追加」が出ないときは、Safari で開いてから試してください。</p>
      )}
      <p>
        ホーム画面のアプリでは、もう一度ログインします。鍵を開くパスキーか復旧キーを、用意しておいてください。まだ送っていない変更は、ホーム画面のアプリには移りません。
      </p>
    </div>
  );
}
