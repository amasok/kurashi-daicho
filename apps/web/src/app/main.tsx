import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { guardScreen } from './app-lock-gate.tsx';
import { App } from './app.tsx';
import { startApp } from './compose.ts';
import { watchHiddenAmounts } from './hidden-amounts.ts';
import { LosingNote } from './losing-note.tsx';
import { watchInstall } from './install.ts';
import { watchNews } from './news.ts';
import { takeInviteLink } from './invite-link.ts';
import { startServiceWorker } from './service-worker.ts';
import { ScreenBoundary } from '../contexts/library/ui/screen-boundary.tsx';
import { showRates } from '../contexts/rates/index.ts';
import './styles.css';

// 招待の秘密を、ほかの何よりも先にアドレス欄から消す
const invite = takeInviteLink();

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');

// ブラウザは、画面ができる前に知らせてくることがある
const install = watchInstall();
const amounts = watchHiddenAmounts();
const news = watchNews();

// 招待の秘密は、もうアドレス欄にない
const updates =
  'serviceWorker' in navigator && import.meta.env.PROD ? startServiceWorker(invite !== null) : null;

const { identity, appLock, library, agents, households, reminder, signals, rates } = startApp();
// 中身を描くより先に、文書から外せるようにする
guardScreen(appLock, root);
if (invite !== null) households.receiveFromUrl(invite);

const shownRates = showRates(rates);

/** 例外には記録の中身が入りうるので、公開した画面では、React にも console へ出させない */
const silent = () => undefined;
const errorHandlers = import.meta.env.PROD
  ? { onCaughtError: silent, onUncaughtError: silent, onRecoverableError: silent }
  : {};

createRoot(root, errorHandlers).render(
  <StrictMode>
    <ScreenBoundary place="app" path="" note={<LosingNote library={library} />}>
      <App
        identity={identity}
        appLock={appLock}
        library={library}
        agents={agents}
        households={households}
        reminder={reminder}
        signals={signals}
        updates={updates}
        install={install}
        amounts={amounts}
        news={news}
        rates={shownRates}
      />
    </ScreenBoundary>
  </StrictMode>,
);
