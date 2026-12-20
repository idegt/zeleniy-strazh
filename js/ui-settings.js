// Вкладка «План и настройки»: приватный план квартиры с Google Диска с метками растений,
// настройки бесплатного Gemini API, опционального прокси, Google Календаря и резервных копий на Google Диск

import {
  DEFAULT_DRIVE_BACKUP_FOLDER_URL,
  DEFAULT_DRIVE_FLOOR_PLAN_URL,
  DEFAULT_GEMINI_MODELS
} from './config.js';
import {
  exportAllData,
  getAllPlants,
  getSettings,
  getStorageStats,
  importAllData,
  savePlant,
  saveSettings
} from './db.js';
import { compressImageFile } from './image.js';
import { listAvailableModels, testGeminiConnection } from './gemini.js';
import { authorizeGoogleCalendar, findOrCreatePlantsCalendar } from './calendar.js';
import {
  backupToGoogleDrive,
  downloadDriveBackupJson,
  downloadFloorPlanFromDrive,
  listDriveBackups
} from './drive.js';

let selectedPinPlantId = null;
let cachedDynamicModels = null;

export async function renderSettingsView(container, ctx) {
  const [settings, plants, stats] = await Promise.all([
    getSettings(),
    getAllPlants(),
    getStorageStats()
  ]);

  if (plants.length > 0 && (!selectedPinPlantId || !plants.some((p) => p.id === selectedPinPlantId))) {
    selectedPinPlantId = plants[0].id;
  }

  const esc = ctx.escapeHtml;
  const models = cachedDynamicModels || DEFAULT_GEMINI_MODELS;
  const hasCurrentModel = models.some((m) => m.id === settings.geminiModel);
  const modelOptions = [
    ...(hasCurrentModel ? [] : [{ id: settings.geminiModel, label: settings.geminiModel }]),
    ...models
  ].map((m) => `<option value="${esc(m.id)}" ${m.id === settings.geminiModel ? 'selected' : ''}>${esc(m.label || m.id)}</option>`).join('');

  const floorPlanSrc = settings.floorPlanMode === 'custom'
    ? (settings.customFloorPlanDataUrl || '')
    : (settings.floorPlanMode === 'gdrive' ? (settings.cachedFloorPlanDataUrl || '') : '');

  const syncedLabel = settings.floorPlanSyncedAt
    ? new Date(settings.floorPlanSyncedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';

  const lastBackupLabel = settings.lastDriveBackupAt
    ? new Date(settings.lastDriveBackupAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';

  const pinChipsHtml = plants.map((p, idx) => {
    const isPlaced = typeof p.pinX === 'number' && typeof p.pinY === 'number';
    const isActive = p.id === selectedPinPlantId;
    return `
      <button
        type="button"
        class="pin-chip ${isActive ? 'active' : ''} ${isPlaced ? 'pin-chip--placed' : ''}"
        data-select-pin="${esc(p.id)}"
      >
        ${idx + 1}. ${esc(p.name)}
      </button>
    `;
  }).join('');

  const pinsOverlayHtml = plants.map((p, idx) => {
    if (typeof p.pinX !== 'number' || typeof p.pinY !== 'number') return '';
    const isActive = p.id === selectedPinPlantId;
    return `
      <div
        class="floorplan-pin ${isActive ? 'floorplan-pin--active' : ''}"
        style="left:${(p.pinX * 100).toFixed(2)}%; top:${(p.pinY * 100).toFixed(2)}%;"
      >
        ${idx + 1}
      </div>
    `;
  }).join('');

  const activePlant = plants.find((p) => p.id === selectedPinPlantId);
  const usageMb = stats.usageBytes ? `${(stats.usageBytes / (1024 * 1024)).toFixed(1)} МБ` : '—';

  const planSubtitle = settings.floorPlanMode === 'custom' && floorPlanSrc
    ? `Локальный файл с телефона (${esc(settings.floorPlanName || 'план')})`
    : (floorPlanSrc
      ? `☁️ Приватный Google Диск (${esc(settings.floorPlanName || 'plan_kvartiry.jpg')}${syncedLabel ? `, синхр. ${syncedLabel}` : ''})`
      : 'Приватный Google Диск — план ещё не загружен на это устройство');

  container.innerHTML = `
    <!-- Блок 1: Приватный план квартиры с Google Диска -->
    <section class="card">
      <div class="flex-between mb-8">
        <div>
          <h2 class="section-title">🗺️ План квартиры (приватно)</h2>
          <p class="section-sub">${planSubtitle}</p>
        </div>
      </div>

      <div class="field">
        <label for="driveFloorPlanUrlInput">Ссылка на файл плана в Google Диске</label>
        <input
          id="driveFloorPlanUrlInput"
          class="input"
          type="url"
          value="${esc(settings.driveFloorPlanUrl || DEFAULT_DRIVE_FLOOR_PLAN_URL)}"
          placeholder="https://drive.google.com/file/d/.../view"
        />
        <div class="field-hint">
          Файл остаётся закрытым на вашем Google Диске и не публикуется на GitHub. При изменении плана на Диске нажмите «Обновить» (или приложение подтянет изменения автоматически при активной сессии Google).
        </div>
      </div>

      ${floorPlanSrc ? `
        <p class="muted mb-8">
          Выберите растение ниже и <strong>коснитесь нужной точки на плане</strong> — ИИ получит план с подписанными метками, компасом С/Ю и окнами.
        </p>
        <div class="pin-selector">${pinChipsHtml}</div>
        <div id="floorplanContainer" class="floorplan-wrap mb-8">
          <img id="floorplanImage" class="floorplan-img" src="${floorPlanSrc}" alt="План квартиры с компасом С/Ю" />
          ${pinsOverlayHtml}
        </div>
        <div class="flex-between mb-12">
          <span class="muted" style="font-size:12px;">
            ${activePlant
              ? (typeof activePlant.pinX === 'number'
                ? `📍 «${esc(activePlant.name)}» отмечено на плане`
                : `Коснитесь плана, чтобы поставить «${esc(activePlant.name)}»`)
              : ''}
          </span>
          ${activePlant && typeof activePlant.pinX === 'number'
            ? `<button id="clearActivePinBtn" class="btn btn--secondary btn--sm" type="button">Убрать метку</button>`
            : ''}
        </div>
      ` : `
        <div class="card card--warn mb-12" style="font-size:13px;">
          <strong>План квартиры ещё не загружен на это устройство.</strong>
          <div style="margin-top:4px;">
            Нажмите кнопку ниже, чтобы скачать приватный файл с вашего Google Диска (нужно включить <strong>Google Drive API</strong> в Google Cloud и заполнить Google OAuth Client ID ниже), либо выберите файл прямо с телефона.
          </div>
        </div>
      `}

      <div class="flex-row">
        <button id="syncDrivePlanBtn" class="btn btn--primary btn--sm" type="button">
          ☁️ ${floorPlanSrc ? 'Обновить план с Google Диска' : 'Загрузить план с Google Диска'}
        </button>
        <label class="btn btn--secondary btn--sm" style="cursor:pointer;">
          📤 Выбрать файл с телефона
          <input id="customPlanInput" type="file" accept="image/*" style="display:none;" />
        </label>
      </div>
    </section>

    <!-- Блок 2: Бесплатный Gemini API -->
    <section class="card">
      <h2 class="section-title mb-8">🤖 Бесплатная модель Gemini (без подписки)</h2>
      <p class="muted mb-12">
        Получите бесплатный API-ключ на <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener" style="color:var(--primary); font-weight:600;">aistudio.google.com/apikey</a> (карта не требуется). Ключ хранится только на вашем телефоне и не попадает в резервные копии.
      </p>

      <div class="field">
        <label for="apiKeyInput">Gemini API-ключ (Google AI Studio)</label>
        <div class="input-row">
          <input id="apiKeyInput" class="input" type="password" value="${esc(settings.apiKey)}" placeholder="AQ.… или AIzaSy…" autocomplete="off" />
          <button id="toggleApiKeyBtn" class="btn btn--secondary btn--sm" type="button">👁️</button>
        </div>
      </div>

      <div class="field">
        <label for="modelSelect">Модель Gemini</label>
        <div class="input-row">
          <select id="modelSelect" class="select">${modelOptions}</select>
          <button id="refreshModelsBtn" class="btn btn--secondary btn--sm" type="button" title="Загрузить актуальные модели из API">🔄</button>
        </div>
        <div class="field-hint">По умолчанию используется <code>gemini-flash-latest</code> — актуальная базовая бесплатная модель с автопереходом на резерв при перегрузке (503).</div>
      </div>

      <div class="field">
        <label for="proxyUrlInput">Прокси URL (необязательно — для работы из РФ без VPN)</label>
        <input id="proxyUrlInput" class="input" type="url" value="${esc(settings.proxyUrl)}" placeholder="https://green-guardian-proxy.ваш-логин.workers.dev" />
        <div class="field-hint">Оставьте пустым, если используете VPN на телефоне. В папке проекта <code>cloudflare-worker/</code> есть готовый бесплатный прокси.</div>
      </div>

      <div class="field">
        <label for="proxyTokenInput">Секретный токен прокси (если задан в Cloudflare Worker)</label>
        <input id="proxyTokenInput" class="input" type="password" value="${esc(settings.proxyToken)}" placeholder="Необязательно" autocomplete="off" />
      </div>

      <div class="flex-row mt-12">
        <button id="saveGeminiBtn" class="btn btn--primary" type="button">💾 Сохранить</button>
        <button id="testGeminiBtn" class="btn btn--outline" type="button">⚡ Проверить связь</button>
      </div>
    </section>

    <!-- Блок 3: Квартира, Google Календарь и Google Диск -->
    <section class="card">
      <h2 class="section-title mb-8">📅 Профиль, Google Календарь и Google Диск</h2>
      <div class="row-2">
        <div class="field">
          <label for="cityInput">Город</label>
          <input id="cityInput" class="input" type="text" value="${esc(settings.city)}" placeholder="г. Красноярск" />
        </div>
        <div class="field">
          <label for="calNameInput">Календарь</label>
          <input id="calNameInput" class="input" type="text" value="${esc(settings.calendarName)}" placeholder="Растения" />
        </div>
      </div>

      <div class="field">
        <label for="timezoneInput">Часовой пояс (IANA)</label>
        <input id="timezoneInput" class="input" type="text" value="${esc(settings.timezone)}" placeholder="Asia/Krasnoyarsk" />
      </div>

      <div class="field">
        <label for="googleClientIdInput">Google OAuth Client ID (для Календаря и Google Диска)</label>
        <input id="googleClientIdInput" class="input" type="text" value="${esc(settings.googleClientId)}" placeholder="123456789012-xxxx.apps.googleusercontent.com" />
        <div class="field-hint">
          Копируйте именно <strong>Client ID</strong> (заканчивается на <code>.apps.googleusercontent.com</code>). В проекте Google Cloud должны быть включены <strong>Google Calendar API</strong> и <strong>Google Drive API</strong>.
        </div>
      </div>

      <div class="field">
        <label for="googleAccountEmailInput">Google-аккаунт (email)</label>
        <input id="googleAccountEmailInput" class="input" type="email" value="${esc(settings.googleAccountEmail)}" placeholder="name@gmail.com" />
        <div class="field-hint">Укажите ваш Gmail для Календаря и Google Диска (он также должен быть добавлен в Test users в Google Cloud).</div>
      </div>

      <div class="flex-row mt-12">
        <button id="saveProfileBtn" class="btn btn--primary" type="button">💾 Сохранить профиль</button>
        <button id="testGoogleCalBtn" class="btn btn--secondary" type="button">🔐 Проверить Google</button>
      </div>
    </section>

    <!-- Блок 4: Резервное копирование на Google Диск и локально -->
    <section class="card">
      <h2 class="section-title mb-8">☁️ Резервное копирование и тема</h2>

      <div class="field">
        <label for="driveBackupFolderUrlInput">Папка Google Диска для резервных копий</label>
        <input
          id="driveBackupFolderUrlInput"
          class="input"
          type="url"
          value="${esc(settings.driveBackupFolderUrl || DEFAULT_DRIVE_BACKUP_FOLDER_URL)}"
          placeholder="https://drive.google.com/drive/folders/..."
        />
        <div class="field-hint">
          В эту папку сохраняются: полный файл восстановления JSON (без секретных API-ключей), читаемый архив диагнозов/графиков/чата (.md) и папка <code>Фото_растений</code> с вашими снимками.
        </div>
      </div>

      <label style="display:flex; align-items:flex-start; gap:8px; font-size:13px; margin-bottom:12px; cursor:pointer;">
        <input id="backupIncludeMediaCb" type="checkbox" checked style="margin-top:3px; accent-color:var(--primary);" />
        <span>Также выгружать отдельные фото растений (в подпапку «Фото_растений») и читаемый отчёт (.md)</span>
      </label>

      <p class="muted mb-8">
        На телефоне сейчас: растений — ${stats.plantsCount}, осмотров с фото — ${stats.diagnosesCount}, графиков — ${stats.schedulesCount}, сообщений чата — ${stats.chatCount} (~${usageMb}).
        ${lastBackupLabel ? `<br/>Последняя копия на Google Диске: <strong>${esc(lastBackupLabel)}</strong>` : ''}
      </p>

      <div style="display:flex; flex-direction:column; gap:8px;" class="mb-12">
        <button id="driveBackupBtn" class="btn btn--primary btn--block" type="button">
          ☁️ Сохранить резервную копию на Google Диск
        </button>
        <button id="driveRestoreBtn" class="btn btn--outline btn--block" type="button">
          📥 Восстановить резервную копию с Google Диска
        </button>
      </div>

      <div class="divider"></div>

      <div class="field">
        <label for="themeSelect">Оформление</label>
        <select id="themeSelect" class="select">
          <option value="auto" ${settings.theme === 'auto' ? 'selected' : ''}>Системная (авто)</option>
          <option value="light" ${settings.theme === 'light' ? 'selected' : ''}>Светлая</option>
          <option value="dark" ${settings.theme === 'dark' ? 'selected' : ''}>Тёмная</option>
        </select>
      </div>

      <div class="flex-row">
        <button id="exportJsonBtn" class="btn btn--secondary btn--sm" type="button">⬇️ Скачать JSON локально</button>
        <label class="btn btn--secondary btn--sm" style="cursor:pointer;">
          ⬆️ Восстановить из файла
          <input id="importJsonInput" type="file" accept="application/json,.json" style="display:none;" />
        </label>
      </div>
      <div class="field-hint mt-8">🔒 API-ключ Gemini и токен прокси автоматически исключаются из JSON-копий для безопасности.</div>
    </section>
  `;

  // --- Сбор полей профиля и Диска ---
  const collectProfileAndDriveFields = () => ({
    city: container.querySelector('#cityInput').value.trim() || 'г. Красноярск',
    calendarName: container.querySelector('#calNameInput').value.trim() || 'Растения',
    timezone: container.querySelector('#timezoneInput').value.trim() || 'Asia/Krasnoyarsk',
    googleClientId: container.querySelector('#googleClientIdInput').value.trim(),
    googleAccountEmail: container.querySelector('#googleAccountEmailInput').value.trim(),
    driveFloorPlanUrl: container.querySelector('#driveFloorPlanUrlInput').value.trim() || DEFAULT_DRIVE_FLOOR_PLAN_URL,
    driveBackupFolderUrl: container.querySelector('#driveBackupFolderUrlInput').value.trim() || DEFAULT_DRIVE_BACKUP_FOLDER_URL
  });

  // --- Обработчики плана квартиры ---
  container.querySelectorAll('button[data-select-pin]').forEach((btn) => {
    btn.onclick = () => {
      selectedPinPlantId = btn.dataset.selectPin;
      ctx.refresh();
    };
  });

  const floorplanEl = container.querySelector('#floorplanContainer');
  if (floorplanEl && activePlant) {
    floorplanEl.onclick = async (e) => {
      const rect = floorplanEl.getBoundingClientRect();
      const x = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
      const y = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));
      await savePlant({ ...activePlant, pinX: x, pinY: y });
      ctx.toast(`Метка «${activePlant.name}» сохранена на плане!`, 'ok');

      const nextUnplaced = plants.find((p) => p.id !== activePlant.id && typeof p.pinX !== 'number');
      if (nextUnplaced) selectedPinPlantId = nextUnplaced.id;
      ctx.refresh();
    };
  }

  const clearPinBtn = container.querySelector('#clearActivePinBtn');
  if (clearPinBtn && activePlant) {
    clearPinBtn.onclick = async () => {
      await savePlant({ ...activePlant, pinX: null, pinY: null });
      ctx.toast(`Метка «${activePlant.name}» убрана с плана.`);
      ctx.refresh();
    };
  }

  // Загрузка / обновление приватного плана квартиры с Google Диска
  container.querySelector('#syncDrivePlanBtn').onclick = async () => {
    const updated = await saveSettings(collectProfileAndDriveFields());
    try {
      ctx.setBusy(true, 'Загружаем план с Google Диска…', 'Приватный доступ через ваш аккаунт Google');
      const res = await downloadFloorPlanFromDrive({
        clientId: updated.googleClientId,
        loginHint: updated.googleAccountEmail,
        fileUrlOrId: updated.driveFloorPlanUrl
      });
      ctx.setBusy(false);
      ctx.toast(`План «${res.name}» загружен с Google Диска и сохранён локально!`, 'ok');
      ctx.refresh();
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
    }
  };

  // Резервная загрузка локального файла плана с телефона
  const customPlanInput = container.querySelector('#customPlanInput');
  customPlanInput.onchange = async () => {
    const file = customPlanInput.files?.[0];
    if (!file) return;
    try {
      ctx.setBusy(true, 'Сохраняем план с телефона…', 'Сжимаем изображение');
      const comp = await compressImageFile(file, 1600, 0.88);
      await saveSettings({
        floorPlanMode: 'custom',
        customFloorPlanDataUrl: comp.dataUrl,
        floorPlanName: file.name || 'plan_kvartiry.jpg'
      });
      ctx.setBusy(false);
      ctx.toast('План квартиры сохранён локально в телефоне!', 'ok');
      ctx.refresh();
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
    }
  };

  // --- Обработчики Gemini ---
  const apiKeyInput = container.querySelector('#apiKeyInput');
  container.querySelector('#toggleApiKeyBtn').onclick = () => {
    apiKeyInput.type = apiKeyInput.type === 'password' ? 'text' : 'password';
  };

  const collectGeminiFields = () => ({
    apiKey: container.querySelector('#apiKeyInput').value.trim(),
    geminiModel: container.querySelector('#modelSelect').value,
    proxyUrl: container.querySelector('#proxyUrlInput').value.trim().replace(/\/+$/, ''),
    proxyToken: container.querySelector('#proxyTokenInput').value.trim()
  });

  container.querySelector('#saveGeminiBtn').onclick = async () => {
    await saveSettings(collectGeminiFields());
    ctx.toast('Настройки Gemini сохранены!', 'ok');
    ctx.refresh();
  };

  container.querySelector('#refreshModelsBtn').onclick = async () => {
    const updated = await saveSettings(collectGeminiFields());
    try {
      ctx.setBusy(true, 'Загружаем модели Gemini…', 'Запрашиваем актуальный список из API');
      cachedDynamicModels = await listAvailableModels(updated);
      ctx.setBusy(false);
      ctx.toast(`Загружено доступных моделей: ${cachedDynamicModels.length}`, 'ok');
      ctx.refresh();
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
    }
  };

  container.querySelector('#testGeminiBtn').onclick = async () => {
    const updated = await saveSettings(collectGeminiFields());
    try {
      ctx.setBusy(true, 'Проверяем связь с Gemini…', `Модель: ${updated.geminiModel}`);
      const res = await testGeminiConnection(updated);
      ctx.setBusy(false);
      ctx.toast(`Связь успешна! Модель ${res.modelUsed} ответила: «${res.text.slice(0, 40)}»`, 'ok');
      ctx.refresh();
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
    }
  };

  // --- Профиль и Google Календарь + Диск ---
  container.querySelector('#saveProfileBtn').onclick = async () => {
    await saveSettings(collectProfileAndDriveFields());
    ctx.toast('Настройки профиля и Google сохранены!', 'ok');
    ctx.refresh();
  };

  container.querySelector('#testGoogleCalBtn').onclick = async () => {
    const updated = await saveSettings(collectProfileAndDriveFields());
    try {
      ctx.setBusy(true, 'Подключаемся к Google…', `Авторизация Календаря «${updated.calendarName}» и Google Диска`);
      const token = await authorizeGoogleCalendar(updated.googleClientId, {
        forcePrompt: true,
        loginHint: updated.googleAccountEmail
      });
      const cal = await findOrCreatePlantsCalendar(token, updated.calendarName, updated.timezone);
      ctx.setBusy(false);
      ctx.toast(
        cal.created
          ? `Успешно! Создан календарь «${cal.summary}», доступ к Диску активен.`
          : `Успешно! Найден календарь «${cal.summary}», доступ к Диску активен.`,
        'ok'
      );
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
    }
  };

  // --- Резервное копирование на Google Диск ---
  container.querySelector('#driveBackupBtn').onclick = async () => {
    const updated = await saveSettings(collectProfileAndDriveFields());
    const uploadPhotosAndReport = container.querySelector('#backupIncludeMediaCb').checked;
    try {
      ctx.setBusy(true, 'Создаём резервную копию…', 'Подключаемся к Google Диску');
      const res = await backupToGoogleDrive({
        clientId: updated.googleClientId,
        loginHint: updated.googleAccountEmail,
        folderUrlOrId: updated.driveBackupFolderUrl,
        uploadPhotosAndReport,
        onProgress: (msg) => ctx.setBusy(true, 'Резервное копирование на Google Диск…', msg)
      });
      ctx.setBusy(false);
      const photoSummary = uploadPhotosAndReport
        ? `, новых фото: ${res.uploadedPhotosCount}${res.skippedPhotosCount ? ` (уже на Диске: ${res.skippedPhotosCount})` : ''}`
        : '';
      ctx.toast(`Копия сохранена на Google Диск! Файл: ${res.jsonFileName}${photoSummary}.`, 'ok');
      ctx.refresh();
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
    }
  };

  // --- Восстановление с Google Диска ---
  container.querySelector('#driveRestoreBtn').onclick = async () => {
    const updated = await saveSettings(collectProfileAndDriveFields());
    try {
      ctx.setBusy(true, 'Загружаем список копий…', 'Читаем папку резервных копий на Google Диске');
      const files = await listDriveBackups({
        clientId: updated.googleClientId,
        loginHint: updated.googleAccountEmail,
        folderUrlOrId: updated.driveBackupFolderUrl
      });
      ctx.setBusy(false);

      if (!files.length) {
        ctx.toast('В папке Google Диска пока нет сохранённых резервных копий.', 'info');
        return;
      }

      const listHtml = files.map((f) => {
        const dt = f.createdTime ? new Date(f.createdTime).toLocaleString('ru-RU') : '';
        const sizeKb = f.size ? `${Math.max(1, Math.round(Number(f.size) / 1024))} КБ` : '';
        return `
          <div class="rec-item flex-between">
            <div style="min-width:0;">
              <strong style="font-size:13px; word-break:break-all;">${esc(f.name)}</strong>
              <div class="muted" style="font-size:12px;">${esc(dt)}${sizeKb ? ` • ${sizeKb}` : ''}</div>
            </div>
            <button class="btn btn--primary btn--sm" data-restore-id="${esc(f.id)}" data-restore-name="${esc(f.name)}" type="button">
              Восстановить
            </button>
          </div>
        `;
      }).join('');

      ctx.openModal(
        'Восстановление с Google Диска',
        `<p class="muted mb-12">Выберите копию. Все растения, фото, диагнозы, графики и чат будут восстановлены; ваш локальный API-ключ Gemini сохранится.</p>${listHtml}`,
        (bodyEl) => {
          bodyEl.addEventListener('click', async (e) => {
            const btn = e.target.closest('button[data-restore-id]');
            if (!btn) return;
            const fileId = btn.dataset.restoreId;
            const fileName = btn.dataset.restoreName;
            if (!confirm(`Восстановить данные из «${fileName}»? Текущие локальные данные будут заменены.`)) return;
            try {
              ctx.setBusy(true, 'Восстанавливаем данные…', `Скачиваем ${fileName}`);
              const payload = await downloadDriveBackupJson({
                clientId: updated.googleClientId,
                loginHint: updated.googleAccountEmail,
                fileId
              });
              await importAllData(payload);
              ctx.setBusy(false);
              ctx.closeModal();
              ctx.toast('Данные успешно восстановлены с Google Диска!', 'ok');
              ctx.refresh();
            } catch (err) {
              ctx.setBusy(false);
              ctx.toast(`Ошибка восстановления: ${err.message}`, 'error');
            }
          });
        }
      );
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
    }
  };

  // --- Тема и локальный бэкап ---
  container.querySelector('#themeSelect').onchange = async (e) => {
    const theme = e.target.value;
    await saveSettings({ theme });
    document.documentElement.dataset.theme = theme;
    ctx.toast('Тема обновлена.');
  };

  container.querySelector('#exportJsonBtn').onclick = async () => {
    try {
      const payload = await exportAllData({ includeSecrets: false });
      const json = JSON.stringify(payload, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dt = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `zeleniy-strazh-backup-${dt}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      ctx.toast('Резервная копия JSON сохранена (без API-ключей)!', 'ok');
    } catch (err) {
      ctx.toast(err.message, 'error');
    }
  };

  const importInput = container.querySelector('#importJsonInput');
  importInput.onchange = async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    if (!confirm('Восстановление заменит текущие данные в приложении данными из файла (API-ключ сохранится). Продолжить?')) {
      importInput.value = '';
      return;
    }
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      await importAllData(payload);
      ctx.toast('Данные успешно восстановлены из файла!', 'ok');
      ctx.refresh();
    } catch (err) {
      ctx.toast(`Ошибка восстановления: ${err.message}`, 'error');
    } finally {
      importInput.value = '';
    }
  };
}
