// Клиент бесплатного Gemini API (Google AI Studio) с поддержкой прокси, фото и строгих правил скилла

import {
  DEFAULT_GEMINI_MODELS,
  NEEDS_PHOTO_MARKER,
  RUSSIAN_MONTHS,
  STOP_PREFIX,
  getBotanistSystemInstruction
} from './config.js';
import { buildFloorPlanForAI, dataUrlToInlinePart } from './image.js';
import { normalizeEventKey } from './db.js';

const DIRECT_GEMINI_BASE = 'https://generativelanguage.googleapis.com';

function resolveBaseUrl(settings) {
  const custom = (settings.proxyUrl || '').trim().replace(/\/+$/, '');
  return custom || DIRECT_GEMINI_BASE;
}

function buildHeaders(settings, includeJson = true) {
  const headers = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  const key = (settings.apiKey || '').trim();
  if (key) {
    // Заголовок x-goog-api-key — официальный стандарт Google для новых ключей AQ. и классических AIza
    headers['x-goog-api-key'] = key;
  }
  if (settings.proxyUrl && settings.proxyToken && settings.proxyToken.trim()) {
    headers['X-Proxy-Token'] = settings.proxyToken.trim();
  }
  return headers;
}

function buildEndpoint(settings, path) {
  const base = resolveBaseUrl(settings);
  return `${base}${path}`;
}

function ensureConfigured(settings) {
  const hasKey = Boolean((settings.apiKey || '').trim());
  const hasProxy = Boolean((settings.proxyUrl || '').trim());
  if (!hasKey && !hasProxy) {
    throw new Error('Не указан бесплатный API-ключ Gemini. Откройте вкладку «Настройки» и вставьте ключ из Google AI Studio (aistudio.google.com).');
  }
}

function translateGeminiError(status, rawText, settings) {
  let apiMessage = '';
  try {
    const parsed = JSON.parse(rawText);
    apiMessage = parsed?.error?.message || '';
  } catch {
    apiMessage = rawText || '';
  }

  const lower = apiMessage.toLowerCase();

  if (lower.includes('user location is not supported') || lower.includes('location is not supported')) {
    return 'Google Gemini API ограничил прямой доступ из вашего региона. Включите VPN на телефоне или укажите URL вашего бесплатного прокси Cloudflare Worker в «Настройках» (шаблон и инструкция есть в папке cloudflare-worker).';
  }
  if (status === 401 || status === 403 || lower.includes('api key not valid') || lower.includes('permission denied')) {
    return `Неверный или ограниченный API-ключ Gemini (${apiMessage || `HTTP ${status}`}). Проверьте ключ в разделе «Настройки».`;
  }
  if (status === 429 || lower.includes('quota') || lower.includes('rate limit') || lower.includes('resource_exhausted')) {
    const shortRaw = apiMessage ? ` Детали Google: ${apiMessage.slice(0, 220)}` : '';
    if (lower.includes('perday') || lower.includes('per day') || lower.includes('daily')) {
      return `Исчерпан суточный лимит бесплатного тарифа Gemini (RPD) для модели «${settings.geminiModel}» — сбрасывается в 00:00 Pacific Time (~15:00 по Красноярску). Переключитесь на «Gemini Flash-Lite» в «Настройках» или проверьте квоту на aistudio.google.com/rate-limit.${shortRaw}`;
    }
    if (lower.includes('limit: 0')) {
      return `Для модели «${settings.geminiModel}» на вашем проекте установлен бесплатный лимит 0. Нажмите 🔄 рядом со списком моделей в «Настройках» и выберите другую модель Flash-Lite.${shortRaw}`;
    }
    return `Превышен лимит бесплатного тарифа Gemini API (HTTP 429) для «${settings.geminiModel}». Попробуйте выбрать «Gemini Flash-Lite» в «Настройках» или проверьте остаток квоты на aistudio.google.com/rate-limit.${shortRaw}`;
  }
  if (status === 404 || lower.includes('is not found') || lower.includes('not supported')) {
    return `Модель «${settings.geminiModel}» недоступна (${apiMessage || 'HTTP 404'}). В «Настройках» нажмите «Загрузить список моделей» и выберите актуальную бесплатную модель Flash.`;
  }
  if (status === 503 || lower.includes('high demand') || lower.includes('overloaded') || lower.includes('unavailable')) {
    return `Модель «${settings.geminiModel}» временно перегружена на серверах Google (HTTP 503: ${apiMessage || 'high demand'}). Попробуйте повторить через минуту или выберите «Gemini Flash-Lite» в «Настройках».`;
  }
  if (status >= 500) {
    return `Временная ошибка серверов Gemini (HTTP ${status}${apiMessage ? `: ${apiMessage}` : ''}). Повторите запрос через несколько секунд.`;
  }
  return `Ошибка Gemini API (HTTP ${status}): ${apiMessage || 'Неизвестная ошибка'}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildModelFallbackChain(primaryModel) {
  const primary = (primaryModel || 'gemini-flash-latest').trim().replace(/^models\//, '');
  const candidates = [
    primary,
    'gemini-flash-lite-latest',
    'gemini-2.5-flash-lite',
    'gemini-3.1-flash-lite-preview',
    'gemini-flash-latest',
    'gemini-2.5-flash',
    'gemini-3-flash-preview'
  ];
  return [...new Set(candidates)];
}

async function fetchSingleModelOnce(settings, model, payload, timeoutMs) {
  const url = buildEndpoint(settings, `/v1beta/models/${encodeURIComponent(model)}:generateContent`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(settings, true),
      body: JSON.stringify(payload),
      signal: controller.signal
    });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') {
      throw new Error('Превышено время ожидания ответа от Gemini. Проверьте интернет, VPN или прокси.');
    }
    throw new Error(`Нет связи с Gemini API (${err.message}). Проверьте интернет, VPN на телефоне или адрес прокси в «Настройках».`);
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  return { ok: response.ok, status: response.status, text };
}

async function callGeminiGenerateContent(settings, payload, timeoutMs = 90000) {
  ensureConfigured(settings);
  const primaryModel = (settings.geminiModel || 'gemini-flash-latest').trim().replace(/^models\//, '');
  const modelChain = buildModelFallbackChain(primaryModel);

  let lastStatus = 0;
  let lastRawText = '';
  let lastTriedModel = primaryModel;
  let primaryError = null;

  for (let mIdx = 0; mIdx < modelChain.length; mIdx++) {
    const model = modelChain[mIdx];
    const maxAttempts = mIdx === 0 ? 2 : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const res = await fetchSingleModelOnce(settings, model, payload, timeoutMs);

      if (res.ok) {
        let data;
        try {
          data = JSON.parse(res.text);
        } catch {
          throw new Error('Gemini вернул некорректный ответ (не JSON).');
        }

        const candidate = data?.candidates?.[0];
        if (!candidate) {
          const blockReason = data?.promptFeedback?.blockReason;
          if (blockReason) {
            throw new Error(`Запрос был заблокирован фильтром безопасности Gemini (${blockReason}).`);
          }
          throw new Error('Gemini вернул пустой ответ. Попробуйте повторить запрос.');
        }

        const parts = candidate?.content?.parts || [];
        const fullText = parts.map((p) => p.text || '').join('').trim();
        if (!fullText) {
          throw new Error('Модель не вернула текст ответа. Попробуйте ещё раз.');
        }

        return {
          text: fullText,
          modelUsed: model === primaryModel ? model : `${model} (резерв вместо ${primaryModel})`
        };
      }

      if (mIdx === 0 && !primaryError) {
        primaryError = { status: res.status, text: res.text, model };
      }
      if (res.status !== 404 || lastStatus === 0) {
        lastStatus = res.status;
        lastRawText = res.text;
        lastTriedModel = model;
      }

      // При временной перегрузке (503/500/502/504) делаем короткий повтор, затем пробуем резервную модель
      const isTransientOverload = [500, 502, 503, 504].includes(res.status);
      const isRateLimited = res.status === 429;
      const isModelNotFound = res.status === 404;

      if (isTransientOverload && attempt < maxAttempts - 1) {
        await sleep(1200 * (attempt + 1));
        continue;
      }

      if (isTransientOverload || isRateLimited || isModelNotFound) {
        // У разных бесплатных моделей Gemini (Flash / Flash-Lite / 2.5 / 3.1) отдельные квоты —
        // при 429, 503 или 404 автоматически пробуем следующую модель в цепочке
        break;
      }

      // Для ошибок ключа (401/403) и геоблока (400) сразу показываем точную причину
      throw new Error(translateGeminiError(res.status, res.text, { ...settings, geminiModel: model }));
    }
  }

  const reportErr = (lastStatus === 404 && primaryError) ? primaryError : { status: lastStatus, text: lastRawText, model: lastTriedModel };
  throw new Error(translateGeminiError(reportErr.status, reportErr.text, { ...settings, geminiModel: reportErr.model }));
}

function parseStrictJson(rawText) {
  let cleaned = String(rawText || '').trim();
  // Убираем markdown-обёртку ```json ... ```
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    // Попытка вырезать первый валидный JSON-объект
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        // fallthrough
      }
    }
    throw new Error('Не удалось разобрать структурированный ответ от Gemini. Повторите запрос.');
  }
}

/**
 * Загружает список доступных моделей Gemini с поддержкой generateContent из API.
 */
export async function listAvailableModels(settings) {
  ensureConfigured(settings);
  const url = buildEndpoint(settings, '/v1beta/models?pageSize=100');
  const resp = await fetch(url, {
    method: 'GET',
    headers: buildHeaders(settings, false)
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(translateGeminiError(resp.status, text, settings));
  }
  const data = JSON.parse(text);
  const models = (data.models || [])
    .filter((m) =>
      Array.isArray(m.supportedGenerationMethods) &&
      m.supportedGenerationMethods.includes('generateContent') &&
      String(m.name || '').includes('gemini') &&
      !String(m.name || '').includes('embedding') &&
      !String(m.name || '').includes('tts') &&
      !String(m.name || '').includes('image-generation')
    )
    .map((m) => ({
      id: String(m.name).replace(/^models\//, ''),
      label: m.displayName || String(m.name).replace(/^models\//, ''),
      hint: m.description || ''
    }));

  // Сортируем: сначала flash-latest / flash-lite / flash, затем остальные
  const rank = (id) => {
    if (id === 'gemini-flash-latest') return 0;
    if (id === 'gemini-flash-lite-latest') return 1;
    if (id.includes('flash-lite')) return 2;
    if (id.includes('flash')) return 3;
    return 10;
  };
  models.sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));

  // Гарантируем, что базовые алиасы тоже доступны
  const seen = new Set(models.map((m) => m.id));
  for (const def of DEFAULT_GEMINI_MODELS) {
    if (!seen.has(def.id)) {
      models.unshift(def);
      seen.add(def.id);
    }
  }
  return models;
}

/**
 * Быстрая проверка подключения к Gemini API.
 */
export async function testGeminiConnection(settings) {
  const payload = {
    contents: [{ role: 'user', parts: [{ text: 'Ответь одним словом: Готов' }] }],
    generationConfig: { maxOutputTokens: 16, temperature: 0 }
  };
  return callGeminiGenerateContent(settings, payload, 25000);
}

/**
 * Шаги 1, 3, 4, 5: Диагностика конкретного растения по фото с учётом плана квартиры,
 * сторон света С/Ю, близости к окнам, сезонности и истории прошлых диагнозов.
 */
export async function diagnosePlant({
  settings,
  plants,
  plant,
  photoDataUrl,
  previousDiagnoses = [],
  userNote = ''
}) {
  // Правило 3: проверяем план квартиры до запроса
  const floorPlan = await buildFloorPlanForAI(settings, plants, plant.id);
  const photoPart = dataUrlToInlinePart(photoDataUrl);

  const historySummary = previousDiagnoses.slice(0, 3).map((d) => {
    const dt = new Date(d.createdAt).toLocaleDateString('ru-RU');
    return `- ${dt} (${d.healthStatus || 'осмотр'}): ${d.summary || ''}. Рекомендации: ${(d.recommendations || []).join('; ')}`;
  }).join('\n');

  const plantIndex = plants.findIndex((p) => p.id === plant.id) + 1;
  const locationContext = [
    plant.locationNote ? `Заметка о расположении: ${plant.locationNote}` : '',
    typeof plant.pinX === 'number' && typeof plant.pinY === 'number'
      ? `Растение отмечено оранжевым кружком #${plantIndex} («${plantIndex}. ${plant.name}») на приложенном плане квартиры.`
      : 'Точная метка на плане пока не расставлена пользователем — оцени доступные зоны освещённости по компасу С/Ю и окнам на плане квартиры и подскажи оптимальное место.'
  ].filter(Boolean).join(' ');

  const prompt = `Проведи диагностику растения «${plant.name}»${plant.latinName ? ` (${plant.latinName})` : ''}.

Изображение №1 — план квартиры (${settings.city || 'г. Красноярск'}) с компасом С/Ю и окнами.
Изображение №2 — свежее фото текущего состояния растения «${plant.name}».
${locationContext}
${userNote ? `Комментарий владельца: ${userNote}` : ''}
${historySummary ? `История предыдущих диагностик этого растения (для оценки динамики):\n${historySummary}` : 'Предыдущих диагностик этого растения ещё не было.'}

ОБЯЗАТЕЛЬНО ПРОВЕРЬ:
1. Если изображение №1 (план квартиры) визуально не читается или отсутствует, верни stopped=true и stopReason.
2. Если на изображении №2 (фото растения) плохо видно состояние листьев/стеблей/грунта (размыто, темно, не тот объект), установи photoQuality="unclear", healthStatus="unclear", честно объясни что именно плохо видно и НЕ выдумывай болезни!
3. Если фото читаемое (photoQuality="good"), проведи полную диагностику с учётом:
   - направления север/юг по компасу плана;
   - близости к окнам;
   - текущей даты, сезонности и климата (${settings.city || 'г. Красноярск'});
   - динамики относительно прошлых диагнозов (если они есть).

Верни СТРОГО JSON следующей структуры без лишнего текста:
{
  "stopped": false,
  "stopReason": "",
  "photoQuality": "good",
  "photoQualityComment": "Краткая оценка качества фото",
  "healthStatus": "healthy",
  "summary": "Главный вывод о состоянии растения (2-3 предложения)",
  "lightingAssessment": "Оценка освещения по направлению С/Ю и близости к окнам на плане",
  "seasonalityNote": "Текущий период (рост/покой) с учётом даты и климата",
  "diseasesOrIssues": ["Список выявленных болезней, вредителей или ошибок ухода (или пустой массив если здорово / фото нечёткое)"],
  "recommendations": ["Конкретный шаг ухода 1", "Конкретный шаг ухода 2"],
  "dynamicsNote": "Оценка динамики по сравнению с прошлыми осмотрами (или пустая строка)"
}
Допустимые значения photoQuality: "good" | "unclear".
Допустимые значения healthStatus: "healthy" | "attention" | "sick" | "unclear".`;

  const payload = {
    system_instruction: {
      parts: [{ text: getBotanistSystemInstruction(settings, plants) }]
    },
    contents: [
      {
        role: 'user',
        parts: [
          { text: 'Изображение №1 — план квартиры:' },
          floorPlan.inlinePart,
          { text: `Изображение №2 — фото растения «${plant.name}»:` },
          photoPart,
          { text: prompt }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.3,
      responseMimeType: 'application/json'
    }
  };

  const { text, modelUsed } = await callGeminiGenerateContent(settings, payload);
  const parsed = parseStrictJson(text);

  if (parsed.stopped) {
    throw new Error(`${STOP_PREFIX} ${parsed.stopReason || 'план квартиры не читается визуально.'}`);
  }

  const photoQuality = parsed.photoQuality === 'unclear' ? 'unclear' : 'good';
  const healthStatus = photoQuality === 'unclear'
    ? 'unclear'
    : (['healthy', 'attention', 'sick', 'unclear'].includes(parsed.healthStatus) ? parsed.healthStatus : 'attention');

  return {
    plantId: plant.id,
    plantName: plant.name,
    photoDataUrl,
    photoQuality,
    photoQualityComment: String(parsed.photoQualityComment || ''),
    healthStatus,
    summary: String(parsed.summary || ''),
    lightingAssessment: String(parsed.lightingAssessment || ''),
    seasonalityNote: String(parsed.seasonalityNote || ''),
    diseasesOrIssues: Array.isArray(parsed.diseasesOrIssues) ? parsed.diseasesOrIssues.map(String) : [],
    recommendations: Array.isArray(parsed.recommendations) ? parsed.recommendations.map(String) : [],
    dynamicsNote: String(parsed.dynamicsNote || ''),
    userNote: String(userNote || ''),
    modelUsed
  };
}

/**
 * Шаги 2, 3, 5, 6, 7, 8: Генерация месячного графика ухода для всех растений
 * с учётом накопленных фото/диагнозов и плана квартиры.
 */
export async function generateMonthlySchedule({
  settings,
  plants,
  latestDiagnosesByPlant,
  year,
  monthIndex
}) {
  if (!plants || plants.length === 0) {
    throw new Error('Список растений пуст. Добавьте хотя бы одно растение во вкладке «Растения».');
  }

  // Правило 3: проверяем план квартиры (для графика достаточно 1024px — экономим токены на бесплатном тарифе)
  const floorPlan = await buildFloorPlanForAI(settings, plants, null, 1024);

  const monthName = RUSSIAN_MONTHS[monthIndex];
  const monthNumber = String(monthIndex + 1).padStart(2, '0');
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const today = new Date();
  const isCurrentMonth = today.getFullYear() === year && today.getMonth() === monthIndex;
  const startDay = isCurrentMonth ? Math.min(today.getDate(), daysInMonth) : 1;

  const clip = (str, maxLen) => {
    const s = String(str || '').replace(/\s+/g, ' ').trim();
    return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
  };

  // Определяем для каждого растения, есть ли качественное фото
  const plantStatusMap = new Map();
  const plantsContextLines = plants.map((p, idx) => {
    const diag = latestDiagnosesByPlant.get(p.id);
    const hasValidPhoto = Boolean(diag && diag.photoDataUrl && diag.photoQuality !== 'unclear');
    plantStatusMap.set(p.name.toLowerCase(), { plant: p, hasValidPhoto, diag });

    if (hasValidPhoto) {
      const diagDate = new Date(diag.createdAt).toLocaleDateString('ru-RU');
      return `${idx + 1}. ${p.name} — ЕСТЬ ФОТО (${diagDate}, ${diag.healthStatus}). Итог: ${clip(diag.summary, 180)}. Проблемы: ${clip((diag.diseasesOrIssues || []).join(', ') || 'нет', 120)}. Уход: ${clip((diag.recommendations || []).join('; '), 200)}.`;
    }
    return `${idx + 1}. ${p.name} — ФОТО НЕ ЗАГРУЖАЛОСЬ (обязательно использовать базовый уход и пометку «${NEEDS_PHOTO_MARKER}»).`;
  }).join('\n');

  const prompt = `Составь подробный график ухода за всеми растениями на ${monthName} ${year} года (${year}-${monthNumber}-01 — ${year}-${monthNumber}-${String(daysInMonth).padStart(2, '0')}).
${isCurrentMonth ? `Сегодня ${today.getDate()} ${monthName.toLowerCase()}, планируй события начиная с ${year}-${monthNumber}-${String(startDay).padStart(2, '0')} до конца месяца (${daysInMonth}-е число).` : `Планируй события на весь месяц с 1 по ${daysInMonth} число.`}

Накопленные данные по растениям:
${plantsContextLines}

СТРОГИЕ ТРЕБОВАНИЯ:
1. Если приложенный план квартиры не читается визуально, верни stopped=true и stopReason.
2. Сначала сформируй рекомендации по уходу для КАЖДОГО растения из списка (учитывая стороны света С/Ю, окна, сезонность в ${settings.city || 'г. Красноярск'}).
3. Для каждого растения БЕЗ загруженного фото ОБЯЗАТЕЛЬНО поставь needsPhotoClarification=true и добавь пометку «${NEEDS_PHOTO_MARKER}».
4. Затем составь календарный график полива, подкормки и других необходимых мероприятий (пересадка, обрезка, обработка, опрыскивание, осмотр и т.д.):
   - Для каждого действия (полив, подкормка и др.) — ОТДЕЛЬНОЕ событие в массиве events.
   - Поле title СТРОГО по шаблону: «<Тип мероприятия> - <Название растения>» (например: «Полив - Спатифиллум», «Подкормка - Герань», «Пересадка - Толстянка»).
   - Поле date СТРОГО в формате YYYY-MM-DD в пределах ${year}-${monthNumber}-01..${year}-${monthNumber}-${String(daysInMonth).padStart(2, '0')}.
   - Не создавай дубликатов (одинаковый тип и растение в один день).
   - Учитывай реалистичную частоту полива/подкормки для каждого вида растения в ${monthName} в г. Красноярск (например, Толстянка и Замиокулькас поливаются редко, Спатифиллум чаще, Глоксиния/Амариллис с учётом периода покоя или вегетации).

Верни СТРОГО JSON следующей структуры:
{
  "stopped": false,
  "stopReason": "",
  "monthSummary": "Краткий сезонный обзор ухода на ${monthName} ${year} в ${settings.city || 'г. Красноярск'}",
  "plantRecommendations": [
    {
      "plantName": "Точное название растения из списка",
      "needsPhotoClarification": true,
      "marker": "${NEEDS_PHOTO_MARKER}",
      "lightingAndSeason": "Свет и сезонность (рост/покой)",
      "careRecommendation": "Базовые или персональные рекомендации по уходу на этот месяц"
    }
  ],
  "events": [
    {
      "date": "${year}-${monthNumber}-05",
      "type": "Полив",
      "plantName": "Спатифиллум",
      "title": "Полив - Спатифиллум",
      "description": "Краткая инструкция: чем и как выполнить уход"
    }
  ]
}`;

  const payload = {
    system_instruction: {
      parts: [{ text: getBotanistSystemInstruction(settings, plants) }]
    },
    contents: [
      {
        role: 'user',
        parts: [
          { text: 'План квартиры (с компасом С/Ю и расположением растений):' },
          floorPlan.inlinePart,
          { text: prompt }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.25,
      responseMimeType: 'application/json'
    }
  };

  const { text, modelUsed } = await callGeminiGenerateContent(settings, payload, 100000);
  const parsed = parseStrictJson(text);

  if (parsed.stopped) {
    throw new Error(`${STOP_PREFIX} ${parsed.stopReason || 'план квартиры не читается визуально.'}`);
  }

  // Детерминированная постобработка рекомендаций: гарантируем соблюдение правил 2 и 6
  const aiRecsByName = new Map();
  for (const r of (parsed.plantRecommendations || [])) {
    if (r && r.plantName) {
      aiRecsByName.set(String(r.plantName).trim().toLowerCase(), r);
    }
  }

  const normalizedRecs = plants.map((p) => {
    const info = plantStatusMap.get(p.name.toLowerCase());
    const hasValidPhoto = info ? info.hasValidPhoto : false;
    const aiRec = aiRecsByName.get(p.name.toLowerCase()) || {};
    return {
      plantId: p.id,
      plantName: p.name,
      needsPhotoClarification: !hasValidPhoto,
      marker: !hasValidPhoto ? NEEDS_PHOTO_MARKER : '',
      lightingAndSeason: String(aiRec.lightingAndSeason || ''),
      careRecommendation: String(aiRec.careRecommendation || 'Базовый сезонный уход по состоянию грунта и освещённости.')
    };
  });

  // Детерминированная постобработка событий: строгий формат заголовка, валидная дата, без дублей
  const seenKeys = new Set();
  const validEvents = [];
  const monthPrefix = `${year}-${monthNumber}-`;

  for (const ev of (parsed.events || [])) {
    if (!ev || !ev.date || !ev.type || !ev.plantName) continue;
    const dateStr = String(ev.date).trim();
    if (!dateStr.startsWith(monthPrefix)) continue;
    const dayNum = Number(dateStr.slice(8, 10));
    if (!Number.isInteger(dayNum) || dayNum < 1 || dayNum > daysInMonth) continue;

    const cleanType = String(ev.type).trim();
    const cleanPlant = String(ev.plantName).trim();
    const canonicalTitle = `${cleanType} - ${cleanPlant}`;
    const key = normalizeEventKey(dateStr, canonicalTitle);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const plantInfo = plantStatusMap.get(cleanPlant.toLowerCase());
    const needsPhoto = plantInfo ? !plantInfo.hasValidPhoto : false;
    let desc = String(ev.description || '').trim();
    if (needsPhoto && !desc.toLowerCase().includes(NEEDS_PHOTO_MARKER)) {
      desc = desc ? `${desc}\nПримечание: ${NEEDS_PHOTO_MARKER}.` : `Примечание: ${NEEDS_PHOTO_MARKER}.`;
    }

    validEvents.push({
      id: `ev-${dateStr}-${validEvents.length + 1}-${Math.random().toString(36).slice(2, 6)}`,
      date: dateStr,
      type: cleanType,
      plantName: cleanPlant,
      title: canonicalTitle,
      description: desc,
      needsPhotoClarification: needsPhoto,
      selected: true,
      isDuplicate: false,
      duplicateSource: '',
      syncedToGoogle: false,
      googleEventId: '',
      exportedIcs: false
    });
  }

  validEvents.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, 'ru'));

  return {
    monthKey: `${year}-${monthNumber}`,
    monthLabel: `${monthName} ${year}`,
    year,
    monthIndex,
    monthSummary: String(parsed.monthSummary || ''),
    plantRecommendations: normalizedRecs,
    events: validEvents,
    allPlantsWithoutPhotos: normalizedRecs.every((r) => r.needsPhotoClarification),
    modelUsed
  };
}

/**
 * Распознаёт запрос вида «составь график ухода на январь» в чате.
 * Возвращает { year, monthIndex, monthName } или null.
 */
export function detectScheduleRequest(text) {
  const lower = String(text || '').toLowerCase().trim();
  if (!/(график|расписани|план\s+ухода)/i.test(lower)) return null;

  const monthStems = [
    ['январ', 0], ['феврал', 1], ['март', 2], ['апрел', 3],
    ['ма[йяею]', 4], ['июн', 5], ['июл', 6], ['август', 7],
    ['сентябр', 8], ['октябр', 9], ['ноябр', 10], ['декабр', 11]
  ];

  let foundMonth = null;
  for (const [pattern, idx] of monthStems) {
    if (new RegExp(`\\b${pattern}`, 'i').test(lower)) {
      foundMonth = idx;
      break;
    }
  }

  const now = new Date();
  if (foundMonth === null) {
    if (/текущ|этот\s+месяц/i.test(lower)) {
      foundMonth = now.getMonth();
    } else if (/следующ/i.test(lower)) {
      foundMonth = (now.getMonth() + 1) % 12;
    } else {
      return null;
    }
  }

  const yearMatch = lower.match(/\b(202\d|203\d)\b/);
  let year = yearMatch ? Number(yearMatch[1]) : now.getFullYear();
  if (!yearMatch && foundMonth < now.getMonth()) {
    // Например, сейчас декабрь, пользователь просит «на январь» -> следующий год
    year = now.getFullYear() + 1;
  }

  return {
    year,
    monthIndex: foundMonth,
    monthName: RUSSIAN_MONTHS[foundMonth]
  };
}

/**
 * Свободный чат с ИИ-ботаником с полным контекстом растений, плана квартиры и диагнозов.
 */
export async function sendChatMessage({
  settings,
  plants,
  latestDiagnosesByPlant,
  chatHistory = [],
  userText,
  attachedPhotoDataUrl = null
}) {
  const floorPlan = await buildFloorPlanForAI(settings, plants);

  const stateSummary = plants.map((p) => {
    const diag = latestDiagnosesByPlant.get(p.id);
    if (diag && diag.photoDataUrl && diag.photoQuality !== 'unclear') {
      const dt = new Date(diag.createdAt).toLocaleDateString('ru-RU');
      return `- ${p.name}: последний осмотр ${dt} (${diag.healthStatus}) — ${diag.summary}`;
    }
    return `- ${p.name}: фото не загружалось (${NEEDS_PHOTO_MARKER})`;
  }).join('\n');

  const contents = [
    {
      role: 'user',
      parts: [
        { text: `Справочный контекст. План квартиры (${settings.city || 'г. Красноярск'}) и текущее состояние растений:\n${stateSummary}` },
        floorPlan.inlinePart
      ]
    },
    {
      role: 'model',
      parts: [{ text: 'Понял, план квартиры и текущее состояние всех растений учтены. Готов помочь как «Зелёный Страж».' }]
    }
  ];

  // Добавляем последние 8 сообщений истории чата (текстом, чтобы экономить бесплатные токены)
  const recent = chatHistory.slice(-8);
  for (const msg of recent) {
    contents.push({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.text || (msg.imageDataUrl ? '[Приложено фото]' : '') }]
    });
  }

  const currentParts = [];
  if (attachedPhotoDataUrl) {
    currentParts.push(dataUrlToInlinePart(attachedPhotoDataUrl));
  }
  currentParts.push({ text: userText || 'Посмотри это фото растения и дай рекомендации.' });
  contents.push({ role: 'user', parts: currentParts });

  const payload = {
    system_instruction: {
      parts: [{ text: getBotanistSystemInstruction(settings, plants) }]
    },
    contents,
    generationConfig: {
      temperature: 0.45
    }
  };

  return callGeminiGenerateContent(settings, payload);
}
