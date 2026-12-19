// Вкладка «График»: генерация графика ухода на месяц, предпросмотр, проверка дубликатов,
// подтверждение и экспорт в Google Календарь «Растения» или файл .ics (правила 6, 7, 8)

import { EVENT_TYPES, NEEDS_PHOTO_MARKER, RUSSIAN_MONTHS } from './config.js';
import {
  deleteSchedule,
  getAllDiagnoses,
  getAllPlants,
  getAllSchedules,
  getKnownSyncedEventKeys,
  getSettings,
  normalizeEventKey,
  saveSchedule
} from './db.js';
import { generateMonthlySchedule } from './gemini.js';
import {
  authorizeGoogleCalendar,
  fetchExistingMonthEventKeys,
  findOrCreatePlantsCalendar,
  syncEventsToGoogleCalendar
} from './calendar.js';
import { exportEventsToIcs } from './ics.js';

let activeScheduleId = null;

export function setActiveScheduleId(id) {
  activeScheduleId = id;
}

export async function renderScheduleView(container, ctx) {
  const [settings, plants, allDiags, schedules] = await Promise.all([
    getSettings(),
    getAllPlants(),
    getAllDiagnoses(),
    getAllSchedules()
  ]);

  const latestByPlant = new Map();
  for (const d of allDiags) {
    if (!latestByPlant.has(d.plantId)) latestByPlant.set(d.plantId, d);
  }

  const now = new Date();
  const defaultYear = now.getFullYear();
  const defaultMonth = now.getMonth();

  if (schedules.length > 0 && (!activeScheduleId || !schedules.some((s) => s.id === activeScheduleId))) {
    activeScheduleId = schedules[0].id;
  }

  const activeSchedule = schedules.find((s) => s.id === activeScheduleId) || null;
  const esc = ctx.escapeHtml;

  const monthOptions = RUSSIAN_MONTHS.map(
    (m, i) => `<option value="${i}" ${i === defaultMonth ? 'selected' : ''}>${m}</option>`
  ).join('');

  const yearOptions = [defaultYear, defaultYear + 1].map(
    (y) => `<option value="${y}" ${y === defaultYear ? 'selected' : ''}>${y}</option>`
  ).join('');

  const withGoodPhoto = plants.filter((p) => {
    const d = latestByPlant.get(p.id);
    return d && d.photoDataUrl && d.photoQuality !== 'unclear';
  }).length;

  let html = `
    <div class="card">
      <h2 class="section-title mb-8">📅 Составить график ухода на месяц</h2>
      <p class="muted mb-12">
        Учитываются план квартиры, город (${esc(settings.city)}), сезонность и накопленные фото (${withGoodPhoto} из ${plants.length}).
        ${withGoodPhoto < plants.length ? `Для остальных растений будет добавлена пометка «${esc(NEEDS_PHOTO_MARKER)}».` : ''}
      </p>
      <div class="schedule-controls mb-12">
        <select id="schedMonthSelect" class="select">${monthOptions}</select>
        <select id="schedYearSelect" class="select">${yearOptions}</select>
      </div>
      <button id="generateScheduleBtn" class="btn btn--primary btn--block" type="button">
        ✨ Сформировать график ухода
      </button>
    </div>
  `;

  if (schedules.length > 0) {
    const schedSelectorOpts = schedules.map((s) => {
      const dt = new Date(s.createdAt).toLocaleDateString('ru-RU');
      return `<option value="${esc(s.id)}" ${s.id === activeSchedule?.id ? 'selected' : ''}>${esc(s.monthLabel)} (созд. ${dt})</option>`;
    }).join('');

    html += `
      <div class="card">
        <div class="flex-between mb-8">
          <label for="savedScheduleSelect" style="font-weight:700; font-size:14px;">Сохранённые графики</label>
          <button id="deleteScheduleBtn" class="btn btn--secondary btn--sm" type="button">Удалить</button>
        </div>
        <select id="savedScheduleSelect" class="select">${schedSelectorOpts}</select>
      </div>
    `;
  }

  if (activeSchedule) {
    html += renderActiveScheduleBlock(activeSchedule, settings, esc);
  } else {
    html += `
      <div class="card" style="text-align:center; padding:26px 14px;">
        <div style="font-size:34px;">🗓️</div>
        <p class="muted">Выберите месяц выше и нажмите «Сформировать график ухода». Сначала покажем список событий на проверку и подтверждение, затем перенесём в календарь «${esc(settings.calendarName)}».</p>
      </div>
    `;
  }

  container.innerHTML = html;

  // Генерация нового графика
  container.querySelector('#generateScheduleBtn').onclick = async () => {
    const monthIndex = Number(container.querySelector('#schedMonthSelect').value);
    const year = Number(container.querySelector('#schedYearSelect').value);
    await runScheduleGeneration({ settings, plants, latestByPlant, year, monthIndex, ctx });
  };

  // Переключение сохранённых графиков
  const savedSelect = container.querySelector('#savedScheduleSelect');
  if (savedSelect) {
    savedSelect.onchange = () => {
      activeScheduleId = savedSelect.value;
      ctx.refresh();
    };
  }

  const delSchedBtn = container.querySelector('#deleteScheduleBtn');
  if (delSchedBtn && activeSchedule) {
    delSchedBtn.onclick = async () => {
      if (!confirm(`Удалить сохранённый график «${activeSchedule.monthLabel}»?`)) return;
      await deleteSchedule(activeSchedule.id);
      activeScheduleId = null;
      ctx.toast('График удалён.');
      await ctx.refresh();
    };
  }

  if (!activeSchedule) return;

  // Обработка взаимодействий внутри активного графика
  bindScheduleActions(container, activeSchedule, settings, plants, ctx);
}

export async function runScheduleGeneration({ settings, plants, latestByPlant, year, monthIndex, ctx }) {
  try {
    ctx.setBusy(
      true,
      `Составляем график на ${RUSSIAN_MONTHS[monthIndex]} ${year}…`,
      'ИИ-ботаник анализирует план квартиры, сезонность и историю всех растений'
    );

    const generated = await generateMonthlySchedule({
      settings,
      plants,
      latestDiagnosesByPlant: latestByPlant,
      year,
      monthIndex
    });

    // Автоматическая локальная проверка дубликатов по ранее экспортированным/синхронизированным событиям
    const localKnown = await getKnownSyncedEventKeys();
    for (const ev of generated.events) {
      const key = normalizeEventKey(ev.date, ev.title);
      if (localKnown.has(key)) {
        ev.isDuplicate = true;
        ev.duplicateSource = 'локальная история';
        ev.selected = false;
      }
    }

    const saved = await saveSchedule(generated);
    activeScheduleId = saved.id;
    ctx.setBusy(false);
    ctx.toast(`График на ${saved.monthLabel} готов! Проверьте события и подтвердите перенос.`, 'ok');
    await ctx.refresh();
    return saved;
  } catch (err) {
    ctx.setBusy(false);
    ctx.toast(err.message, 'error');
    throw err;
  }
}

function renderActiveScheduleBlock(schedule, settings, esc) {
  const events = schedule.events || [];
  const selectedCount = events.filter((e) => e.selected && !e.syncedToGoogle).length;
  const syncedCount = events.filter((e) => e.syncedToGoogle).length;
  const dupCount = events.filter((e) => e.isDuplicate).length;
  const hasGoogleOAuth = Boolean((settings.googleClientId || '').trim());

  const recsHtml = (schedule.plantRecommendations || []).map((rec) => `
    <div class="rec-item">
      <div class="rec-item__head">
        <strong>${esc(rec.plantName)}</strong>
        ${rec.needsPhotoClarification
          ? `<span class="status-pill status-pill--warn">${esc(rec.marker || NEEDS_PHOTO_MARKER)}</span>`
          : `<span class="status-pill status-pill--ok">По актуальному фото</span>`}
      </div>
      ${rec.lightingAndSeason ? `<div class="muted" style="font-size:12px; margin-bottom:4px;">☀️ ${esc(rec.lightingAndSeason)}</div>` : ''}
      <div style="font-size:13px;">${esc(rec.careRecommendation)}</div>
    </div>
  `).join('');

  const eventsHtml = events.length === 0
    ? '<p class="muted">События не сформированы. Вы можете добавить их вручную кнопкой ниже.</p>'
    : events.map((ev) => {
      const datePretty = formatDateShortRu(ev.date);
      const rowCls = ev.syncedToGoogle
        ? 'event-row event-row--synced'
        : (ev.isDuplicate ? 'event-row event-row--dup' : 'event-row');

      let statusBadges = '';
      if (ev.syncedToGoogle) {
        statusBadges += `<span class="status-pill status-pill--ok">В Google Календаре</span>`;
      } else if (ev.isDuplicate) {
        statusBadges += `<span class="status-pill status-pill--warn">Дубликат (${esc(ev.duplicateSource || 'календарь')})</span>`;
      }
      if (ev.exportedIcs) {
        statusBadges += `<span class="status-pill status-pill--neutral">.ics</span>`;
      }
      if (ev.needsPhotoClarification) {
        statusBadges += `<span class="status-pill status-pill--warn">без фото</span>`;
      }

      return `
        <div class="${rowCls}" data-ev-id="${esc(ev.id)}">
          <input
            type="checkbox"
            class="event-checkbox"
            data-toggle-ev="${esc(ev.id)}"
            ${ev.selected ? 'checked' : ''}
            ${ev.syncedToGoogle ? 'disabled' : ''}
          />
          <div class="event-body">
            <div class="event-title">${esc(ev.title)}</div>
            <div class="event-meta">
              <span>📆 ${esc(datePretty)} • 10:00–10:10 • 🔔 за 5 мин</span>
              ${statusBadges}
            </div>
            ${ev.description ? `<div class="event-desc">${esc(ev.description)}</div>` : ''}
          </div>
          <button class="icon-btn" data-edit-ev="${esc(ev.id)}" type="button" title="Изменить событие">✏️</button>
        </div>
      `;
    }).join('');

  return `
    <div class="card">
      <div class="flex-between mb-8">
        <h3 class="section-title">🌿 Рекомендации на ${esc(schedule.monthLabel)}</h3>
        <span class="muted" style="font-size:12px;">${esc(schedule.modelUsed || 'Gemini')}</span>
      </div>
      ${schedule.monthSummary ? `<p style="margin:0 0 10px; font-size:14px;">${esc(schedule.monthSummary)}</p>` : ''}
      <details open>
        <summary style="cursor:pointer; font-weight:600; font-size:14px; margin-bottom:8px;">
          Рекомендации по каждому растению (${(schedule.plantRecommendations || []).length})
        </summary>
        ${recsHtml}
      </details>
    </div>

    <div class="card">
      <div class="flex-between mb-8">
        <div>
          <h3 class="section-title">✅ Подтверждение списка событий (${events.length})</h3>
          <div class="muted" style="font-size:12px;">
            Календарь «${esc(settings.calendarName)}» • 10:00 (10 мин) • Напоминание за 5 мин
          </div>
        </div>
      </div>

      <div class="flex-row mb-12">
        <span class="status-pill status-pill--neutral">Выбрано: ${selectedCount}</span>
        ${syncedCount > 0 ? `<span class="status-pill status-pill--ok">В Google: ${syncedCount}</span>` : ''}
        ${dupCount > 0 ? `<span class="status-pill status-pill--warn">Дубликатов: ${dupCount}</span>` : ''}
      </div>

      <div class="flex-row mb-12">
        <button id="selectAllEvBtn" class="btn btn--secondary btn--sm" type="button">Выбрать все новые</button>
        <button id="deselectAllEvBtn" class="btn btn--secondary btn--sm" type="button">Снять выбор</button>
        <button id="addManualEvBtn" class="btn btn--secondary btn--sm" type="button">+ Событие</button>
        ${hasGoogleOAuth ? `<button id="checkGoogleDupBtn" class="btn btn--outline btn--sm" type="button">🔍 Проверить дубли в Google</button>` : ''}
      </div>

      <div class="event-list mb-12">
        ${eventsHtml}
      </div>

      <div class="divider"></div>
      <div class="field-hint mb-8">
        Перед внесением проверьте даты и галочки. События будут созданы только после нажатия кнопки подтверждения ниже.
      </div>
      <div style="display:flex; flex-direction:column; gap:8px;">
        <button id="confirmGoogleSyncBtn" class="btn btn--primary btn--block" type="button" ${selectedCount === 0 ? 'disabled' : ''}>
          ✅ Подтвердить и внести в Google Календарь «${esc(settings.calendarName)}» (${selectedCount})
        </button>
        <button id="exportIcsBtn" class="btn btn--secondary btn--block" type="button" ${events.filter((e) => e.selected).length === 0 ? 'disabled' : ''}>
          📥 Скачать / открыть файл .ics для календаря Android (${events.filter((e) => e.selected).length})
        </button>
      </div>
      ${!hasGoogleOAuth ? `
        <div class="field-hint mt-8">
          💡 Прямая синхронизация с Google Календарём заработает после указания OAuth Client ID в «Настройках».
          Кнопка <strong>.ics</strong> работает сразу без настройки OAuth!
        </div>
      ` : ''}
    </div>
  `;
}

function bindScheduleActions(container, schedule, settings, plants, ctx) {
  // Чекбоксы
  container.querySelectorAll('input[data-toggle-ev]').forEach((cb) => {
    cb.onchange = async () => {
      const ev = schedule.events.find((e) => e.id === cb.dataset.toggleEv);
      if (!ev) return;
      ev.selected = cb.checked;
      await saveSchedule(schedule);
      ctx.refresh();
    };
  });

  // Редактирование отдельного события
  container.querySelectorAll('button[data-edit-ev]').forEach((btn) => {
    btn.onclick = () => {
      const ev = schedule.events.find((e) => e.id === btn.dataset.editEv);
      if (ev) openEventEditModal(schedule, ev, plants, ctx);
    };
  });

  const selectAllBtn = container.querySelector('#selectAllEvBtn');
  if (selectAllBtn) {
    selectAllBtn.onclick = async () => {
      schedule.events.forEach((e) => {
        if (!e.syncedToGoogle && !e.isDuplicate) e.selected = true;
      });
      await saveSchedule(schedule);
      ctx.refresh();
    };
  }

  const deselectBtn = container.querySelector('#deselectAllEvBtn');
  if (deselectBtn) {
    deselectBtn.onclick = async () => {
      schedule.events.forEach((e) => {
        if (!e.syncedToGoogle) e.selected = false;
      });
      await saveSchedule(schedule);
      ctx.refresh();
    };
  }

  const addManualBtn = container.querySelector('#addManualEvBtn');
  if (addManualBtn) {
    addManualBtn.onclick = () => openEventEditModal(schedule, null, plants, ctx);
  }

  // Проверка реальных дубликатов в Google Календаре
  const checkDupBtn = container.querySelector('#checkGoogleDupBtn');
  if (checkDupBtn) {
    checkDupBtn.onclick = async () => {
      try {
        ctx.setBusy(true, 'Проверяем Google Календарь…', `Ищем дубликаты в календаре «${settings.calendarName}»`);
        const token = await authorizeGoogleCalendar(settings.googleClientId, {
          loginHint: settings.googleAccountEmail
        });
        const cal = await findOrCreatePlantsCalendar(token, settings.calendarName, settings.timezone);
        const existingKeys = await fetchExistingMonthEventKeys(token, cal.id, schedule.year, schedule.monthIndex);

        let foundDups = 0;
        for (const ev of schedule.events) {
          const key = normalizeEventKey(ev.date, `${ev.type} - ${ev.plantName}`);
          if (existingKeys.has(key)) {
            ev.isDuplicate = true;
            ev.duplicateSource = 'Google Календарь';
            ev.selected = false;
            foundDups++;
          } else if (ev.duplicateSource === 'Google Календарь') {
            ev.isDuplicate = false;
            ev.duplicateSource = '';
          }
        }
        await saveSchedule(schedule);
        ctx.setBusy(false);
        ctx.toast(
          foundDups > 0
            ? `Найдено дубликатов в Google Календаре: ${foundDups} (сняты с выбора).`
            : 'Дубликатов в Google Календаре не найдено!',
          'ok'
        );
        ctx.refresh();
      } catch (err) {
        ctx.setBusy(false);
        ctx.toast(err.message, 'error');
      }
    };
  }

  // Подтверждение и отправка в Google Календарь
  const syncBtn = container.querySelector('#confirmGoogleSyncBtn');
  if (syncBtn) {
    syncBtn.onclick = async () => {
      if (!(settings.googleClientId || '').trim()) {
        ctx.toast('Сначала укажите Google OAuth Client ID в «Настройках» или нажмите кнопку экспорта .ics ниже.', 'error');
        return;
      }

      const selectedEvents = schedule.events.filter((e) => e.selected && !e.syncedToGoogle);
      if (selectedEvents.length === 0) return;

      if (!confirm(`Добавить ${selectedEvents.length} мероприятий в Google Календарь «${settings.calendarName}» (10:00, 10 мин, напоминание за 5 мин)?`)) {
        return;
      }

      try {
        ctx.setBusy(true, 'Подключаемся к Google Календарю…', 'Авторизация и проверка дубликатов');
        const result = await syncEventsToGoogleCalendar({
          clientId: settings.googleClientId,
          loginHint: settings.googleAccountEmail,
          calendarName: settings.calendarName,
          timezone: settings.timezone,
          year: schedule.year,
          monthIndex: schedule.monthIndex,
          events: schedule.events,
          onProgress: (done, total, ev) => {
            ctx.setBusy(true, `Создаём события (${done}/${total})…`, `${ev.date}: ${ev.title}`);
          }
        });

        for (const ev of schedule.events) {
          const outcome = result.updatedIds.get(ev.id);
          if (!outcome) continue;
          if (outcome.status === 'created') {
            ev.syncedToGoogle = true;
            ev.googleEventId = outcome.googleEventId;
            ev.isDuplicate = false;
          } else if (outcome.status === 'duplicate') {
            ev.isDuplicate = true;
            ev.duplicateSource = 'Google Календарь';
            ev.selected = false;
          }
        }
        await saveSchedule(schedule);
        ctx.setBusy(false);

        const calMsg = result.calendar.created ? `Создан календарь «${result.calendar.summary}». ` : '';
        ctx.toast(
          `${calMsg}Добавлено событий: ${result.createdCount}, пропущено дубликатов: ${result.skippedDuplicates}.`,
          'ok'
        );
        ctx.refresh();
      } catch (err) {
        ctx.setBusy(false);
        ctx.toast(err.message, 'error');
      }
    };
  }

  // Резервный экспорт в .ics
  const icsBtn = container.querySelector('#exportIcsBtn');
  if (icsBtn) {
    icsBtn.onclick = async () => {
      const chosen = schedule.events.filter((e) => e.selected);
      if (chosen.length === 0) {
        ctx.toast('Выберите хотя бы одно событие для экспорта.', 'error');
        return;
      }
      try {
        const res = await exportEventsToIcs(chosen, {
          calendarName: settings.calendarName,
          timezone: settings.timezone,
          monthKey: schedule.monthKey,
          monthLabel: schedule.monthLabel,
          preferShare: true
        });
        if (res.method === 'cancelled') return;

        chosen.forEach((e) => { e.exportedIcs = true; });
        await saveSchedule(schedule);
        ctx.toast(`Файл ${res.fileName} готов (${chosen.length} событий). Откройте его в Календаре Android.`, 'ok');
        ctx.refresh();
      } catch (err) {
        ctx.toast(err.message, 'error');
      }
    };
  }
}

function openEventEditModal(schedule, ev, plants, ctx) {
  const esc = ctx.escapeHtml;
  const isEdit = Boolean(ev);
  const monthNum = String(schedule.monthIndex + 1).padStart(2, '0');
  const defaultDate = ev?.date || `${schedule.year}-${monthNum}-01`;

  const typeOpts = EVENT_TYPES.map(
    (t) => `<option value="${t}" ${ev?.type === t ? 'selected' : ''}>${t}</option>`
  ).join('');

  const plantOpts = plants.map(
    (p) => `<option value="${esc(p.name)}" ${ev?.plantName === p.name ? 'selected' : ''}>${esc(p.name)}</option>`
  ).join('');

  const html = `
    <div class="field">
      <label for="evDateInput">Дата (время всегда 10:00–10:10, напоминание за 5 мин)</label>
      <input id="evDateInput" class="input" type="date" value="${esc(defaultDate)}" />
    </div>
    <div class="row-2">
      <div class="field">
        <label for="evTypeSelect">Тип мероприятия</label>
        <select id="evTypeSelect" class="select">${typeOpts}</select>
      </div>
      <div class="field">
        <label for="evPlantSelect">Растение</label>
        <select id="evPlantSelect" class="select">${plantOpts}</select>
      </div>
    </div>
    <div class="field">
      <label for="evDescInput">Описание / рекомендация</label>
      <textarea id="evDescInput" class="textarea">${esc(ev?.description || '')}</textarea>
    </div>
    <div class="flex-between mt-12">
      ${isEdit ? '<button id="evDeleteBtn" class="btn btn--danger btn--sm" type="button">Удалить</button>' : '<span></span>'}
      <div class="flex-row">
        <button id="evCancelBtn" class="btn btn--secondary" type="button">Отмена</button>
        <button id="evSaveBtn" class="btn btn--primary" type="button">Сохранить</button>
      </div>
    </div>
  `;

  ctx.openModal(isEdit ? 'Изменить событие' : 'Добавить событие в график', html, (bodyEl) => {
    bodyEl.querySelector('#evCancelBtn').onclick = () => ctx.closeModal();

    const delBtn = bodyEl.querySelector('#evDeleteBtn');
    if (delBtn && isEdit) {
      delBtn.onclick = async () => {
        schedule.events = schedule.events.filter((x) => x.id !== ev.id);
        await saveSchedule(schedule);
        ctx.closeModal();
        ctx.toast('Событие удалено.');
        ctx.refresh();
      };
    }

    bodyEl.querySelector('#evSaveBtn').onclick = async () => {
      const date = bodyEl.querySelector('#evDateInput').value;
      const type = bodyEl.querySelector('#evTypeSelect').value;
      const plantName = bodyEl.querySelector('#evPlantSelect').value;
      const description = bodyEl.querySelector('#evDescInput').value.trim();

      if (!date) {
        ctx.toast('Укажите дату события.', 'error');
        return;
      }

      const title = `${type} - ${plantName}`;
      if (isEdit) {
        ev.date = date;
        ev.type = type;
        ev.plantName = plantName;
        ev.title = title;
        ev.description = description;
      } else {
        schedule.events.push({
          id: `ev-manual-${Date.now()}`,
          date,
          type,
          plantName,
          title,
          description,
          selected: true,
          isDuplicate: false,
          duplicateSource: '',
          syncedToGoogle: false,
          exportedIcs: false
        });
      }

      schedule.events.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, 'ru'));
      await saveSchedule(schedule);
      ctx.closeModal();
      ctx.toast('Событие сохранено.', 'ok');
      ctx.refresh();
    };
  });
}

function formatDateShortRu(dateStr) {
  if (!dateStr) return '';
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3) return dateStr;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', weekday: 'short' });
}
