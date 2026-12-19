// Вкладка «План и настройки»: интерактивный план квартиры с метками растений,
// настройки бесплатного Gemini API, опционального прокси, Google Календаря и резервных копий JSON

import { DEFAULT_GEMINI_MODELS, EMBEDDED_FLOOR_PLAN_PATH } from './config.js';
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

  const floorPlanSrc = settings.floorPlanMode === 'custom' && settings.customFloorPlanDataUrl
    ? settings.customFloorPlanDataUrl
    : (settings.floorPlanMode === 'none' ? '' : EMBEDDED_FLOOR_PLAN_PATH);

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

  container.innerHTML = `
    <!-- Блок 1: Интерактивный план квартиры -->
    <section class="card">
      <div class="flex-between mb-8">
        <div>
          <h2 class="section-title">🗺️ План квартиры</h2>
          <p class="section-sub">
            ${settings.floorPlanMode === 'embedded'
              ? 'Используется встроенный файл план_квартиры.jpg'
              : (settings.floorPlanMode === 'custom' ? `Загружен ваш файл (${esc(settings.floorPlanName || 'план')})` : 'План не задан (диагностика будет остановлена по правилу 3)')}
          </p>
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
        <div class="card card--danger mb-12">
          План квартиры отсутствует. Восстановите встроенный план или загрузите новый файл.
        </div>
      `}

      <div class="flex-row">
        <label class="btn btn--secondary btn--sm" style="cursor:pointer;">
          📤 Заменить план с телефона
          <input id="customPlanInput" type="file" accept="image/*" style="display:none;" />
        </label>
        ${settings.floorPlanMode !== 'embedded'
          ? '<button id="restoreEmbeddedPlanBtn" class="btn btn--secondary btn--sm" type="button">↩️ Вернуть встроенный план</button>'
          : ''}
      </div>
    </section>

    <!-- Блок 2: Бесплатный Gemini API -->
    <section class="card">
      <h2 class="section-title mb-8">🤖 Бесплатная модель Gemini (без подписки)</h2>
      <p class="muted mb-12">
        Получите бесплатный API-ключ на <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener" style="color:var(--primary); font-weight:600;">aistudio.google.com/apikey</a> (карта не требуется). Ключ хранится только на вашем телефоне.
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
        <div class="field-hint">По умолчанию используется <code>gemini-flash-latest</code> — актуальная базовая бесплатная модель с анализом фото.</div>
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

    <!-- Блок 3: Квартира и Google Календарь -->
    <section class="card">
      <h2 class="section-title mb-8">📅 Профиль и Google Календарь</h2>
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
        <label for="googleClientIdInput">Google OAuth Client ID (для прямой записи в Google Календарь)</label>
        <input id="googleClientIdInput" class="input" type="text" value="${esc(settings.googleClientId)}" placeholder="123456789012-xxxx.apps.googleusercontent.com" />
        <div class="field-hint">
          Копируйте именно <strong>Client ID</strong> (заканчивается на <code>.apps.googleusercontent.com</code>), не Client Secret. Если поле пустое, работает экспорт в <strong>.ics</strong>.
        </div>
      </div>

      <div class="field">
        <label for="googleAccountEmailInput">Google-аккаунт для календаря (email, необязательно)</label>
        <input id="googleAccountEmailInput" class="input" type="email" value="${esc(settings.googleAccountEmail)}" placeholder="name@gmail.com" />
        <div class="field-hint">Укажите нужный Gmail, чтобы при входе сразу открывался ваш аккаунт календаря (он также должен быть добавлен в Test users в Google Cloud).</div>
      </div>

      <div class="flex-row mt-12">
        <button id="saveProfileBtn" class="btn btn--primary" type="button">💾 Сохранить профиль</button>
        <button id="testGoogleCalBtn" class="btn btn--secondary" type="button">🔐 Проверить Google Календарь</button>
      </div>
    </section>

    <!-- Блок 4: Тема и резервное копирование -->
    <section class="card">
      <h2 class="section-title mb-8">🎨 Тема и резервная копия данных</h2>

      <div class="field">
        <label for="themeSelect">Оформление</label>
        <select id="themeSelect" class="select">
          <option value="auto" ${settings.theme === 'auto' ? 'selected' : ''}>Системная (авто)</option>
          <option value="light" ${settings.theme === 'light' ? 'selected' : ''}>Светлая</option>
          <option value="dark" ${settings.theme === 'dark' ? 'selected' : ''}>Тёмная</option>
        </select>
      </div>

      <p class="muted mb-12">
        В памяти телефона: растений — ${stats.plantsCount}, осмотров с фото — ${stats.diagnosesCount}, графиков — ${stats.schedulesCount}, сообщений — ${stats.chatCount} (~${usageMb}).
      </p>

      <div class="flex-row">
        <button id="exportJsonBtn" class="btn btn--secondary btn--sm" type="button">⬇️ Экспорт копии (JSON)</button>
        <label class="btn btn--secondary btn--sm" style="cursor:pointer;">
          ⬆️ Восстановить из JSON
          <input id="importJsonInput" type="file" accept="application/json,.json" style="display:none;" />
        </label>
      </div>
    </section>
  `;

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

      // Автоматически переходим к следующему неразмеченному растению для удобства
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

  const customPlanInput = container.querySelector('#customPlanInput');
  customPlanInput.onchange = async () => {
    const file = customPlanInput.files?.[0];
    if (!file) return;
    try {
      ctx.setBusy(true, 'Сохраняем новый план квартиры…', 'Сжимаем изображение');
      const comp = await compressImageFile(file, 1600, 0.88);
      await saveSettings({
        floorPlanMode: 'custom',
        customFloorPlanDataUrl: comp.dataUrl,
        floorPlanName: file.name || 'план_квартиры.jpg'
      });
      ctx.setBusy(false);
      ctx.toast('Новый план квартиры сохранён в телефоне!', 'ok');
      ctx.refresh();
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
    }
  };

  const restorePlanBtn = container.querySelector('#restoreEmbeddedPlanBtn');
  if (restorePlanBtn) {
    restorePlanBtn.onclick = async () => {
      await saveSettings({ floorPlanMode: 'embedded', floorPlanName: 'план_квартиры.jpg' });
      ctx.toast('Восстановлен встроенный план квартиры.', 'ok');
      ctx.refresh();
    };
  }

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

  // --- Профиль и Google Календарь ---
  const collectProfileFields = () => ({
    city: container.querySelector('#cityInput').value.trim() || 'г. Красноярск',
    calendarName: container.querySelector('#calNameInput').value.trim() || 'Растения',
    timezone: container.querySelector('#timezoneInput').value.trim() || 'Asia/Krasnoyarsk',
    googleClientId: container.querySelector('#googleClientIdInput').value.trim(),
    googleAccountEmail: container.querySelector('#googleAccountEmailInput').value.trim()
  });

  container.querySelector('#saveProfileBtn').onclick = async () => {
    await saveSettings(collectProfileFields());
    ctx.toast('Настройки профиля и календаря сохранены!', 'ok');
    ctx.refresh();
  };

  container.querySelector('#testGoogleCalBtn').onclick = async () => {
    const updated = await saveSettings(collectProfileFields());
    try {
      ctx.setBusy(true, 'Подключаемся к Google…', `Ищем календарь «${updated.calendarName}»`);
      const token = await authorizeGoogleCalendar(updated.googleClientId, {
        forcePrompt: true,
        loginHint: updated.googleAccountEmail
      });
      const cal = await findOrCreatePlantsCalendar(token, updated.calendarName, updated.timezone);
      ctx.setBusy(false);
      ctx.toast(
        cal.created
          ? `Успешно! Создан новый календарь «${cal.summary}».`
          : `Успешно! Найден ваш календарь «${cal.summary}».`,
        'ok'
      );
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
    }
  };

  // --- Тема и бэкап ---
  container.querySelector('#themeSelect').onchange = async (e) => {
    const theme = e.target.value;
    await saveSettings({ theme });
    document.documentElement.dataset.theme = theme;
    ctx.toast('Тема обновлена.');
  };

  container.querySelector('#exportJsonBtn').onclick = async () => {
    try {
      const payload = await exportAllData();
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
      ctx.toast('Резервная копия JSON сохранена!', 'ok');
    } catch (err) {
      ctx.toast(err.message, 'error');
    }
  };

  const importInput = container.querySelector('#importJsonInput');
  importInput.onchange = async () => {
    const file = importInput.files?.[0];
    if (!file) return;
    if (!confirm('Восстановление заменит текущие данные в приложении данными из файла. Продолжить?')) {
      importInput.value = '';
      return;
    }
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      await importAllData(payload);
      ctx.toast('Данные успешно восстановлены из резервной копии!', 'ok');
      ctx.refresh();
    } catch (err) {
      ctx.toast(`Ошибка восстановления: ${err.message}`, 'error');
    } finally {
      importInput.value = '';
    }
  };
}
