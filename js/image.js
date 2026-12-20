// Работа с изображениями: автосжатие фото с камеры и подготовка аннотированного плана квартиры

import { STOP_PREFIX } from './config.js';
import { downloadFloorPlanFromDrive, refreshFloorPlanFromDriveIfNeeded } from './drive.js';

/**
 * Сжимает File/Blob изображения на клиенте до заданной максимальной стороны (по умолчанию 1280px).
 * Возвращает { dataUrl, base64, mimeType, width, height, sizeKB }.
 */
export async function compressImageFile(file, maxDimension = 1280, quality = 0.82) {
  if (!file) throw new Error('Файл изображения не выбран.');

  let bitmap = null;
  try {
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(file);
    }
  } catch {
    bitmap = null;
  }

  let imgWidth;
  let imgHeight;
  let drawSource;

  if (bitmap) {
    imgWidth = bitmap.width;
    imgHeight = bitmap.height;
    drawSource = bitmap;
  } else {
    const dataUrl = await readBlobAsDataUrl(file);
    const img = await loadImage(dataUrl);
    imgWidth = img.naturalWidth || img.width;
    imgHeight = img.naturalHeight || img.height;
    drawSource = img;
  }

  if (!imgWidth || !imgHeight) {
    if (bitmap && bitmap.close) bitmap.close();
    throw new Error('Изображение повреждено или имеет нулевой размер.');
  }

  const scale = Math.min(1, maxDimension / Math.max(imgWidth, imgHeight));
  const targetW = Math.max(1, Math.round(imgWidth * scale));
  const targetH = Math.max(1, Math.round(imgHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(drawSource, 0, 0, targetW, targetH);

  if (bitmap && bitmap.close) bitmap.close();

  const mimeType = 'image/jpeg';
  const dataUrl = canvas.toDataURL(mimeType, quality);
  const base64 = dataUrl.split(',')[1];
  const sizeKB = Math.round((base64.length * 3) / 4 / 1024);

  return { dataUrl, base64, mimeType, width: targetW, height: targetH, sizeKB };
}

export function readBlobAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Не удалось прочитать файл изображения.'));
    reader.readAsDataURL(blob);
  });
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Не удалось декодировать изображение.'));
    img.src = src;
  });
}

export function dataUrlToInlinePart(dataUrl) {
  if (!dataUrl || !dataUrl.startsWith('data:')) {
    throw new Error('Некорректный формат изображения.');
  }
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    throw new Error('Не удалось извлечь base64 из изображения.');
  }
  return {
    inline_data: {
      mime_type: match[1],
      data: match[2]
    }
  };
}

/**
 * Загружает активный план квартиры (приватный Google Диск или локальный файл с телефона).
 * При нарушении доступности/читаемости бросает ошибку с обязательным префиксом правила 3.
 */
export async function getActiveFloorPlanDataUrl(settings) {
  if (settings.floorPlanMode === 'none') {
    throw new Error(`${STOP_PREFIX} план квартиры не выбран. Загрузите план с Google Диска или выберите файл с телефона в разделе «План и настройки».`);
  }

  if (settings.floorPlanMode === 'custom') {
    if (!settings.customFloorPlanDataUrl || !settings.customFloorPlanDataUrl.startsWith('data:image/')) {
      throw new Error(`${STOP_PREFIX} локальный файл плана квартиры повреждён или недоступен.`);
    }
    try {
      const img = await loadImage(settings.customFloorPlanDataUrl);
      if (img.naturalWidth < 100 || img.naturalHeight < 100) {
        throw new Error(`${STOP_PREFIX} изображение плана квартиры слишком мелкое и не читается визуально.`);
      }
      return settings.customFloorPlanDataUrl;
    } catch (err) {
      if (err.message.startsWith(STOP_PREFIX)) throw err;
      throw new Error(`${STOP_PREFIX} файл плана квартиры не читается визуально.`);
    }
  }

  // Режим 'gdrive': приватный файл на Google Диске с локальным кэшем и автопроверкой обновлений
  let dataUrl = settings.cachedFloorPlanDataUrl || '';

  if (dataUrl && dataUrl.startsWith('data:image/')) {
    // Если уже авторизованы в Google — тихо проверяем, не обновился ли файл на Диске
    const refreshed = await refreshFloorPlanFromDriveIfNeeded(settings);
    if (refreshed?.dataUrl) {
      dataUrl = refreshed.dataUrl;
    }
  } else {
    // Локального кэша ещё нет — пробуем скачать напрямую с Google Диска
    if (!(settings.googleClientId || '').trim()) {
      throw new Error(`${STOP_PREFIX} инструмент работы с Google Drive недоступен (не настроен Google OAuth Client ID в «Настройках» и план ещё не загружен на устройство).`);
    }
    const downloaded = await downloadFloorPlanFromDrive({
      clientId: settings.googleClientId,
      loginHint: settings.googleAccountEmail,
      fileUrlOrId: settings.driveFloorPlanUrl
    });
    dataUrl = downloaded.dataUrl;
  }

  try {
    const img = await loadImage(dataUrl);
    if (img.naturalWidth < 100 || img.naturalHeight < 100) {
      throw new Error(`${STOP_PREFIX} файл плана квартиры с Google Диска не читается визуально.`);
    }
    return dataUrl;
  } catch (err) {
    if (err.message.startsWith(STOP_PREFIX)) throw err;
    throw new Error(`${STOP_PREFIX} файл плана квартиры не читается визуально.`);
  }
}

/**
 * Подготавливает изображение плана квартиры для отправки в Gemini.
 * Если пользователь расставил метки растений на плане, рисует чёткие подписи и номера прямо поверх копии плана,
 * чтобы ИИ точно видел расположение каждого цветка относительно окон и компаса С/Ю.
 */
export async function buildFloorPlanForAI(settings, plants, highlightPlantId = null) {
  const baseDataUrl = await getActiveFloorPlanDataUrl(settings);
  const img = await loadImage(baseDataUrl);

  const maxSide = 1400;
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const pinnedPlants = (plants || []).filter(
    (p) => typeof p.pinX === 'number' && typeof p.pinY === 'number'
  );

  if (pinnedPlants.length > 0) {
    const radius = Math.max(12, Math.round(Math.min(w, h) * 0.017));
    const fontSize = Math.max(12, Math.round(radius * 0.95));

    plants.forEach((p, idx) => {
      if (typeof p.pinX !== 'number' || typeof p.pinY !== 'number') return;
      const cx = Math.round(p.pinX * w);
      const cy = Math.round(p.pinY * h);
      const isHighlighted = highlightPlantId && p.id === highlightPlantId;

      // Тень и круг метки
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, isHighlighted ? radius * 1.25 : radius, 0, Math.PI * 2);
      ctx.fillStyle = isHighlighted ? '#d97706' : '#15803d';
      ctx.fill();
      ctx.lineWidth = Math.max(2, Math.round(radius * 0.18));
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      // Номер внутри метки
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(idx + 1), cx, cy + 1);

      // Читаемая подпись названия рядом с меткой
      const label = `${idx + 1}. ${p.name}`;
      ctx.font = `600 ${Math.max(12, Math.round(fontSize * 0.95))}px system-ui, -apple-system, sans-serif`;
      const metrics = ctx.measureText(label);
      const padX = 6;
      const boxW = metrics.width + padX * 2;
      const boxH = fontSize + 8;
      let lx = cx + radius + 5;
      if (lx + boxW > w - 6) lx = cx - radius - 5 - boxW;
      let ly = cy - boxH / 2;
      ly = Math.max(4, Math.min(h - boxH - 4, ly));

      ctx.fillStyle = isHighlighted ? 'rgba(180, 83, 9, 0.92)' : 'rgba(20, 83, 45, 0.88)';
      ctx.fillRect(lx, ly, boxW, boxH);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx + padX, ly + boxH / 2 + 1);
      ctx.restore();
    });
  }

  const finalDataUrl = canvas.toDataURL('image/jpeg', 0.86);
  return {
    dataUrl: finalDataUrl,
    inlinePart: dataUrlToInlinePart(finalDataUrl),
    hasPins: pinnedPlants.length > 0
  };
}
