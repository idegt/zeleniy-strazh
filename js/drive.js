// Интеграция с Google Drive API v3:
// 1. Приватная загрузка и автообновление плана квартиры (plan_kvartiry.jpg) с Google Диска
// 2. Создание резервных копий на Google Диск (JSON без API-ключей + папка с фото растений + отчёт) и восстановление

import { STOP_PREFIX } from './config.js';
import {
  exportAllData,
  getAllDiagnoses,
  getAllPlants,
  getAllSchedules,
  getChatMessages,
  getSettings,
  saveSettings
} from './db.js';
import { authorizeGoogle, clearGoogleToken, getCachedGoogleToken } from './google-auth.js';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';

/**
 * Извлекает ID файла или папки из ссылки Google Диска или принимает чистый ID.
 */
export function extractDriveId(urlOrId) {
  const raw = String(urlOrId || '').trim();
  if (!raw) return '';

  // /file/d/<ID> или /folders/<ID>
  const pathMatch = raw.match(/\/(?:file\/d|folders)\/([a-zA-Z0-9_-]{10,})/);
  if (pathMatch) return pathMatch[1];

  // ?id=<ID> или &id=<ID>
  const queryMatch = raw.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (queryMatch) return queryMatch[1];

  // Чистый ID
  if (/^[a-zA-Z0-9_-]{10,}$/.test(raw)) return raw;

  return '';
}

function translateDriveError(status, rawText, context = 'Google Диск') {
  let msg = '';
  try {
    const parsed = JSON.parse(rawText);
    msg = parsed?.error?.message || '';
  } catch {
    msg = rawText || '';
  }

  const lower = msg.toLowerCase();
  if (status === 401) {
    clearGoogleToken();
    return 'Сессия Google истекла. Нажмите кнопку повторно для входа в аккаунт Google.';
  }
  if (status === 403 && (lower.includes('has not been used') || lower.includes('is disabled') || lower.includes('accessnotconfigured'))) {
    return 'Google Drive API ещё не включён в вашем проекте Google Cloud. Откройте console.cloud.google.com → APIs & Services → Library → найдите «Google Drive API» и нажмите Enable.';
  }
  if (status === 403 && (lower.includes('insufficient') || lower.includes('scope'))) {
    clearGoogleToken();
    return 'Не выданы права на Google Диск. Нажмите кнопку ещё раз и поставьте галочку доступа к Google Диску в окне входа Google.';
  }
  if (status === 404) {
    return `Файл или папка не найдены на Google Диске (${context}). Проверьте ссылку и убедитесь, что вы вошли в нужный аккаунт Google.`;
  }
  return `Ошибка ${context} (HTTP ${status}): ${msg || 'Неизвестная ошибка'}`;
}

async function driveJsonFetch(accessToken, path, options = {}, context = 'Google Диск') {
  const resp = await fetch(`${DRIVE_API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(options.headers || {})
    }
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(translateDriveError(resp.status, text, context));
  }
  return text ? JSON.parse(text) : null;
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Не удалось прочитать изображение с Google Диска.'));
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(dataUrl) {
  const match = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw new Error('Некорректный формат фото.');
  const mime = match[1];
  const binStr = atob(match[2]);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/**
 * Загружает приватный файл плана квартиры с Google Диска и сохраняет его локально в IndexedDB.
 */
export async function downloadFloorPlanFromDrive({
  clientId,
  loginHint = '',
  fileUrlOrId,
  forcePrompt = false,
  existingToken = null
}) {
  const fileId = extractDriveId(fileUrlOrId);
  if (!fileId) {
    throw new Error(`${STOP_PREFIX} не указана корректная ссылка на файл плана квартиры на Google Диске.`);
  }

  let token = existingToken;
  if (!token) {
    try {
      token = await authorizeGoogle(clientId, { forcePrompt, loginHint });
    } catch (err) {
      throw new Error(`${STOP_PREFIX} инструмент работы с Google Drive недоступен (${err.message}).`);
    }
  }

  let meta;
  try {
    meta = await driveJsonFetch(
      token,
      `/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,modifiedTime,size`,
      {},
      'план квартиры на Google Диске'
    );
  } catch (err) {
    throw new Error(`${STOP_PREFIX} ${err.message}`);
  }

  if (!meta?.mimeType || !meta.mimeType.startsWith('image/')) {
    throw new Error(`${STOP_PREFIX} файл «${meta?.name || fileId}» на Google Диске не является изображением (${meta?.mimeType || 'неизвестный тип'}).`);
  }

  const mediaResp = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` }
  });

  if (!mediaResp.ok) {
    const errText = await mediaResp.text();
    throw new Error(`${STOP_PREFIX} ${translateDriveError(mediaResp.status, errText, 'загрузка плана квартиры')}`);
  }

  const blob = await mediaResp.blob();
  const dataUrl = await blobToDataUrl(blob);

  const updated = await saveSettings({
    floorPlanMode: 'gdrive',
    driveFloorPlanUrl: String(fileUrlOrId || '').trim(),
    cachedFloorPlanDataUrl: dataUrl,
    floorPlanName: meta.name || 'plan_kvartiry.jpg',
    floorPlanModifiedTime: meta.modifiedTime || new Date().toISOString(),
    floorPlanSyncedAt: new Date().toISOString()
  });

  return {
    dataUrl,
    name: updated.floorPlanName,
    modifiedTime: updated.floorPlanModifiedTime,
    settings: updated
  };
}

/**
 * Тихая проверка обновлений плана квартиры на Google Диске (если уже есть активный токен Google).
 * Если файл на Диске обновился (изменился modifiedTime) — автоматически скачивает свежую версию.
 */
export async function refreshFloorPlanFromDriveIfNeeded(settings) {
  if (settings.floorPlanMode !== 'gdrive') return null;

  const fileId = extractDriveId(settings.driveFloorPlanUrl);
  if (!fileId) return null;

  const token = getCachedGoogleToken();
  if (!token) return null;

  try {
    const meta = await driveJsonFetch(
      token,
      `/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,modifiedTime`,
      {},
      'проверка обновления плана'
    );
    if (
      meta?.modifiedTime &&
      meta.modifiedTime === settings.floorPlanModifiedTime &&
      settings.cachedFloorPlanDataUrl
    ) {
      return { updated: false, dataUrl: settings.cachedFloorPlanDataUrl };
    }
    const downloaded = await downloadFloorPlanFromDrive({
      clientId: settings.googleClientId,
      loginHint: settings.googleAccountEmail,
      fileUrlOrId: settings.driveFloorPlanUrl,
      existingToken: token
    });
    return { updated: true, dataUrl: downloaded.dataUrl };
  } catch {
    // Если нет сети или сбой при тихой проверке — вернём null, вызывающий код решит использовать кэш или остановиться
    return null;
  }
}

/**
 * Загружает файл на Google Диск (multipart/related upload).
 */
async function uploadMultipartToDrive(accessToken, { name, mimeType, parents, blob }) {
  const metadata = { name, mimeType };
  if (parents && parents.length) metadata.parents = parents;

  const boundary = `gg-boundary-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelimiter = `\r\n--${boundary}--`;

  const bodyParts = [
    delimiter,
    'Content-Type: application/json; charset=UTF-8\r\n\r\n',
    JSON.stringify(metadata),
    delimiter,
    `Content-Type: ${mimeType}\r\n\r\n`,
    blob,
    closeDelimiter
  ];

  const multipartBlob = new Blob(bodyParts, {
    type: `multipart/related; boundary=${boundary}`
  });

  const resp = await fetch(
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name,webViewLink,createdTime,size`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`
      },
      body: multipartBlob
    }
  );

  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(translateDriveError(resp.status, text, `загрузка файла «${name}»`));
  }
  return JSON.parse(text);
}

/**
 * Находит или создаёт подпапку внутри указанной папки Google Диска.
 */
async function findOrCreateSubfolder(accessToken, parentFolderId, folderName) {
  const escapedName = folderName.replace(/'/g, "\\'");
  const q = `'${parentFolderId}' in parents and name = '${escapedName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const params = new URLSearchParams({ q, fields: 'files(id,name)', pageSize: '5' });

  const list = await driveJsonFetch(accessToken, `/files?${params.toString()}`, {}, 'поиск подпапки');
  if (list?.files?.length) {
    return list.files[0].id;
  }

  const created = await driveJsonFetch(
    accessToken,
    '/files?fields=id,name',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentFolderId]
      })
    },
    `создание подпапки «${folderName}»`
  );
  return created.id;
}

/**
 * Возвращает Set имён файлов, уже существующих в папке Google Диска (чтобы не дублировать фото).
 */
async function listFileNamesInFolder(accessToken, folderId) {
  const q = `'${folderId}' in parents and trashed = false`;
  const params = new URLSearchParams({ q, fields: 'files(name)', pageSize: '500' });
  const data = await driveJsonFetch(accessToken, `/files?${params.toString()}`, {}, 'список файлов в папке');
  return new Set((data?.files || []).map((f) => f.name));
}

function sanitizeFileName(str) {
  return String(str || 'file')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 60);
}

function formatStampForFilename(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}`;
}

/**
 * Формирует человекочитаемый Markdown-архив всей истории диагнозов, графиков и переписки.
 */
function buildReadableArchiveMarkdown({ settings, plants, diagnoses, schedules, chat }) {
  const plantsById = new Map(plants.map((p) => [p.id, p]));
  const lines = [
    '# 🌿 Архив «Зелёного Стража»',
    '',
    `- Дата создания: ${new Date().toLocaleString('ru-RU')}`,
    `- Город: ${settings.city || 'г. Красноярск'}`,
    `- Календарь: ${settings.calendarName || 'Растения'}`,
    `- Растений: ${plants.length}, осмотров с фото: ${diagnoses.length}, графиков: ${schedules.length}, сообщений в чате: ${chat.length}`,
    '',
    '---',
    '',
    '## 1. Список растений и история диагнозов',
    ''
  ];

  for (const p of plants) {
    lines.push(`### ${p.emoji || '🪴'} ${p.name}${p.latinName ? ` (${p.latinName})` : ''}`);
    if (p.locationNote) lines.push(`- Расположение: ${p.locationNote}`);
    const pDiags = diagnoses.filter((d) => d.plantId === p.id);
    if (pDiags.length === 0) {
      lines.push('- Осмотров по фото пока нет (*требует уточнения по фото/состоянию*).');
    } else {
      for (const d of pDiags) {
        const dt = new Date(d.createdAt).toLocaleString('ru-RU');
        lines.push(`- **${dt}** (статус: ${d.healthStatus || '—'}, фото: ${d.photoQuality || '—'}): ${d.summary || ''}`);
        if (d.lightingAssessment) lines.push(`  - Освещение: ${d.lightingAssessment}`);
        if (d.seasonalityNote) lines.push(`  - Сезонность: ${d.seasonalityNote}`);
        if (d.diseasesOrIssues?.length) lines.push(`  - Проблемы: ${d.diseasesOrIssues.join('; ')}`);
        if (d.recommendations?.length) lines.push(`  - Рекомендации: ${d.recommendations.join('; ')}`);
      }
    }
    lines.push('');
  }

  lines.push('---', '', '## 2. Графики ухода', '');
  if (schedules.length === 0) {
    lines.push('_Графиков пока нет._', '');
  } else {
    for (const s of schedules) {
      lines.push(`### ${s.monthLabel} (создан ${new Date(s.createdAt).toLocaleDateString('ru-RU')})`);
      if (s.monthSummary) lines.push(s.monthSummary, '');
      for (const ev of (s.events || [])) {
        const flags = [
          ev.syncedToGoogle ? 'Google Календарь' : '',
          ev.exportedIcs ? '.ics' : ''
        ].filter(Boolean).join(', ');
        lines.push(`- **${ev.date} 10:00** — ${ev.title}${flags ? ` [${flags}]` : ''}${ev.description ? `: ${ev.description}` : ''}`);
      }
      lines.push('');
    }
  }

  lines.push('---', '', '## 3. Переписка в чате с ботаником', '');
  if (chat.length === 0) {
    lines.push('_Сообщений в чате пока нет._', '');
  } else {
    for (const m of chat) {
      const dt = new Date(m.createdAt).toLocaleString('ru-RU');
      const who = m.role === 'user' ? 'Вы' : 'Зелёный Страж';
      lines.push(`**${who}** (${dt}):`, m.text || (m.imageDataUrl ? '[Фото]' : ''), '');
    }
  }

  // Также упомянем фото-осмотры удалённых растений, если есть
  const orphanDiags = diagnoses.filter((d) => !plantsById.has(d.plantId));
  if (orphanDiags.length) {
    lines.push('---', '', '## Прочие записи', '');
    for (const d of orphanDiags) {
      lines.push(`- ${new Date(d.createdAt).toLocaleDateString('ru-RU')} (${d.plantName || 'Растение'}): ${d.summary || ''}`);
    }
  }

  return lines.join('\n');
}

/**
 * Создаёт полную резервную копию в указанную папку Google Диска:
 * 1. Восстанавливаемый JSON (без секретного API-ключа Gemini и proxyToken)
 * 2. Отдельные JPEG-фото растений в подпапке «Фото_растений» (без дубликатов)
 * 3. Человекочитаемый отчёт Markdown (история диагнозов, графики и чат)
 */
export async function backupToGoogleDrive({
  clientId,
  loginHint = '',
  folderUrlOrId,
  uploadPhotosAndReport = true,
  onProgress
}) {
  const folderId = extractDriveId(folderUrlOrId);
  if (!folderId) {
    throw new Error('Укажите корректную ссылку на папку Google Диска для резервных копий.');
  }

  const token = await authorizeGoogle(clientId, { loginHint });

  // Проверяем доступ к целевой папке
  if (onProgress) onProgress('Проверяем папку на Google Диске…');
  await driveJsonFetch(
    token,
    `/files/${encodeURIComponent(folderId)}?fields=id,name,mimeType`,
    {},
    'папка резервных копий на Google Диске'
  );

  const stamp = formatStampForFilename();

  // 1. Загружаем полный JSON-бэкап (без секретных ключей API!)
  if (onProgress) onProgress('Сохраняем JSON-резервную копию (без API-ключей)…');
  const backupPayload = await exportAllData({ includeSecrets: false });
  const jsonText = JSON.stringify(backupPayload, null, 2);
  const jsonFileName = `zeleniy-strazh-backup-${stamp}.json`;
  const uploadedJson = await uploadMultipartToDrive(token, {
    name: jsonFileName,
    mimeType: 'application/json',
    parents: [folderId],
    blob: new Blob([jsonText], { type: 'application/json;charset=utf-8' })
  });

  let uploadedPhotosCount = 0;
  let skippedPhotosCount = 0;
  let uploadedReportName = '';

  if (uploadPhotosAndReport) {
    const [settings, plants, diagnoses, schedules, chat] = await Promise.all([
      getSettings(),
      getAllPlants(),
      getAllDiagnoses(),
      getAllSchedules(),
      getChatMessages()
    ]);

    // 2. Человекочитаемый Markdown-отчёт
    if (onProgress) onProgress('Сохраняем читаемый архив диагнозов, графиков и чата…');
    const mdText = buildReadableArchiveMarkdown({ settings, plants, diagnoses, schedules, chat });
    uploadedReportName = `Архив_Зелёный_Страж_${stamp}.md`;
    await uploadMultipartToDrive(token, {
      name: uploadedReportName,
      mimeType: 'text/markdown',
      parents: [folderId],
      blob: new Blob([mdText], { type: 'text/markdown;charset=utf-8' })
    });

    // 3. Отдельные JPEG-фото растений в подпапке «Фото_растений» (без дубликатов)
    const plantsById = new Map(plants.map((p) => [p.id, p]));
    const photoItems = [];

    for (const d of diagnoses) {
      if (!d.photoDataUrl || !d.photoDataUrl.startsWith('data:image/')) continue;
      const pName = sanitizeFileName(plantsById.get(d.plantId)?.name || d.plantName || 'Растение');
      const dt = new Date(d.createdAt).toISOString().slice(0, 10);
      const shortId = sanitizeFileName(String(d.id).slice(-6));
      photoItems.push({
        fileName: `${pName}_${dt}_${shortId}.jpg`,
        dataUrl: d.photoDataUrl
      });
    }

    for (const m of chat) {
      if (!m.imageDataUrl || !m.imageDataUrl.startsWith('data:image/')) continue;
      const dt = new Date(m.createdAt).toISOString().slice(0, 10);
      const shortId = sanitizeFileName(String(m.id).slice(-6));
      photoItems.push({
        fileName: `Чат_${dt}_${shortId}.jpg`,
        dataUrl: m.imageDataUrl
      });
    }

    if (photoItems.length > 0) {
      if (onProgress) onProgress(`Готовим подпапку «Фото_растений» (${photoItems.length} фото)…`);
      const photosFolderId = await findOrCreateSubfolder(token, folderId, 'Фото_растений');
      const existingNames = await listFileNamesInFolder(token, photosFolderId);

      for (let i = 0; i < photoItems.length; i++) {
        const item = photoItems[i];
        if (existingNames.has(item.fileName)) {
          skippedPhotosCount++;
          continue;
        }
        if (onProgress) {
          onProgress(`Загружаем фото (${i + 1}/${photoItems.length}): ${item.fileName}`);
        }
        const blob = dataUrlToBlob(item.dataUrl);
        await uploadMultipartToDrive(token, {
          name: item.fileName,
          mimeType: blob.type || 'image/jpeg',
          parents: [photosFolderId],
          blob
        });
        existingNames.add(item.fileName);
        uploadedPhotosCount++;
      }
    }
  }

  await saveSettings({ lastDriveBackupAt: new Date().toISOString() });

  return {
    jsonFileName: uploadedJson.name,
    reportFileName: uploadedReportName,
    uploadedPhotosCount,
    skippedPhotosCount
  };
}

/**
 * Возвращает список JSON-резервных копий из папки Google Диска (от новых к старым).
 */
export async function listDriveBackups({ clientId, loginHint = '', folderUrlOrId }) {
  const folderId = extractDriveId(folderUrlOrId);
  if (!folderId) {
    throw new Error('Не указана ссылка на папку резервных копий Google Диска.');
  }

  const token = await authorizeGoogle(clientId, { loginHint });
  const q = `'${folderId}' in parents and name contains 'zeleniy-strazh-backup-' and trashed = false`;
  const params = new URLSearchParams({
    q,
    orderBy: 'createdTime desc',
    fields: 'files(id,name,createdTime,size)',
    pageSize: '20'
  });

  const data = await driveJsonFetch(token, `/files?${params.toString()}`, {}, 'список резервных копий');
  return data?.files || [];
}

/**
 * Скачивает и парсит выбранный JSON-бэкап с Google Диска.
 */
export async function downloadDriveBackupJson({ clientId, loginHint = '', fileId }) {
  const token = await authorizeGoogle(clientId, { loginHint });
  const resp = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` }
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(translateDriveError(resp.status, text, 'скачивание резервной копии'));
  }
  return JSON.parse(text);
}
