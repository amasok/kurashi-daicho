import { useCallback, useEffect, useState } from 'react';
import type { Identity, IdentityState, View } from '../contexts/identity/index.ts';
import { Heading, ProblemText } from '../contexts/identity/ui/parts.tsx';
import type { Library } from '../contexts/library/index.ts';
import { ExportFiles } from '../contexts/library/ui/export.tsx';
import { Confirm } from '../contexts/library/ui/confirm.tsx';

type Unsent = Awaited<ReturnType<Library['unsent']>>[number];

/** 続ける前に、本人に決めてもらう変更 */
interface LeftBehind {
  /**
   * - `removed`: この端末が外された。もう送れない
   * - `others`: 違うアカウントで入ろうとしている。続けると消す
   */
  readonly reason: 'removed' | 'others';
  readonly groups: readonly Unsent[];
}

interface Found {
  readonly key: string;
  readonly left: LeftBehind | null;
  /** そのまま残しておく変更の数 */
  readonly count: number;
}

/** 入口と、別のアカウントで進む前の画面で、端末に残った変更を確かめる */
export function useLeftBehind(identity: Identity, library: Library, view: View) {
  const key =
    view.screen === 'unlock'
      ? `unlock ${view.accountId}`
      : view.screen === 'entry' || view.screen === 'recovery-key'
        ? view.screen
        : null;
  const [found, setFound] = useState<Found | null>(null);
  const [checks, setChecks] = useState(0);
  useEffect(() => {
    if (key === null) return;
    let stale = false;
    void find(identity, library, key)
      // 端末のデータを読めなければ、消すこともできない。前の人の変更は残る
      .catch(() => ({ key, left: null, count: 0 }))
      .then((next) => {
        if (!stale) setFound(next);
      });
    return () => {
      stale = true;
    };
  }, [identity, library, key, checks]);
  const recheck = useCallback(() => {
    setChecks((count) => count + 1);
  }, []);
  const current = found !== null && found.key === key ? found : null;
  return {
    // 入口では、確かめ終わるのを待たせない
    checking: key !== null && key !== 'entry' && current === null,
    left: current?.left ?? null,
    count: current?.count ?? 0,
    recheck,
  };
}

async function find(identity: Identity, library: Library, key: string): Promise<Found> {
  const [unsent, leftAccounts] = await Promise.all([library.unsent(), identity.leftAccounts()]);
  const of = (accountId: string) => unsent.some((group) => group.accountId === accountId);
  // 書き出すものがなくなった鍵は、残しておかない
  for (const accountId of leftAccounts) if (!of(accountId)) await identity.forgetLeft(accountId);
  const removed = unsent.filter(({ accountId }) => leftAccounts.includes(accountId));
  const count = unsent.flatMap(({ revisions }) => revisions).length;
  if (removed.length > 0) return { key, left: { reason: 'removed', groups: removed }, count };
  if (key === 'entry') return { key, left: null, count };
  const others = unsent.filter(({ accountId }) => key !== `unlock ${accountId}`);
  return { key, left: others.length > 0 ? { reason: 'others', groups: others } : null, count };
}

export function LeftBehindScreen({
  identity,
  library,
  view,
  state,
  left: { reason, groups },
  onDone,
}: {
  identity: Identity;
  library: Library;
  view: View;
  state: IdentityState;
  left: LeftBehind;
  onDone: () => void;
}) {
  /** すべて書き出せた人 */
  const [savedAccounts, setSaved] = useState<readonly string[]>([]);
  const [readable, setReadable] = useState<readonly string[]>([]);
  useEffect(() => {
    let stale = false;
    void Promise.all(groups.map(({ accountId }) => identity.keysOf(accountId)))
      .then((keys) => {
        if (!stale) setReadable(keys.flatMap((found) => found?.accountId ?? []));
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [identity, groups]);
  const count = groups.flatMap(({ revisions }) => revisions).length;
  const saved = groups.every(({ accountId }) => savedAccounts.includes(accountId));
  const [first, ...rest] = groups.filter(({ accountId }) => readable.includes(accountId));
  const make = async (accountId: string) =>
    library.exportLeft(accountId, (await identity.keysOf(accountId))?.vaults ?? []);
  return (
    <main className="column screen">
      <Heading>
        まだ送っていない変更が
        <br />
        {count} 件あります
      </Heading>
      <p className="text">
        {reason === 'removed'
          ? 'この端末は、ほかの端末から外されたか、アカウントを退会しました。ここに残った変更は、もう送れません。書き出すか、捨てるかを選んでください。'
          : 'この端末を前に使っていたアカウントのものです。別のアカウントで続けると、この端末から消えます。'}
      </p>
      {first ? (
        [first, ...rest].map(({ accountId, revisions }) => (
          <ExportFiles
            key={accountId}
            make={() => make(accountId)}
            onSaved={(result) => {
              if (revisions.every((revision) => result.revisions.includes(revision)))
                setSaved((known) => [...known, accountId]);
            }}
          />
        ))
      ) : (
        <p className="note">
          そのアカウントの鍵がこの端末にないので、書き出せません。やめて、そのアカウントで鍵を開くと、続きから送れます。
        </p>
      )}
      <div className="stack push-down">
        <ProblemText problem={state.problem} />
        {reason === 'others' && (
          <button
            type="button"
            className="button button-main"
            aria-busy={state.busy}
            aria-disabled={state.busy}
            onClick={() => {
              if (view.screen !== 'recovery-key') void identity.leaveUnlock();
              else if (view.purpose === 'reset') void identity.reset.leave();
              else void identity.leaveRegistration();
            }}
          >
            ログインをやめる
          </button>
        )}
        <Confirm
          label={saved ? '端末から消して続ける' : '捨てて続ける'}
          question={`${String(count)} 件の変更を、この端末から消しますか。元に戻せません。`}
          answer="消す"
          disabled={state.busy}
          action={async () => {
            // 鍵を先に消す
            for (const { accountId, revisions } of groups) {
              if (reason === 'removed') await identity.forgetLeft(accountId);
              await library.discardLeft(accountId, revisions);
            }
            onDone();
            return null;
          }}
        />
      </div>
    </main>
  );
}
