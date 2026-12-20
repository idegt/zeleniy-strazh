// Единая авторизация Google OAuth 2.0 (Google Identity Services) для Google Календаря и Google Диска
// Токен хранится только в оперативной памяти вкладки и очищается при закрытии приложения.

const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/drive'
].join(' ');

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';

let cachedToken = null;
let cachedTokenExpiry = 0;
let gisLoadPromise = null;

export function hasActiveGoogleToken() {
  return Boolean(cachedToken && Date.now() < cachedTokenExpiry - 30000);
}

export function getCachedGoogleToken() {
  return hasActiveGoogleToken() ? cachedToken : null;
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

export function validateGoogleClientId(clientId) {
  const trimmed = (clientId || '').trim();
  if (!trimmed) {
    throw new Error('Не указан Google OAuth Client ID. Укажите его во вкладке «План и настройки».');
  }
  if (trimmed.startsWith('GOCSPX-')) {
    throw new Error('Вы вставили Client Secret (GOCSPX-…) вместо Client ID. Скопируйте в Google Cloud именно «Client ID» (заканчивается на .apps.googleusercontent.com).');
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    throw new Error('В поле «Google OAuth Client ID» нужно вставить Client ID (…apps.googleusercontent.com), а не URL сайта.');
  }
  if (!trimmed.endsWith('.apps.googleusercontent.com')) {
    throw new Error('Неверный формат Google OAuth Client ID: он должен заканчиваться на «.apps.googleusercontent.com».');
  }
  return trimmed;
}

/**
 * Авторизация через Google OAuth в браузере (PWA) для доступа к Google Календарю и Google Диску.
 */
export async function authorizeGoogle(clientId, { forcePrompt = false, loginHint = '' } = {}) {
  const trimmed = validateGoogleClientId(clientId);

  if (!forcePrompt && hasActiveGoogleToken()) {
    return cachedToken;
  }

  await loadGisScript();

  if (!window.google?.accounts?.oauth2) {
    throw new Error('Google OAuth недоступен в этом браузере.');
  }

  const hint = (loginHint || '').trim();

  return new Promise((resolve, reject) => {
    const config = {
      client_id: trimmed,
      scope: GOOGLE_SCOPES,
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
    tokenClient.requestAccessToken({
      prompt: forcePrompt ? 'select_account consent' : (hint ? '' : 'select_account')
    });
  });
}
