// First: zod without its eval probe (CSP), before any schema exists (W1-10).
import './lib/zod-config';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applySettings, englishPending } from './lib/settings';
import { restoreWidths } from './lib/sidebar-width';
import { installPointerDownFallback } from './lib/pointer-fallback';
import './styles.css';

applySettings();
restoreWidths();
// WebKit drops the `pointerdown` of the first press after a native drag and drop (ABN-W1).
installPointerDownFallback();

const mount = () =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

// English interface: its texts come as an own chunk (R3-P06); the first render waits for them, so nothing flickers
// from German to English. If they fail to load, the app starts in German.
const english = englishPending();
if (english) void english.catch(() => undefined).then(mount);
else mount();
