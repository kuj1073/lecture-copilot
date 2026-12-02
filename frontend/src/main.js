import { store } from './store.js';
import { loadConfig, resolveMode } from './config.js';
import { init } from './services/index.js';
import { mountTopbar } from './components/topbar.js';
import { mountViewer } from './components/viewer.js';
import { mountRecorderPanel } from './components/recorder-panel.js';
import { mountNotesPanel } from './components/notes-panel.js';
import { mountQaPanel } from './components/qa-panel.js';
import { mountToasts } from './components/toast.js';

async function boot() {
  mountToasts();
  const config = loadConfig();
  const mode = await resolveMode(config);
  await init({ config, mode });

  mountTopbar(document.getElementById('topbar'));
  mountViewer(document.getElementById('viewer'));
  mountRecorderPanel(document.getElementById('recorder'));
  mountNotesPanel(document.getElementById('notes'));
  mountQaPanel(document.getElementById('qa'));
  document.body.classList.remove('booting');

  // 개발 중 콘솔에서 상태 확인용: window.__store.get()
  window.__store = store;
}

boot().catch((err) => {
  console.error(err);
  document.body.classList.remove('booting');
  document.getElementById('viewer').textContent = `시작하지 못했습니다: ${err.message}`;
});
