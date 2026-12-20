// Интеграция с Google Calendar API (OAuth 2.0 через общий модуль google-auth.js)
// Соблюдает правило 7: календарь «Растения», 10:00, длительность 10 мин, напоминание за 5 мин, проверка дубликатов

import { normalizeEventKey } from './db.js';
import { authorizeGoogle, clearGoogleToken, hasActiveGoogleToken } from './google-auth.js';

const GCAL_API = 'https://www.googleapis.com/calendar/v3';

export { hasActiveGoogleToken, clearGoogleToken };

/**
 * Авторизация через Google OAuth в браузере (PWA) и получение access_token.
 */
export async function authorizeGoogleCalendar(clientId, options = {}) {
  return authorizeGoogle(clientId, options);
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
