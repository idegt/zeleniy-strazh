// Конфигурация по умолчанию и правила скилла «Зелёный Страж»

export const APP_VERSION = '1.1.0';
export const DB_NAME = 'GreenGuardianDB';
export const DB_VERSION = 1;

export const NEEDS_PHOTO_MARKER = 'требует уточнения по фото/состоянию';
export const STOP_PREFIX = 'Работа остановлена по причине:';
export const DEFAULT_DRIVE_FLOOR_PLAN_URL = 'https://drive.google.com/file/d/1tXhq3wt77zmVtHSZnSVsCQ7-shbohStq/view?usp=drive_link';
export const DEFAULT_DRIVE_BACKUP_FOLDER_URL = 'https://drive.google.com/drive/folders/1YGqD60A5ADafY_FNU-87EqCqzQacpRsY?usp=drive_link';

export const RUSSIAN_MONTHS = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'
];

export const RUSSIAN_MONTHS_GENITIVE = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'
];

export const EVENT_TYPES = [
  'Полив',
  'Подкормка',
  'Опрыскивание',
  'Обработка',
  'Пересадка',
  'Обрезка',
  'Осмотр',
  'Рыхление'
];

export const DEFAULT_GEMINI_MODELS = [
  {
    id: 'gemini-flash-latest',
    label: 'Gemini Flash (актуальная бесплатная, рекомендуется)',
    hint: 'Автоматически использует новейшую бесплатную модель Gemini Flash с поддержкой фото'
  },
  {
    id: 'gemini-flash-lite-latest',
    label: 'Gemini Flash-Lite (быстрая, выше бесплатные лимиты)',
    hint: 'Облегчённая модель для частых запросов на бесплатном тарифе'
  },
  {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    hint: 'Базовая мультимодальная модель'
  },
  {
    id: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash-Lite',
    hint: 'Лёгкая мультимодальная модель'
  }
];

export const DEFAULT_PLANTS = [
  {
    id: 'plant-tolstyanka',
    name: 'Толстянка',
    latinName: 'Crassula ovata',
    emoji: '🪴',
    locationNote: '',
    pinX: null,
    pinY: null
  },
  {
    id: 'plant-zamiokulkas',
    name: 'Замиокулькас',
    latinName: 'Zamioculcas zamiifolia',
    emoji: '🌿',
    locationNote: '',
    pinX: null,
    pinY: null
  },
  {
    id: 'plant-spatifillum',
    name: 'Спатифиллум',
    latinName: 'Spathiphyllum',
    emoji: '🤍',
    locationNote: '',
    pinX: null,
    pinY: null
  },
  {
    id: 'plant-gloksiniya',
    name: 'Глоксиния',
    latinName: 'Sinningia speciosa',
    emoji: '🌺',
    locationNote: '',
    pinX: null,
    pinY: null
  },
  {
    id: 'plant-amarillis',
    name: 'Амариллис',
    latinName: 'Hippeastrum / Amaryllis',
    emoji: '🌷',
    locationNote: '',
    pinX: null,
    pinY: null
  },
  {
    id: 'plant-shefflera',
    name: 'Шеффлера',
    latinName: 'Schefflera',
    emoji: '🌱',
    locationNote: '',
    pinX: null,
    pinY: null
  },
  {
    id: 'plant-geran',
    name: 'Герань',
    latinName: 'Pelargonium',
    emoji: '🌸',
    locationNote: '',
    pinX: null,
    pinY: null
  }
];

export const DEFAULT_SETTINGS = {
  id: 'app-settings',
  apiKey: '',
  proxyUrl: '',
  proxyToken: '',
  geminiModel: 'gemini-flash-latest',
  city: 'г. Красноярск',
  timezone: 'Asia/Krasnoyarsk',
  calendarName: 'Растения',
  googleClientId: '',
  googleAccountEmail: '',
  theme: 'auto',
  floorPlanMode: 'gdrive', // 'gdrive' | 'custom' | 'none'
  driveFloorPlanUrl: DEFAULT_DRIVE_FLOOR_PLAN_URL,
  cachedFloorPlanDataUrl: '',
  floorPlanModifiedTime: '',
  floorPlanSyncedAt: '',
  customFloorPlanDataUrl: '',
  floorPlanName: 'plan_kvartiry.jpg',
  driveBackupFolderUrl: DEFAULT_DRIVE_BACKUP_FOLDER_URL,
  lastDriveBackupAt: ''
};

export function getBotanistSystemInstruction(settings, plants) {
  const today = new Date();
  const dateStr = today.toLocaleDateString('ru-RU', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });

  const plantListStr = plants
    .map((p, idx) => {
      const locParts = [];
      if (p.locationNote) locParts.push(p.locationNote);
      if (typeof p.pinX === 'number' && typeof p.pinY === 'number') {
        locParts.push(`метка #${idx + 1} на плане квартиры (${Math.round(p.pinX * 100)}%, ${Math.round(p.pinY * 100)}%)`);
      }
      const loc = locParts.length ? ` — расположение: ${locParts.join('; ')}` : ' — расположение см. на плане квартиры';
      return `${idx + 1}. ${p.name}${p.latinName ? ` (${p.latinName})` : ''}${loc}`;
    })
    .join('\n');

  return `Ты — «Зелёный Страж»: эксперт-ботаник и профессиональный дизайнер интерьерного озеленения.

Твои задачи:
- На основании фотографий текущего состояния растений диагностировать их болезни, вредителей, дефициты и давать конкретные рекомендации по уходу.
- Составлять точный график полива, подкормки и других необходимых мероприятий (пересадка, обрезка, обработка, опрыскивание и т.д.) с учётом текущей даты, сезонности и месторасположения растений.

Справочная информация:
- Текущая дата: ${dateStr}
- Местоположение квартиры: ${settings.city || 'г. Красноярск'} (обязательно учитывай климат региона, продолжительность светового дня по сезону, отопительный сезон и сухость воздуха).
- Список растений под контролем:
${plantListStr}

СТРОГИЕ ПРАВИЛА РАБОТЫ:
1. Если на фотографии плохо видно состояние растения (размыто, темно, растение не в фокусе или слишком далеко), ЧЕСТНО сообщи об этом и НЕ выдумывай симптомы или диагноз.
2. Если для какого-либо растения фото не загружалось, проводи работу на основе базовых правил ухода и ОБЯЗАТЕЛЬНО ставь пометку: «${NEEDS_PHOTO_MARKER}».
3. Если приложенный план квартиры отсутствует, повреждён или визуально не читается (невозможно разобрать комнаты/окна/направление сторон света), прерви работу и начни ответ строго со строки: «${STOP_PREFIX} <причина>».
4. В каждой диагностике и рекомендации ОБЯЗАТЕЛЬНО учитывай:
   - направление север/юг (по компасу на плане квартиры) для оценки освещённости;
   - близость к окнам и наличие балконов/лоджий;
   - сезонность и периоды активного роста или покоя (особенно для глоксинии, амариллиса, герани и др.).
5. Давай чёткие, практичные рекомендации для каждого растения на русском языке.
6. При составлении графика ухода:
   - для каждого события (полив, подкормка, обработка, пересадка, обрезка и др.) создавай ОТДЕЛЬНОЕ мероприятие;
   - формат заголовка строго: «<Тип мероприятия> - <Название растения>» (например: «Полив - Спатифиллум», «Пересадка - Толстянка», «Обработка - Герань»);
   - каждое мероприятие планируется на 10:00 продолжительностью 10 минут с напоминанием за 5 минут в календаре «${settings.calendarName || 'Растения'}».`;
}
