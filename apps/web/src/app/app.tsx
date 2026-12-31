import { useEffect, useSyncExternalStore } from 'react';
import type { Agents } from '../contexts/agent/index.ts';
import type { Households } from '../contexts/household/index.ts';
import { JoinNote } from '../contexts/household/ui/bars.tsx';
import type { AppLockControl, Identity, View } from '../contexts/identity/index.ts';
import { IdentityScreens } from '../contexts/identity/ui/identity-screens.tsx';
import type { Library } from '../contexts/library/index.ts';
import { HiddenAmountsProvider } from '../contexts/library/ui/amount.tsx';
import { RatesProvider } from '../contexts/library/ui/rates.tsx';
import { DEADLINES_PATH, isForm } from '../contexts/library/ui/navigation.ts';
import type { ShownRates } from '../contexts/rates/index.ts';
import type { Reminder, Signals } from '../contexts/reminder/index.ts';
import { Cover, LateCheck } from './cover.tsx';
import { StillConnectedNote } from './still-connected.tsx';
import type { HiddenAmounts } from './hidden-amounts.ts';
import type { Install } from './install.ts';
import { InstallBar } from './install-guide.tsx';
import { useLeaveWarning } from './use-leave-warning.ts';
import { Home } from './home.tsx';
import { LeftBehindScreen, useLeftBehind } from './left-behind.tsx';
import type { News } from './news.ts';
import { useReadAhead } from './read-ahead.ts';
import type { Updates } from './service-worker.ts';
import { goTo, usePath } from './use-path.ts';
import { TrialNote, WAITLIST_PATH, WaitlistScreen } from './waitlist.tsx';

const noSubscription = () => () => undefined;
const noUpdate = () => false;

export function App({
  identity,
  appLock,
  library,
  agents,
  households,
  reminder,
  signals,
  updates,
  install,
  amounts,
  news,
  rates,
}: {
  identity: Identity;
  appLock: AppLockControl;
  library: Library;
  agents: Agents;
  households: Households;
  reminder: Reminder;
  signals: Signals;
  updates: Updates | null;
  install: Install;
  amounts: HiddenAmounts;
  news: News;
  rates: ShownRates;
}) {
  const state = useSyncExternalStore(identity.subscribe, identity.state);
  const updateReady = useSyncExternalStore(
    updates?.subscribe ?? noSubscription,
    updates?.isReady ?? noUpdate,
  );
  const lock = useSyncExternalStore(appLock.subscribe, appLock.state);
  // ロックしているかが分かるまでは、起動の画面のままにする
  const view: View =
    lock.phase !== 'checking'
      ? state.view
      : lock.unreadable
        ? { screen: 'unreachable', reason: lock.unreadable }
        : { screen: 'starting' };
  const products = useSyncExternalStore(library.subscribe, library.state);
  const agentsState = useSyncExternalStore(agents.subscribe, agents.state);
  const householdState = useSyncExternalStore(households.subscribe, households.state);
  const { checking, left, count, recheck } = useLeftBehind(identity, library, view);
  const { hidden } = useSyncExternalStore(amounts.subscribe, amounts.state);
  const path = usePath();
  useReadAhead(view.screen === 'open' ? products.status !== 'opening' : view.screen !== 'starting');
  const invited = householdState.joining !== null;
  // 読み直すと、入力した内容や、端末に残していない変更が消える
  const making =
    agentsState.connecting !== null ||
    householdState.sending !== null ||
    householdState.invite !== null;
  const entering =
    making ||
    householdState.joining !== null ||
    householdState.review !== null ||
    (view.screen === 'open' && (isForm(path) || (!products.kept && products.unsent > 0)));
  useLeaveWarning(making || (view.screen === 'open' && !products.kept && products.unsent > 0));
  useOpenDeadlines(view.screen === 'open' && !entering);
  useEffect(() => {
    // 次にログインしたときは、一覧から始める。待機リストだけは、ログインしていない人も開ける
    if (view.screen === 'entry' && window.location.pathname !== WAITLIST_PATH)
      goTo('/', { replace: true });
    // ログインしている人には、待機リストは要らない。番地を残すと、ログアウトした後に出る
    if (view.screen === 'open' && window.location.pathname === WAITLIST_PATH)
      goTo('/', { replace: true });
  }, [view.screen]);
  // はじめて使う端末では、いまの版の知らせを出さない。中身に戻れるときと、
  // ログインが切れたなどの知らせがあるときは、前から使っている端末
  const isNewHere = view.screen === 'entry' && !view.canReturn && view.notice === null;
  useEffect(() => {
    if (isNewHere) news.begin();
  }, [news, isNewHere]);

  return (
    <HiddenAmountsProvider value={hidden}>
      {view.screen === 'open' ? (
        <RatesProvider value={rates}>
          <Home
            key={view.account.accountId}
            identity={identity}
            appLock={appLock}
            library={library}
            agents={agents}
            households={households}
            reminder={reminder}
            signals={signals}
            view={view}
            state={state}
            install={install}
            amounts={amounts}
            news={news}
            updateReady={updateReady}
          />
        </RatesProvider>
      ) : view.screen === 'starting' ||
        view.screen === 'closed' ||
        view.screen === 'unreachable' ? (
        <Cover
          onRetry={() => {
            void appLock.start();
            void identity.start();
          }}
          view={view}
          busy={state.busy}
          invited={invited}
          drafting={state.drafting}
        />
      ) : left ? (
        <LeftBehindScreen
          key={left.reason}
          identity={identity}
          library={library}
          view={view}
          state={state}
          left={left}
          onDone={recheck}
        />
      ) : checking ? (
        <LateCheck invited={invited} drafting={state.drafting} />
      ) : view.screen === 'entry' && path === WAITLIST_PATH ? (
        <WaitlistScreen identity={identity} />
      ) : (
        <IdentityScreens
          identity={identity}
          state={state}
          unsent={count}
          invite={
            <>
              <InstallBar install={install} unsent={count} />
              <JoinNote state={householdState} />
            </>
          }
          trial={<TrialNote invited={invited} />}
          afterKeyChange={<StillConnectedNote identity={identity} agents={agents} online />}
        />
      )}
      <div role="status">
        {lock.turnedOff && (
          <div className="update">
            <p>
              使えるパスキーがなくなったので、「開くときにパスキーで確かめる」を切りました。パスキーを足すと、また入れられます。
            </p>
            <button
              type="button"
              onClick={() => {
                appLock.dismiss();
              }}
            >
              閉じる
            </button>
          </div>
        )}
        {!lock.turnedOff && updateReady && !state.drafting && !entering && (
          <div className="update">
            <p>新しい版があります</p>
            <button type="button" onClick={updates?.apply}>
              更新する
            </button>
          </div>
        )}
      </div>
    </HiddenAmountsProvider>
  );
}

/** 通知を押して戻ってきたら、期限の画面に移る。入力の途中なら、そのままにする */
function useOpenDeadlines(movable: boolean): void {
  useEffect(() => {
    if (!movable || !('serviceWorker' in navigator)) return;
    const { serviceWorker } = navigator;
    const open = ({ data }: MessageEvent) => {
      // 送ってくるのは、push.js だけ
      if (data === 'open-deadlines') goTo(DEADLINES_PATH);
    };
    serviceWorker.addEventListener('message', open);
    return () => {
      serviceWorker.removeEventListener('message', open);
    };
  }, [movable]);
}
