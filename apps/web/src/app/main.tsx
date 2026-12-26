import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import { startServiceWorker } from './service-worker.ts';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');

const updates = 'serviceWorker' in navigator && import.meta.env.PROD ? startServiceWorker() : null;

createRoot(root).render(
  <StrictMode>
    <App updates={updates} />
  </StrictMode>,
);
