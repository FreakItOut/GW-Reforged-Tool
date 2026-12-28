import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/shell.css';
import './styles/views.css';
import './styles/hud.css';
import App from './App';
import { HudApp } from './HudApp';

const hash = window.location.hash.replace(/^#\/?/, '').toLowerCase();
const isHud = hash === 'hud';
if (window.location.hash === '#/' || window.location.hash === '#') {
  // Normalise '#/' to the main app route.
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

const root = document.documentElement;
root.dataset.theme = 'dark';
root.dataset.accent = 'gold';
root.dataset.density = 'comfortable';
if (isHud) document.body.classList.add('hud-mode');

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(isHud ? <HudApp /> : <App />);
}
