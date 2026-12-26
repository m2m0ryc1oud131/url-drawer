import { MENU_TITLES_EN } from './i18n-en.js';

// Portable preferences only: no script, URL or arbitrary command can be configured.
export const MENU_DEFAULTS = Object.freeze([
  Object.freeze({ id: 'archive', title: '현재 탭을 파일로 아카이빙…', enabled: true }),
  Object.freeze({ id: 'favorite', title: '즐겨찾기에 추가', enabled: true }),
  Object.freeze({ id: 'save', title: '일반 링크로 저장', enabled: true }),
  Object.freeze({ id: 'open', title: 'URL 서랍 열기', enabled: true })
]);
export function menuSettings(value) {
  if (value === undefined) return MENU_DEFAULTS.map(item => ({ ...item }));
  if (!Array.isArray(value) || value.length !== MENU_DEFAULTS.length) throw new Error('우클릭 메뉴 설정이 올바르지 않습니다.');
  const seen = new Set();
  return value.map(item => {
    if (!item || !MENU_DEFAULTS.some(entry => entry.id === item.id) || seen.has(item.id)
        || typeof item.enabled !== 'boolean' || typeof item.title !== 'string'
        || !item.title.trim() || item.title.trim().length > 60 || /[\u0000-\u001f\u007f%]/.test(item.title)) {
      throw new Error('메뉴 이름은 1~60자이며 제어 문자·% 기호와 중복 메뉴는 사용할 수 없습니다.');
    }
    seen.add(item.id);
    return { id: item.id, title: item.title.trim(), enabled: item.enabled };
  });
}
export const menuId = id => `url-drawer-${id}`;

export async function installContextMenus(config, lang = 'ko') {
  const entries = menuSettings(config).filter(item => item.enabled);
  const defaultsById = new Map(MENU_DEFAULTS.map(item => [item.id, item.title]));
  const isEn = lang === 'en';
  const prefix = isEn ? 'URL Drawer · ' : 'URL 서랍 · ';
  const invoke = fn => new Promise((resolve, reject) => fn(() => {
    const error = chrome.runtime.lastError;
    error ? reject(new Error(error.message)) : resolve();
  }));
  await invoke(done => chrome.contextMenus.removeAll(done));
  const contexts = ['page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio', 'action'];
  for (const item of entries) {
    const displayTitle = isEn && item.title === defaultsById.get(item.id) && MENU_TITLES_EN[item.id]
      ? MENU_TITLES_EN[item.id]
      : item.title;
    const properties = { id: menuId(item.id), title: `${prefix}${displayTitle}`, contexts,
      documentUrlPatterns: ['http://*/*', 'https://*/*'] };
    // Recent browsers may expose tab-strip menus. Older Chrome versions reject 'tab'.
    try { await invoke(done => chrome.contextMenus.create({ ...properties, contexts: [...contexts, 'tab'] }, done)); }
    catch (error) {
      if (!/tab|contexts|ContextType/i.test(error.message)) throw error;
      await invoke(done => chrome.contextMenus.create(properties, done));
    }
  }
}
