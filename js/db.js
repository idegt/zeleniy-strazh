// Локальная база данных IndexedDB для автономной работы на телефоне

import { DB_NAME, DB_VERSION, DEFAULT_PLANTS, DEFAULT_SETTINGS } from './config.js';

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('plants')) {
        const plantStore = db.createObjectStore('plants', { keyPath: 'id' });
        plantStore.createIndex('name', 'name', { unique: false });
      }
      if (!db.objectStoreNames.contains('diagnoses')) {
        const diagStore = db.createObjectStore('diagnoses', { keyPath: 'id' });
        diagStore.createIndex('plantId', 'plantId', { unique: false });
        diagStore.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('schedules')) {
        const schedStore = db.createObjectStore('schedules', { keyPath: 'id' });
        schedStore.createIndex('monthKey', 'monthKey', { unique: false });
        schedStore.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains('chat')) {
        const chatStore = db.createObjectStore('chat', { keyPath: 'id' });
        chatStore.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

function txPromise(storeName, mode, callback) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    try {
      result = callback(store, tx);
    } catch (err) {
      reject(err);
      return;
    }

    if (result && typeof result.onsuccess !== 'undefined') {
      result.onsuccess = () => resolve(result.result);
      result.onerror = () => reject(result.error);
    } else {
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
    }
  }));
}

export function generateId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

// Инициализация стартовых данных при первом запуске
export async function initDatabase() {
  const existingSettings = await getSettingsRaw();
  if (!existingSettings) {
    await saveSettings(DEFAULT_SETTINGS);
  }

  const plants = await getAllPlants();
  if (plants.length === 0) {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('plants', 'readwrite');
      const store = tx.objectStore('plants');
      const now = Date.now();
      DEFAULT_PLANTS.forEach((p, idx) => {
        store.put({
          ...p,
          order: idx,
          createdAt: now + idx
        });
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

// ---- Настройки ----
async function getSettingsRaw() {
  return txPromise('settings', 'readonly', (store) => store.get('app-settings'));
}

export async function getSettings() {
  const saved = await getSettingsRaw();
  const merged = { ...DEFAULT_SETTINGS, ...(saved || {}), id: 'app-settings' };
  // Миграция со старой версии: встроенный план больше не хранится в публичном репозитории
  if (merged.floorPlanMode === 'embedded') {
    merged.floorPlanMode = 'gdrive';
  }
  return merged;
}

export async function saveSettings(partial) {
  const current = await getSettings();
  const merged = { ...current, ...partial, id: 'app-settings' };
  await txPromise('settings', 'readwrite', (store) => store.put(merged));
  return merged;
}

// ---- Растения ----
export async function getAllPlants() {
  const items = await txPromise('plants', 'readonly', (store) => store.getAll());
  return (items || []).sort((a, b) => (a.order ?? a.createdAt ?? 0) - (b.order ?? b.createdAt ?? 0));
}

export async function getPlant(id) {
  return txPromise('plants', 'readonly', (store) => store.get(id));
}

export async function savePlant(plant) {
  const existing = plant.id ? await getPlant(plant.id) : null;
  const plants = existing ? null : await getAllPlants();
  const record = {
    emoji: '🪴',
    latinName: '',
    locationNote: '',
    pinX: null,
    pinY: null,
    order: existing ? existing.order : (plants ? plants.length : 0),
    createdAt: existing ? existing.createdAt : Date.now(),
    ...existing,
    ...plant,
    id: plant.id || generateId('plant')
  };
  await txPromise('plants', 'readwrite', (store) => store.put(record));
  return record;
}

export async function deletePlant(plantId) {
  await txPromise('plants', 'readwrite', (store) => store.delete(plantId));
  // Также удалим связанные диагнозы
  const diags = await getDiagnosesByPlant(plantId);
  for (const d of diags) {
    await deleteDiagnosis(d.id);
  }
}

// ---- Диагнозы и история фото ----
export async function getAllDiagnoses() {
  const items = await txPromise('diagnoses', 'readonly', (store) => store.getAll());
  return (items || []).sort((a, b) => b.createdAt - a.createdAt);
}

export async function getDiagnosesByPlant(plantId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('diagnoses', 'readonly');
    const index = tx.objectStore('diagnoses').index('plantId');
    const req = index.getAll(IDBKeyRange.only(plantId));
    req.onsuccess = () => {
      const list = (req.result || []).sort((a, b) => b.createdAt - a.createdAt);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function addDiagnosis(diagnosis) {
  const record = {
    id: diagnosis.id || generateId('diag'),
    createdAt: diagnosis.createdAt || Date.now(),
    ...diagnosis
  };
  await txPromise('diagnoses', 'readwrite', (store) => store.put(record));
  return record;
}

export async function deleteDiagnosis(id) {
  return txPromise('diagnoses', 'readwrite', (store) => store.delete(id));
}

// ---- Графики ухода ----
export async function getAllSchedules() {
  const items = await txPromise('schedules', 'readonly', (store) => store.getAll());
  return (items || []).sort((a, b) => b.createdAt - a.createdAt);
}

export async function getSchedule(id) {
  return txPromise('schedules', 'readonly', (store) => store.get(id));
}

export async function saveSchedule(schedule) {
  const record = {
    id: schedule.id || generateId('sched'),
    createdAt: schedule.createdAt || Date.now(),
    ...schedule
  };
  await txPromise('schedules', 'readwrite', (store) => store.put(record));
  return record;
}

export async function deleteSchedule(id) {
  return txPromise('schedules', 'readwrite', (store) => store.delete(id));
}

// Все ранее экспортированные или синхронизированные события (для локальной проверки дубликатов)
export async function getKnownSyncedEventKeys(excludeScheduleId = null) {
  const schedules = await getAllSchedules();
  const keys = new Set();
  for (const s of schedules) {
    if (excludeScheduleId && s.id === excludeScheduleId) continue;
    for (const ev of (s.events || [])) {
      if (ev.syncedToGoogle || ev.exportedIcs) {
        keys.add(normalizeEventKey(ev.date, ev.title));
      }
    }
  }
  return keys;
}

export function normalizeEventKey(dateStr, title) {
  const normTitle = String(title || '')
    .toLowerCase()
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return `${String(dateStr || '').trim()}|${normTitle}`;
}

// ---- Чат ----
export async function getChatMessages() {
  const items = await txPromise('chat', 'readonly', (store) => store.getAll());
  return (items || []).sort((a, b) => a.createdAt - b.createdAt);
}

export async function addChatMessage(msg) {
  const record = {
    id: msg.id || generateId('msg'),
    createdAt: msg.createdAt || Date.now(),
    ...msg
  };
  await txPromise('chat', 'readwrite', (store) => store.put(record));
  return record;
}

export async function clearChatMessages() {
  return txPromise('chat', 'readwrite', (store) => store.clear());
}

// ---- Резервное копирование и восстановление JSON ----
export async function exportAllData({ includeSecrets = false } = {}) {
  const [settings, plants, diagnoses, schedules, chat] = await Promise.all([
    getSettings(),
    getAllPlants(),
    getAllDiagnoses(),
    getAllSchedules(),
    getChatMessages()
  ]);

  // По умолчанию исключаем секретные ключи API и токен прокси из резервной копии
  const safeSettings = { ...settings };
  if (!includeSecrets) {
    safeSettings.apiKey = '';
    safeSettings.proxyToken = '';
  }

  return {
    app: 'GreenGuardian',
    exportedAt: new Date().toISOString(),
    version: DB_VERSION,
    secretsIncluded: Boolean(includeSecrets),
    data: {
      settings: safeSettings,
      plants,
      diagnoses,
      schedules,
      chat
    }
  };
}

export async function importAllData(payload) {
  if (!payload || payload.app !== 'GreenGuardian' || !payload.data) {
    throw new Error('Неверный формат файла резервной копии «Зелёного Стража».');
  }

  // Сохраняем текущие локальные секреты устройства, если в бэкапе их нет
  const currentSettings = await getSettings();
  const db = await openDB();
  const stores = ['settings', 'plants', 'diagnoses', 'schedules', 'chat'];

  await new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    for (const storeName of stores) {
      const store = tx.objectStore(storeName);
      store.clear();
      const value = payload.data[storeName];
      if (storeName === 'settings' && value && typeof value === 'object') {
        const mergedSettings = {
          ...DEFAULT_SETTINGS,
          ...value,
          apiKey: value.apiKey || currentSettings.apiKey || '',
          proxyToken: value.proxyToken || currentSettings.proxyToken || '',
          id: 'app-settings'
        };
        if (mergedSettings.floorPlanMode === 'embedded') {
          mergedSettings.floorPlanMode = 'gdrive';
        }
        store.put(mergedSettings);
      } else if (Array.isArray(value)) {
        for (const item of value) {
          store.put(item);
        }
      }
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// Оценка объёма хранилища
export async function getStorageStats() {
  const [plants, diagnoses, schedules, chat] = await Promise.all([
    getAllPlants(),
    getAllDiagnoses(),
    getAllSchedules(),
    getChatMessages()
  ]);
  let estimate = null;
  if (navigator.storage && navigator.storage.estimate) {
    try {
      estimate = await navigator.storage.estimate();
    } catch {
      estimate = null;
    }
  }
  return {
    plantsCount: plants.length,
    diagnosesCount: diagnoses.length,
    schedulesCount: schedules.length,
    chatCount: chat.length,
    usageBytes: estimate?.usage || null,
    quotaBytes: estimate?.quota || null
  };
}
