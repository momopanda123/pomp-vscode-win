import '@xterm/xterm/css/xterm.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { installContextMenuGuard, installPlainPaste } from './components/ContextMenu';
import { installTooltips } from './tooltips';
import { installFocusMemory } from './focusMemory';
import { installWebviewTheme } from './theme';
import { ErrorBoundary } from './components/ErrorBoundary';
import { loadRememberedLocale } from './i18n';
import { hasHost } from './protocol';
import './styles/base.css';
import './styles/chat.css';
import './styles/chrome.css';
import './styles/picker.css';
import './styles/setup.css';
import './styles/work.css';
import './styles/shell.css';
import './styles/agents.css';

async function boot(): Promise<void> {
  installContextMenuGuard();
  installPlainPaste();
  installTooltips();
  installFocusMemory();
  // Vite removes the browser preview host and its fixtures from production bundles.
  if (import.meta.env.DEV && !hasHost()) {
    const { installMockHost } = await import('./dev/mockHost');
    installMockHost();
  }
  installWebviewTheme();

  await loadRememberedLocale();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}

void boot();
