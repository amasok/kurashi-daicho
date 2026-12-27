import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { startApp } from './compose.ts';
import { startServiceWorker } from './service-worker.ts';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');

const updates = 'serviceWorker' in navigator && import.meta.env.PROD ? startServiceWorker() : null;

const { identity, library, agents } = startApp();

createRoot(root).render(
  <StrictMode>
    <App identity={identity} library={library} agents={agents} updates={updates} />
  </StrictMode>,
);
