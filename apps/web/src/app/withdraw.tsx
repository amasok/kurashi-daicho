import type { HouseholdState } from '../contexts/household/index.ts';
import { vaultTitle } from '../contexts/household/ui/messages.ts';
import { vaultPath } from '../contexts/household/ui/navigation.ts';
import type { Identity, IdentityState } from '../contexts/identity/index.ts';
import { BackBar, Heading, ProblemText } from '../contexts/identity/ui/parts.tsx';
import type { Library, LibraryState } from '../contexts/library/index.ts';
import { ExportFiles } from '../contexts/library/ui/export.tsx';
import { EXPORT_PATH, UNSENT_PATH } from '../contexts/library/ui/navigation.ts';
import { Link } from './link.tsx';

/** 退会の前に、消えるものを見せ、書き出しを勧める。退会は、この次に鍵を開いたときに行う */
export function WithdrawScreen({
  identity,
  library,
  state,
  products,
  households: { list },
  online,
  available,
  detached,
  onBack,
}: {
  identity: Identity;
  library: Library;
  state: IdentityState;
  products: LibraryState;
  households: HouseholdState;
  online: boolean;
  /** 製品の機能が切なら false */
  available: boolean;
  /** 切り離したアカウント。どのみち消えるので、退会はできない */
  detached: boolean;
  onBack: () => void;
}) {
  const { unsent } = products;
  /** ほかの人もいる、オーナーの保管庫 */
  const owned =
    typeof list === 'object'
      ? list.households.filter(({ role, members }) => role === 'manager' && members.length > 1)
      : [];
  const disabled = state.busy || !online || detached;
  return (
    <>
      <BackBar title={<Heading>退会</Heading>} onBack={onBack} />
      <main className="column screen sections">
        <section className="section">
          <h2>退会すると</h2>
          <p className="text">
            すぐに、すべての端末がログアウトし、AI のエージェントも止まります。
          </p>
          <p className="text">
            30 日後に、製品、写真と
            PDF、メールアドレス、鍵を完全に消します。その後は、だれにも戻せません。
          </p>
        </section>
        <section className="section">
          <h2>取り消すには</h2>
          <p className="text">
            30
            日の間は、同じメールアドレスのコードでログインし、パスキーか復旧キーで鍵を開くと、元に戻ります。それまでは、中身を見ることも書き出すこともできません。
          </p>
          <p className="note">
            取り消すかもしれないなら、復旧キーを捨てないでください。どちらの鍵もないと、取り消せません。
          </p>
        </section>
        {owned.length > 0 && (
          <section className="section">
            <h2>オーナーの保管庫</h2>
            <p className="note">
              退会すると、30
              日後に、オーナーのいない保管庫になり、だれも人を招いたり外したりできなくなります。先に、ほかの人にオーナーを譲るか、全員を外してなくしてください。
            </p>
            {owned.map((household) => (
              <Link key={household.id} className="button" to={vaultPath(household.id)}>
                {vaultTitle(household)}を見る
              </Link>
            ))}
          </section>
        )}
        {available && (
          <section className="section">
            <h2>先に書き出す</h2>
            <p className="text">残しておきたいものは、退会の前に、ファイルに保存してください。</p>
            <Link className="button" to={EXPORT_PATH}>
              書き出しに進む
            </Link>
          </section>
        )}
        {unsent > 0 && (
          <section className="section">
            <h2>まだ送っていない変更</h2>
            <p role="alert" className="note">
              <strong>まだ送っていない変更が {unsent} 件あります</strong>
              <br />
              退会すると、この端末からすぐに消えます。取り消しても戻りません。残すには、先に送るか、書き出してください。
            </p>
            <Link className="button" to={UNSENT_PATH}>
              まだ送っていない変更を見る
            </Link>
            <ExportFiles make={library.exportOpened} />
          </section>
        )}
        <div className="stack push-down">
          {!online && <p className="aside">退会は、つながっているときにできます。</p>}
          {detached && (
            <p className="aside">
              このアカウントは切り離されていて、30 日で消えます。退会は要りません。
            </p>
          )}
          <ProblemText problem={state.problem} />
          <button
            type="button"
            className="button button-alarm"
            aria-disabled={disabled}
            onClick={() => {
              if (disabled) return;
              // いま見せている分だけを消す。ほかのタブで増えた分は残し、入口で伝える
              void identity.keys.start({ kind: 'withdraw', unsent: library.openedRevisions() });
            }}
          >
            {unsent > 0 ? '変更を捨てて退会に進む' : '退会に進む'}
          </button>
        </div>
      </main>
    </>
  );
}
