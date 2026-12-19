// Вкладка «Чат»: свободный диалог с ИИ-ботаником «Зелёный Страж»
// Понимает команду «составь график ухода на <месяц>» (правило 6) и принимает фото прямо в чате

import { NEEDS_PHOTO_MARKER, RUSSIAN_MONTHS } from './config.js';
import {
  addChatMessage,
  clearChatMessages,
  getAllDiagnoses,
  getAllPlants,
  getChatMessages,
  getSettings
} from './db.js';
import { compressImageFile } from './image.js';
import { detectScheduleRequest, sendChatMessage } from './gemini.js';
import { runScheduleGeneration, setActiveScheduleId } from './ui-schedule.js';

let pendingPhotoDataUrl = null;

export async function renderChatView(container, ctx) {
  const [settings, plants, allDiags, messages] = await Promise.all([
    getSettings(),
    getAllPlants(),
    getAllDiagnoses(),
    getChatMessages()
  ]);

  const latestByPlant = new Map();
  for (const d of allDiags) {
    if (!latestByPlant.has(d.plantId)) latestByPlant.set(d.plantId, d);
  }

  const now = new Date();
  const nextMonthIdx = (now.getMonth() + 1) % 12;
  const currentMonthName = RUSSIAN_MONTHS[now.getMonth()].toLowerCase();
  const nextMonthName = RUSSIAN_MONTHS[nextMonthIdx].toLowerCase();
  const esc = ctx.escapeHtml;

  let bubblesHtml = '';
  if (messages.length === 0) {
    bubblesHtml = `<div class="chat-bubble chat-bubble--assistant">Привет! Я — <strong>Зелёный Страж</strong>, ваш эксперт-ботаник и дизайнер озеленения.

Я уже знаю ваши растения (${plants.length} шт.), город (${esc(settings.city)}) и план квартиры с компасом С/Ю.

Можете задать любой вопрос, приложить фото или написать: <em>«Составь график ухода на ${esc(nextMonthName)}»</em>.</div>`;
  } else {
    bubblesHtml = messages.map((m) => {
      const cls = m.role === 'user' ? 'chat-bubble chat-bubble--user' : 'chat-bubble chat-bubble--assistant';
      const timeStr = new Date(m.createdAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      return `
        <div class="${cls}">
          ${m.imageDataUrl ? `<img src="${m.imageDataUrl}" alt="Фото в чате" />` : ''}
          <div>${formatSimpleMarkdown(m.text || '', esc)}</div>
          ${m.linkedScheduleId ? `
            <div class="mt-8">
              <button class="btn btn--primary btn--sm" data-open-sched="${esc(m.linkedScheduleId)}" type="button">
                📅 Перейти к подтверждению графика →
              </button>
            </div>
          ` : ''}
          <div class="chat-time">${esc(timeStr)}</div>
        </div>
      `;
    }).join('');
  }

  const quickPrompts = [
    `Составь график ухода на ${currentMonthName}`,
    `Составь график ухода на ${nextMonthName}`,
    'Какие растения сейчас в периоде покоя?',
    'Как помочь растениям при сухом воздухе от батарей?'
  ];

  container.innerHTML = `
    <div class="chat-view">
      <div class="flex-between">
        <div>
          <h2 class="section-title">💬 Чат с ботаником</h2>
          <p class="section-sub">Учитывает план квартиры и все загруженные фото</p>
        </div>
        ${messages.length > 0 ? '<button id="clearChatBtn" class="btn btn--secondary btn--sm" type="button">Очистить</button>' : ''}
      </div>

      <div id="chatMessagesList" class="chat-messages">
        ${bubblesHtml}
      </div>

      <div class="chat-chips">
        ${quickPrompts.map((q) => `<button class="btn-chip" data-quick-prompt="${esc(q)}" type="button">${esc(q)}</button>`).join('')}
      </div>

      <div class="chat-composer">
        <div id="chatAttachPreview" class="chat-attach-preview ${pendingPhotoDataUrl ? '' : 'hidden'}">
          <img id="chatAttachImg" src="${pendingPhotoDataUrl || ''}" alt="Прикреплённое фото" />
          <span style="flex:1;">Фото прикреплено</span>
          <button id="chatRemoveAttachBtn" class="icon-btn" type="button" aria-label="Убрать фото">✕</button>
        </div>
        <div class="chat-composer__row">
          <label class="icon-btn" title="Прикрепить фото" style="cursor:pointer;">
            📷
            <input id="chatPhotoInput" type="file" accept="image/*" style="display:none;" />
          </label>
          <textarea id="chatTextInput" class="chat-input" rows="1" placeholder="Вопрос или «график на ${esc(nextMonthName)}»…"></textarea>
          <button id="chatSendBtn" class="btn btn--primary btn--sm" type="button">Отпр.</button>
        </div>
      </div>
    </div>
  `;

  // Прокрутка к последнему сообщению
  requestAnimationFrame(() => {
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'auto' });
  });

  const clearBtn = container.querySelector('#clearChatBtn');
  if (clearBtn) {
    clearBtn.onclick = async () => {
      if (!confirm('Очистить историю чата с ботаником? (История диагнозов растений сохранится.)')) return;
      await clearChatMessages();
      pendingPhotoDataUrl = null;
      ctx.refresh();
    };
  }

  // Переход к созданному из чата графику
  container.querySelectorAll('button[data-open-sched]').forEach((btn) => {
    btn.onclick = () => {
      setActiveScheduleId(btn.dataset.openSched);
      ctx.navigate('schedule');
    };
  });

  // Быстрые подсказки
  container.querySelectorAll('button[data-quick-prompt]').forEach((btn) => {
    btn.onclick = () => {
      const input = container.querySelector('#chatTextInput');
      input.value = btn.dataset.quickPrompt;
      handleSend();
    };
  });

  // Прикрепление фото
  const photoInput = container.querySelector('#chatPhotoInput');
  const removeAttachBtn = container.querySelector('#chatRemoveAttachBtn');

  photoInput.onchange = async () => {
    const file = photoInput.files?.[0];
    if (!file) return;
    try {
      ctx.setBusy(true, 'Сжимаем фото…', 'Подготовка изображения для чата');
      const comp = await compressImageFile(file, 1280, 0.82);
      pendingPhotoDataUrl = comp.dataUrl;
      ctx.setBusy(false);
      ctx.refresh();
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
    }
  };

  removeAttachBtn.onclick = () => {
    pendingPhotoDataUrl = null;
    ctx.refresh();
  };

  const textInput = container.querySelector('#chatTextInput');
  const sendBtn = container.querySelector('#chatSendBtn');

  textInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });
  sendBtn.onclick = handleSend;

  async function handleSend() {
    const text = textInput.value.trim();
    const photo = pendingPhotoDataUrl;
    if (!text && !photo) return;

    textInput.value = '';
    pendingPhotoDataUrl = null;

    await addChatMessage({
      role: 'user',
      text: text || 'Посмотри, пожалуйста, это фото растения.',
      imageDataUrl: photo || null
    });
    await ctx.refresh();

    // Проверяем правило 6: «составь график ухода на <название месяца>»
    const schedReq = !photo ? detectScheduleRequest(text) : null;
    if (schedReq) {
      try {
        const saved = await runScheduleGeneration({
          settings,
          plants,
          latestByPlant,
          year: schedReq.year,
          monthIndex: schedReq.monthIndex,
          ctx
        });

        // Показываем сводку рекомендаций и список событий прямо в чате до подтверждения (правило 6 и 7)
        const recsText = (saved.plantRecommendations || []).map((r) => {
          const mark = r.needsPhotoClarification ? ` [${NEEDS_PHOTO_MARKER}]` : '';
          return `• ${r.plantName}${mark}: ${r.careRecommendation}`;
        }).join('\n');

        const eventsPreview = (saved.events || []).slice(0, 18).map((ev) => {
          return `• ${ev.date} (10:00) — ${ev.title}`;
        }).join('\n');
        const moreCount = Math.max(0, (saved.events || []).length - 18);

        const assistantText = [
          `График ухода на ${saved.monthLabel} сформирован!`,
          saved.monthSummary ? `\n${saved.monthSummary}` : '',
          `\nРекомендации по растениям:\n${recsText}`,
          `\nПредпросмотр мероприятий для календаря «${settings.calendarName}» (10:00, 10 мин, напоминание за 5 мин):\n${eventsPreview}${moreCount > 0 ? `\n… и ещё ${moreCount} событий` : ''}`,
          `\nПроверьте список и подтвердите добавление в календарь кнопкой ниже.`
        ].join('\n');

        await addChatMessage({
          role: 'assistant',
          text: assistantText,
          linkedScheduleId: saved.id
        });
        await ctx.refresh();
      } catch (err) {
        await addChatMessage({
          role: 'assistant',
          text: `Не удалось составить график: ${err.message}`
        });
        await ctx.refresh();
      }
      return;
    }

    // Обычный диалог с ИИ-ботаником
    try {
      ctx.setBusy(true, 'Зелёный Страж думает…', 'Учитываем план квартиры и состояние ваших растений');
      const currentHistory = await getChatMessages();
      const { text: replyText } = await sendChatMessage({
        settings,
        plants,
        latestDiagnosesByPlant: latestByPlant,
        chatHistory: currentHistory.slice(0, -1),
        userText: text,
        attachedPhotoDataUrl: photo
      });

      await addChatMessage({
        role: 'assistant',
        text: replyText
      });
      ctx.setBusy(false);
      await ctx.refresh();
    } catch (err) {
      ctx.setBusy(false);
      ctx.toast(err.message, 'error');
      await addChatMessage({
        role: 'assistant',
        text: `⚠️ ${err.message}`
      });
      await ctx.refresh();
    }
  }
}

function formatSimpleMarkdown(text, esc) {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}
