import { type ReactNode, useId, useSyncExternalStore } from 'react';
import type { AgentsState } from '../contexts/agent/index.ts';
import { AGENTS_PATH } from '../contexts/agent/ui/navigation.ts';
import { nameOf } from '../contexts/agent/ui/agents.tsx';
import type { HouseholdState } from '../contexts/household/index.ts';
import { showsVaults } from '../contexts/household/ui/household-screens.tsx';
import type {
  Connection,
  Identity,
  IdentityState,
  OwnAccount,
  View,
} from '../contexts/identity/index.ts';
import { Heading } from '../contexts/identity/ui/parts.tsx';
import { Icon } from '../contexts/identity/ui/pictures.tsx';
import { useRemote } from '../contexts/identity/ui/use-remote.ts';
import type { Signals } from '../contexts/reminder/index.ts';
import { isDeleted, type Library, type LibraryState } from '../contexts/library/index.ts';
import { bytesText } from '../contexts/library/ui/messages.ts';
import { DELETED_PATH, EXPORT_PATH, UNSENT_PATH } from '../contexts/library/ui/navigation.ts';
import { Icon as LibraryIcon } from '../contexts/library/ui/pictures.tsx';
import type { HiddenAmounts } from './hidden-amounts.ts';
import { Link } from './link.tsx';
import { NEWS_PATH, PEOPLE_PATH } from './settings-paths.ts';
import { SignOut } from './sign-out.tsx';
import { VaultsSection } from './vaults.tsx';

const LOGIN: Record<Connection, string> = {
  checking: '確かめています',
  online: 'ログインしています',
  offline: 'オフラインです',
  trouble: 'いまは確かめられません',
  'signed-out': 'ログインが切れています',
};

export function Settings({
  identity,
  library,
  agents,
  household,
  self,
  view,
  state,
  products,
  signals,
  undone,
  available,
  sendable,
  amounts,
  reminders,
  installGuide,
}: {
  identity: Identity;
  library: Library;
  agents: AgentsState;
  household: HouseholdState;
  /** まだ聞けていなければ null */
  self: OwnAccount | null;
  view: Extract<View, { screen: 'open' }>;
  state: IdentityState;
  products: LibraryState;
  signals: Signals;
  /** まだ送っていない「やった」の数 */
  undone: number;
  /** 製品の機能が切なら false */
  available: boolean;
  /** 変更を、いま送れる */
  sendable: boolean;
  amounts: HiddenAmounts;
  /** 「お知らせ」 */
  reminders: ReactNode;
  installGuide: ReactNode;
}) {
  const { connection, account } = view;
  const online = connection === 'online';
  const passkeys = useRemote(identity.passkeys, online);
  const waiting = useRemote(identity.people.waitingCount, online && self?.isOperator === true);
  const usage = useRemote(library.usage, online && available);
  const remembered = account.deviceId !== null;
  return (
    <main className="column screen">
      <Heading>設定</Heading>
      {showsVaults(household, (account.households ?? []).length > 0) && (
        <VaultsSection state={household} personalId={account.vaults[0]?.id} online={online} />
      )}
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
        {showsAgents(agents, online) && (
          <li>
            <Link to={AGENTS_PATH}>
              <Icon name="agent" />
              <div>
                <strong>AI のエージェント</strong>
                <span>{agentsText(agents)}</span>
              </div>
              <Icon name="forward" size={20} />
            </Link>
          </li>
        )}
        {self?.isOperator && (
          <li>
            <Link to={PEOPLE_PATH}>
              <Icon name="person" />
              <div>
                <strong>使える人</strong>
                <span>
                  {typeof waiting === 'number' && waiting > 0
                    ? `${String(waiting)} 人が、使えるようになるのを待っています`
                    : '登録できる人を足す・外す'}
                </span>
              </div>
              <Icon name="forward" size={20} />
            </Link>
          </li>
        )}
        {products.unsent > 0 && (
          <li>
            <Link to={UNSENT_PATH}>
              <Icon name="link" />
              <div>
                <strong>まだ送っていない変更</strong>
                <span>{products.unsent} 件</span>
              </div>
              <Icon name="forward" size={20} />
            </Link>
          </li>
        )}
        {available && <HideAmounts amounts={amounts} />}
        {available && (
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
        {available && (
          <li>
            <Link to={EXPORT_PATH}>
              <LibraryIcon name="download" />
              <div>
                <strong>全部書き出す</strong>
                <span>書類と一覧を ZIP で持ち出せます</span>
              </div>
              <Icon name="forward" size={20} />
            </Link>
          </li>
        )}
        {available && (
          <li>
            <Icon name="list" />
            <div>
              <strong>書類の量</strong>
              <span>
                {!online
                  ? 'つながっているときに出ます'
                  : typeof usage === 'object'
                    ? `${bytesText(usage.files.limitBytes)} のうち ${bytesText(usage.files.usedBytes)} を使っています。写真と PDF は ${usage.files.limitCount.toLocaleString('ja-JP')} 個のうち ${usage.files.count.toLocaleString('ja-JP')} 個`
                    : usage === 'failed'
                      ? '確かめられませんでした'
                      : '確かめています'}
              </span>
            </div>
          </li>
        )}
        <li>
          <Icon name="mail" />
          <div>
            <strong>メールアドレス</strong>
            <span className="email">{self?.email ?? 'つながっているときに出ます'}</span>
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
      {reminders}
      {installGuide}
      <SignOut
        identity={identity}
        library={library}
        state={state}
        products={products}
        signals={signals}
        undone={undone}
        accountId={account.accountId}
        sendable={sendable}
      />
      <p className="aside centered">
        {/* アプリの画面ではないので、そのまま開く */}
        <a href="/licenses/pdf.txt" target="_blank" rel="noopener noreferrer">
          PDF を開く部品などの使用条件
        </a>
      </p>
      <div className="centered">
        <Link to={NEWS_PATH} className="news-link">
          新しくなったこと
        </Link>
        <p className="version">版 {__APP_VERSION__}</p>
      </div>
    </main>
  );
}

/** 金額を隠すスイッチ。この端末だけに効く */
function HideAmounts({ amounts }: { amounts: HiddenAmounts }) {
  const { hidden, kept } = useSyncExternalStore(amounts.subscribe, amounts.state);
  const id = useId();
  return (
    <li>
      <button
        type="button"
        role="switch"
        className="switch-row"
        aria-checked={hidden}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-text`}
        onClick={() => {
          amounts.hide(!hidden);
        }}
      >
        <Icon name="hidden" />
        <span className="switch-text">
          <strong id={`${id}-name`}>金額を隠す</strong>
          <span id={`${id}-text`}>
            この端末の画面だけで「•••円」にします。資産の株数や重さも隠します。メモなどの文と書類の中の金額は、そのまま出ます。
            {!kept && 'この端末に覚えられなかったので、開き直すと元に戻ります。'}
          </span>
        </span>
        <span className="switch" />
      </button>
    </li>
  );
}

/**
 * 機能が切で、つないだものもなければ、入口を出さない。確かめられないときは、
 * つないだ人が探せるように出し、開いた先で理由を伝える
 */
const showsAgents = ({ list }: AgentsState, online: boolean): boolean =>
  typeof list === 'object'
    ? list.creatable || list.agents.length > 0
    : list === 'failed' || !online;

function agentsText({ list }: AgentsState): string {
  if (typeof list !== 'object') return 'つながっているときに出ます';
  const [first, ...rest] = list.agents;
  if (!first) return 'まだつないでいません';
  if (list.agents.some(({ rest: pausing }) => pausing?.triedOn)) {
    return '一時停止している間に、使おうとされました';
  }
  const recent = Date.now() - 7 * 24 * 60 * 60_000;
  if (list.agents.some(({ places }) => places?.blocked.some(({ at }) => at > recent))) {
    return 'いつもと違う国から使われたので、止めました';
  }
  return rest.length === 0
    ? `${nameOf(first)} をつないでいます`
    : `${nameOf(first)} など ${String(list.agents.length)} つをつないでいます`;
}
