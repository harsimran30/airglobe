import '@fontsource/barlow/latin-400.css';
import '@fontsource/barlow/latin-600.css';
import '@fontsource/barlow-condensed/latin-600.css';
import './style.css';
import { App } from './app';
import { WorkerClient, type WorkerLike } from './worker/client';
import { PreviewClient } from './preview/client';
import DataWorker from './worker/data.worker?worker&inline';

const source = () => (import.meta.env.MODE === 'preview' ? new PreviewClient() : new WorkerClient(() => new DataWorker({ name: 'aqi-data' }) as unknown as WorkerLike));
const start = () => new App(document.getElementById('app')!, source());

let app: App | undefined = start();

// A page kept in the back/forward cache is only paused; one being discarded is torn down.
addEventListener('pagehide', (e) => {
  if (e.persisted) return;
  app?.dispose();
  app = undefined;
});

// Installing and offline use need a real host; opened from disk, the app simply runs without them.
if (import.meta.env.PROD && import.meta.env.MODE !== 'preview' && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
  navigator.serviceWorker.register('./sw.js').catch((e) => console.debug('offline support:', e));
}

if (import.meta.env.DEV || import.meta.env.MODE === 'e2e') {
  Object.assign(window, { __app: { dispose: () => (app?.dispose(), (app = undefined)), start: () => (app = start()) } });
}
import.meta.hot?.dispose(() => app?.dispose());
