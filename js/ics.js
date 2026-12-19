// Генератор стандартизированных файлов .ics (RFC 5545)
// Резервный автономный экспорт в любой календарь Android (Google Календарь, Samsung Calendar и др.)
// Параметры по правилу 7: 10:00–10:10 (10 минут), заголовок «<Тип> - <Растение>», напоминание за 5 минут

function escapeIcsText(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n/g, '\\n')
    .replace(/\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function foldIcsLine(line) {
  // RFC 5545 рекомендует переносить строки длиннее 75 символов
  const maxLen = 70;
  if (line.length <= maxLen) return line;
  const chunks = [];
  let pos = 0;
  while (pos < line.length) {
    const chunkLen = pos === 0 ? maxLen : maxLen - 1;
    chunks.push((pos === 0 ? '' : ' ') + line.slice(pos, pos + chunkLen));
    pos += chunkLen;
  }
  return chunks.join('\r\n');
}

function formatUtcStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    date.getUTCFullYear() +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    'T' +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z'
  );
}

function deterministicUid(dateStr, title) {
  const raw = `${dateStr}|${title.toLowerCase().trim()}`;
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `gg-${dateStr.replace(/-/g, '')}-${(hash >>> 0).toString(16)}@zeleniy-strazh.app`;
}

/**
 * Генерирует содержимое .ics файла для выбранных событий графика.
 */
export function buildIcsContent(events, { calendarName = 'Растения', timezone = 'Asia/Krasnoyarsk' } = {}) {
  const stamp = formatUtcStamp();
  const tz = timezone || 'Asia/Krasnoyarsk';

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Zeleniy Strazh//Plant Care PWA//RU',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    `X-WR-TIMEZONE:${escapeIcsText(tz)}`
  ];

  // Для Красноярска (UTC+7 без перехода на летнее время) добавляем стандартный блок VTIMEZONE
  if (tz === 'Asia/Krasnoyarsk') {
    lines.push(
      'BEGIN:VTIMEZONE',
      'TZID:Asia/Krasnoyarsk',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0700',
      'TZOFFSETTO:+0700',
      'TZNAME:+07',
      'END:STANDARD',
      'END:VTIMEZONE'
    );
  }

  for (const ev of events) {
    const ymd = String(ev.date || '').replace(/-/g, '');
    if (!/^\d{8}$/.test(ymd)) continue;

    const title = `${ev.type} - ${ev.plantName}`;
    const desc = [ev.description || '', 'Создано приложением «Зелёный Страж».']
      .filter(Boolean)
      .join('\n\n');

    lines.push(
      'BEGIN:VEVENT',
      `UID:${deterministicUid(ev.date, title)}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;TZID=${tz}:${ymd}T100000`,
      `DTEND;TZID=${tz}:${ymd}T101000`,
      `SUMMARY:${escapeIcsText(title)}`,
      `DESCRIPTION:${escapeIcsText(desc)}`,
      'STATUS:CONFIRMED',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT5M',
      `DESCRIPTION:${escapeIcsText(`Через 5 минут: ${title}`)}`,
      'END:VALARM',
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

/**
 * Скачивает .ics файл или предлагает поделиться им на Android (открыть в Календаре).
 */
export async function exportEventsToIcs(events, options = {}) {
  if (!events || events.length === 0) {
    throw new Error('Нет выбранных событий для экспорта в .ics.');
  }

  const content = buildIcsContent(events, options);
  const fileName = `zeleniy-strazh-${options.monthKey || 'schedule'}.ics`;
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });

  // Пробуем Web Share API с файлом (очень удобно на Android, если поддерживается)
  if (options.preferShare && navigator.canShare && typeof File !== 'undefined') {
    const file = new File([blob], fileName, { type: 'text/calendar' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          title: `График ухода: ${options.monthLabel || 'Растения'}`,
          text: `События для календаря «${options.calendarName || 'Растения'}»`,
          files: [file]
        });
        return { method: 'share', fileName };
      } catch (err) {
        if (err.name === 'AbortError') {
          return { method: 'cancelled', fileName };
        }
        // Переходим к обычному скачиванию
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);

  return { method: 'download', fileName };
}
