// Точка входа PWA «Зелёный Страж»

import { getSettings, initDatabase } from './db.js';
import { renderPlantsView } from './ui-plants.js';
import { renderScheduleView } from './ui-schedule.js';
import { renderChatView } from './ui-chat.js';
import { renderSettingsView } from './ui-settings.js';

const VALID_TABS = ['plants', 'schedule', 'chat', 'settings'];
let currentTab = 'plants';
let deferredInstallPrompt = null;

const mainEl = document.getElementById('mainContent');
const headerSubtitleEl = document.getElementById('headerSubtitle');
const apiStatusDotEl = document.getElementById('apiStatusDot');
const installBtnEl = document.getElementById('installPwaBtn');
const modalBackdropEl = document.getElementById('modalBackdrop');
const modalTitleEl = document.getElementById('modalTitle');
const modalBodyEl = document.getElementById('modalBody');
const modalCloseBtnEl = document.getElementById('modalCloseBtn');
const busyOverlayEl = document.getElementById('busyOverlay');
const busyTitleEl = document.getElementById('busyTitle');
const busySubtitleEl = document.getElementById('busySubtitle');
const toastContainerEl = document.getElementById('toastContainer');

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'toast--error' : (type === 'ok' ? 'toast--ok' : '')}`;
  el.textContent = message;
  toastContainerEl.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, type === 'error' ? 5200 : 3400);
}

function setBusy(active, title = 'Выполняется…', subtitle = 'Пожалуйста, подождите') {
  if (active) {
    busyTitleEl.textContent = title;
    busySubtitleEl.textContent = subtitle;
    busyOverlayEl.classList.remove('hidden');
  } else {
    busyOverlayEl.classList.add('hidden');
  }
}

function openModal(title, htmlContent, onMount) {
  modalTitleEl.textContent = title;
  modalBodyEl.innerHTML = htmlContent;
  modalBackdropEl.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  if (typeof onMount === 'function') {
    onMount(modalBodyEl);
  }
}

function closeModal() {
  modalBackdropEl.classList.add('hidden');
  modalBodyEl.innerHTML = '';
  document.body.style.overflow = '';
}

async function updateHeader() {
  const settings = await getSettings();
  document.documentElement.dataset.theme = settings.theme || 'auto';
  headerSubtitleEl.textContent = settings.city || 'г. Красноярск';

  const hasKey = Boolean((settings.apiKey || '').trim());
  const hasProxy = Boolean((settings.proxyUrl || '').trim());

  if (hasKey && hasProxy) {
    apiStatusDotEl.textContent = 'Gemini + Прокси';
    apiStatusDotEl.className = 'status-pill status-pill--ok';
  } else if (hasKey) {
    apiStatusDotEl.textContent = 'Gemini OK';
    apiStatusDotEl.className = 'status-pill status-pill--ok';
  } else if (hasProxy) {
    apiStatusDotEl.textContent = 'Через прокси';
    apiStatusDotEl.className = 'status-pill status-pill--ok';
  } else {
    apiStatusDotEl.textContent = 'Нет ключа';
    apiStatusDotEl.className = 'status-pill status-pill--warn';
  }
}

const ctx = {
  escapeHtml,
  toast,
  setBusy,
  openModal,
  closeModal,
  navigate,
  refresh
};

async function refresh() {
  await updateHeader();

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === currentTab);
  });

  try {
    if (currentTab === 'plants') {
      await renderPlantsView(mainEl, ctx);
    } else if (currentTab === 'schedule') {
      await renderScheduleView(mainEl, ctx);
    } else if (currentTab === 'chat') {
      await renderChatView(mainEl, ctx);
    } else if (currentTab === 'settings') {
      await renderSettingsView(mainEl, ctx);
    }
  } catch (err) {
    console.error(err);
    mainEl.innerHTML = `
      <div class="card card--danger">
        <strong>Ошибка отображения раздела</strong>
        <p style="margin:6px 0 0; font-size:13px;">${escapeHtml(err.message)}</p>
      </div>
    `;
  }
}

function navigate(tab) {
  if (!VALID_TABS.includes(tab)) tab = 'plants';
  currentTab = tab;
  if (window.location.hash !== `#${tab}`) {
    history.replaceState(null, '', `#${tab}`);
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
  refresh();
}

// События навигации и модалок
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => navigate(btn.dataset.tab));
});

apiStatusDotEl.addEventListener('click', () => navigate('settings'));
apiStatusDotEl.style.cursor = 'pointer';

modalCloseBtnEl.addEventListener('click', closeModal);
modalBackdropEl.addEventListener('click', (e) => {
  if (e.target === modalBackdropEl) closeModal();
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modalBackdropEl.classList.contains('hidden')) {
    closeModal();
  }
});

// Установка PWA на экран Android
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  installBtnEl.classList.remove('hidden');
});

installBtnEl.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const choice = await deferredInstallPrompt.userChoice;
  if (choice.outcome === 'accepted') {
    toast('Приложение «Зелёный Страж» установлено на экран телефона!', 'ok');
    installBtnEl.classList.add('hidden');
  }
  deferredInstallPrompt = null;
});

window.addEventListener('appinstalled', () => {
  installBtnEl.classList.add('hidden');
});

// Регистрация Service Worker
function registerServiceWorker() {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('Service Worker не зарегистрирован:', err);
    });
  }
}

// Запуск приложения
async function bootstrap() {
  try {
    await initDatabase();
    const hashTab = window.location.hash.replace(/^#/, '');
    if (VALID_TABS.includes(hashTab)) {
      currentTab = hashTab;
    }
    registerServiceWorker();
    await refresh();
  } catch (err) {
    console.error('Ошибка запуска:', err);
    mainEl.innerHTML = `
      <div class="card card--danger">
        <strong>Не удалось запустить приложение</strong>
        <p>${escapeHtml(err.message)}</p>
      </div>
    `;
  }
}

bootstrap();
