// Интеграция с Google Calendar API (OAuth 2.0 через Google Identity Services)
// Соблюдает правило 7: календарь «Растения», 10:00, длительность 10 мин, напоминание за 5 мин, проверка дубликатов

import { normalizeEventKey } from './db.js';

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';
const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const GCAL_API = 'https://www.googleapis.com/calendar/v3';

let cachedToken = null;
let cachedTokenExpiry = 0;
let gisLoadPromise = null;

export function hasActiveGoogleToken() {
  return Boolean(cachedToken && Date.now() < cachedTokenExpiry - 30000);
}

export function clearGoogleToken() {
  cachedToken = null;
  cachedTokenExpiry = 0;
}

function loadGisScript() {
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${GIS_SCRIPT_URL}"]`);
    if (existing) {
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', () => reject(new Error('Не удалось загрузить Google Identity Services.')));
      return;
    }
    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error('Не удалось загрузить библиотеку входа Google (accounts.google.com). Проверьте интернет.'));
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

/**
 * Авторизация через Google OAuth в браузере (PWA) и получение access_token.
 */
export async function authorizeGoogleCalendar(clientId, { forcePrompt = false, loginHint = '' } = {}) {
  const trimmed = (clientId || '').trim();
  if (!trimmed) {
    throw new Error('Не указан Google OAuth Client ID. Укажите его в «Настройках» или используйте резервный экспорт в файл .ics.');
  }

  if (trimmed.startsWith('GOCSPX-')) {
    throw new Error('Вы вставили Client Secret (GOCSPX-…) вместо Client ID. Скопируйте в Google Cloud именно «Client ID» (заканчивается на .apps.googleusercontent.com).');
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    throw new Error('В поле «Google OAuth Client ID» нужно вставить Client ID (…apps.googleusercontent.com), а не URL сайта.');
  }

  if (!trimmed.endsWith('.apps.googleusercontent.com')) {
    throw new Error('Неверный формат Google OAuth Client ID: он должен заканчиваться на «.apps.googleusercontent.com». Проверьте, что скопировали ID полностью без лишних символов.');
  }

  if (!forcePrompt && hasActiveGoogleToken()) {
    return cachedToken;
  }

  await loadGisScript();

  if (!window.google?.accounts?.oauth2) {
    throw new Error('Google OAuth недоступен в этом браузере. Используйте экспорт в .ics.');
  }

  const hint = (loginHint || '').trim();

  return new Promise((resolve, reject) => {
    const config = {
      client_id: trimmed,
      scope: CALENDAR_SCOPE,
      callback: (response) => {
        if (response.error) {
          reject(new Error(`Ошибка входа в Google: ${response.error_description || response.error}`));
          return;
        }
        cachedToken = response.access_token;
        const expiresIn = Number(response.expires_in || 3500);
        cachedTokenExpiry = Date.now() + expiresIn * 1000;
        resolve(cachedToken);
      },
      error_callback: (err) => {
        reject(new Error(`Окно входа Google закрыто или заблокировано (${err?.type || 'error'}).`));
      }
    };
    if (hint) {
      config.hint = hint;
    }

    const tokenClient = window.google.accounts.oauth2.initTokenClient(config);

    // select_account позволяет выбрать нужный Google-аккаунт (например, idegt6091sp@gmail.com)
    tokenClient.requestAccessToken({ prompt: forcePrompt ? 'select_account consent' : (hint ? '' : 'select_account') });
  });
}

async function gcalFetch(accessToken, path, options = {}) {
  const resp = await fetch(`${GCAL_API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });

  if (resp.status === 401) {
    clearGoogleToken();
    throw new Error('Сессия Google истекла. Нажмите «Войти в Google» повторно.');
  }

  const text = await resp.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!resp.ok) {
    const msg = data?.error?.message || `HTTP ${resp.status}`;
    throw new Error(`Ошибка Google Calendar API: ${msg}`);
  }

  return data;
}

/**
 * Находит календарь с именем «Растения» или создаёт его, если такого ещё нет.
 */
export async function findOrCreatePlantsCalendar(accessToken, calendarName = 'Растения', timezone = 'Asia/Krasnoyarsk') {
  const target = (calendarName || 'Растения').trim().toLowerCase();
  const list = await gcalFetch(accessToken, '/users/me/calendarList?minAccessRole=writer');

  const found = (list?.items || []).find(
    (cal) => String(cal.summary || '').trim().toLowerCase() === target
  );

  if (found) {
    return { id: found.id, summary: found.summary, created: false };
  }

  const created = await gcalFetch(accessToken, '/calendars', {
    method: 'POST',
    body: JSON.stringify({
      summary: (calendarName || 'Растения').trim(),
      timeZone: timezone || 'Asia/Krasnoyarsk',
      description: 'График ухода за домашними растениями — создано приложением «Зелёный Страж».'
    })
  });

  return { id: created.id, summary: created.summary, created: true };
}

/**
 * Загружает существующие события в календаре «Растения» за выбранный месяц
 * для реальной проверки дубликатов (правило 7).
 */
export async function fetchExistingMonthEventKeys(accessToken, calendarId, year, monthIndex) {
  const startDate = new Date(Date.UTC(year, monthIndex, 1, 0, 0, 0));
  // Берём небольшой запас +-1 день с учётом часовых поясов
  startDate.setUTCDate(startDate.getUTCDate() - 1);
  const endDate = new Date(Date.UTC(year, monthIndex + 1, 2, 0, 0, 0));

  const params = new URLSearchParams({
    timeMin: startDate.toISOString(),
    timeMax: endDate.toISOString(),
    singleEvents: 'true',
    maxResults: '500'
  });

  const data = await gcalFetch(
    accessToken,
    `/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`
  );

  const keys = new Set();
  for (const item of (data?.items || [])) {
    if (item.status === 'cancelled') continue;
    const rawStart = item.start?.dateTime || item.start?.date || '';
    const datePart = rawStart.slice(0, 10);
    if (datePart && item.summary) {
      keys.add(normalizeEventKey(datePart, item.summary));
    }
  }
  return keys;
}

/**
 * Создаёт подтверждённые события в Google Календаре «Растения»:
 * - время начала 10:00, длительность 10 минут (10:00–10:10)
 * - заголовок: «<Тип мероприятия> - <Название растения>»
 * - напоминание popup за 5 минут
 * - повторная проверка дубликатов перед созданием
 */
export async function syncEventsToGoogleCalendar({
  clientId,
  loginHint = '',
  calendarName = 'Растения',
  timezone = 'Asia/Krasnoyarsk',
  year,
  monthIndex,
  events,
  onProgress
}) {
  const accessToken = await authorizeGoogleCalendar(clientId, { loginHint });
  const calendar = await findOrCreatePlantsCalendar(accessToken, calendarName, timezone);
  const existingKeys = await fetchExistingMonthEventKeys(accessToken, calendar.id, year, monthIndex);

  const toProcess = events.filter((ev) => ev.selected && !ev.syncedToGoogle);
  let createdCount = 0;
  let skippedDuplicates = 0;
  const updatedIds = new Map();

  for (let i = 0; i < toProcess.length; i++) {
    const ev = toProcess[i];
    const title = `${ev.type} - ${ev.plantName}`;
    const key = normalizeEventKey(ev.date, title);

    if (existingKeys.has(key)) {
      skippedDuplicates++;
      updatedIds.set(ev.id, { status: 'duplicate' });
      if (onProgress) onProgress(i + 1, toProcess.length, ev, 'duplicate');
      continue;
    }

    const descriptionLines = [];
    if (ev.description) descriptionLines.push(ev.description);
    descriptionLines.push('Создано приложением «Зелёный Страж».');

    const body = {
      summary: title,
      description: descriptionLines.join('\n\n'),
      start: {
        dateTime: `${ev.date}T10:00:00`,
        timeZone: timezone || 'Asia/Krasnoyarsk'
      },
      end: {
        dateTime: `${ev.date}T10:10:00`,
        timeZone: timezone || 'Asia/Krasnoyarsk'
      },
      reminders: {
        useDefault: false,
        overrides: [
          { method: 'popup', minutes: 5 }
        ]
      }
    };

    const created = await gcalFetch(
      accessToken,
      `/calendars/${encodeURIComponent(calendar.id)}/events`,
      {
        method: 'POST',
        body: JSON.stringify(body)
      }
    );

    existingKeys.add(key);
    createdCount++;
    updatedIds.set(ev.id, { status: 'created', googleEventId: created.id || 'ok' });
    if (onProgress) onProgress(i + 1, toProcess.length, ev, 'created');

    // Небольшая пауза между запросами, чтобы не словить лимит Google API
    if (i < toProcess.length - 1) {
      await new Promise((r) => setTimeout(r, 140));
    }
  }

  return {
    calendar,
    createdCount,
    skippedDuplicates,
    updatedIds
  };
}
