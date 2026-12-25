/**
 * @fileoverview Category catalog, custom category persistence,
 * and local zero-network URL category suggestion helper.
 */

export const CUSTOM_CATEGORIES_KEY = 'drawerCustomCategories';
export const MAX_CATEGORY_LENGTH = 40;
export const MAX_CUSTOM_CATEGORIES = 30;

export const DEFAULT_CATEGORIES = Object.freeze([
  { name: '개발', icon: '💻' },
  { name: '업무', icon: '💼' },
  { name: 'AI · 도구', icon: '✨' },
  { name: '학습 · 자료', icon: '📚' },
  { name: '영상 · 미디어', icon: '🎬' },
  { name: '쇼핑 · 생활', icon: '🛍' },
  { name: '읽을거리', icon: '📰' },
  { name: '기타', icon: '📌' },
]);

const DEFAULT_ICON_MAP = new Map(DEFAULT_CATEGORIES.map(c => [c.name, c.icon]));

/**
 * Sanitizes a category name (trimmed, single-line, <= 40 chars).
 *
 * @param {unknown} value
 * @returns {string}
 */
export function cleanCategoryName(value) {
  if (value === null || value === undefined) return '';
  const cleaned = String(value).replace(/[\r\n\t]+/g, ' ').trim();
  if (cleaned.length > MAX_CATEGORY_LENGTH) {
    throw new Error(`카테고리 이름은 ${MAX_CATEGORY_LENGTH}자 이하로 입력하세요.`);
  }
  return cleaned;
}

/**
 * Returns the display icon for a category name.
 *
 * @param {string} name
 * @returns {string}
 */
export function categoryIcon(name) {
  return DEFAULT_ICON_MAP.get(name) || '🏷';
}

/**
 * Combines built-in categories with sanitized user custom categories.
 *
 * @param {Array<string>} [custom]
 * @returns {Array<{ name: string, icon: string, custom: boolean }>}
 */
export function allCategories(custom = []) {
  const seen = new Set();
  const list = [];
  for (const item of DEFAULT_CATEGORIES) {
    seen.add(item.name);
    list.push({ ...item, custom: false });
  }
  for (const raw of Array.isArray(custom) ? custom : []) {
    let name = '';
    try { name = cleanCategoryName(raw); } catch { continue; }
    if (!name || seen.has(name)) continue;
    seen.add(name);
    list.push({ name, icon: '🏷', custom: true });
    if (list.length >= DEFAULT_CATEGORIES.length + MAX_CUSTOM_CATEGORIES) break;
  }
  return list;
}

/**
 * Suggests a category locally from URL hostname/path without any network calls.
 *
 * @param {string} url
 * @param {string} [title]
 * @returns {string}
 */
export function suggestCategory(url, title = '') {
  let host = '';
  let path = '';
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase();
    path = parsed.pathname.toLowerCase();
  } catch {
    return '';
  }
  const combined = `${host} ${path} ${String(title || '').toLowerCase()}`;
  if (/(?:github\.com|gitlab\.com|stackoverflow\.com|developer\.mozilla\.org|npmjs\.com|pypi\.org|velog\.io|tistory\.com\/.*(?:dev|code)|leetcode\.com|baekjoon)/.test(combined)) return '개발';
  if (/(?:chatgpt\.com|openai\.com|claude\.ai|gemini\.google\.com|perplexity\.ai|huggingface\.co|midjourney\.com|cursor\.com)/.test(combined)) return 'AI · 도구';
  if (/(?:youtube\.com|youtu\.be|vimeo\.com|twitch\.tv|chzzk\.naver\.com|netflix\.com|disneyplus\.com|spotify\.com)/.test(combined)) return '영상 · 미디어';
  if (/(?:notion\.so|docs\.google\.com|sheets\.google\.com|figma\.com|slack\.com|jira|linear\.app|trello\.com|miro\.com)/.test(combined)) return '업무';
  if (/(?:coupang\.com|amazon\.|gmarket\.|11st\.|smartstore\.naver\.com|musinsa\.com|oliveyoung|danawa\.com)/.test(combined)) return '쇼핑 · 생활';
  if (/(?:wikipedia\.org|arxiv\.org|coursera\.org|udemy\.com|inflearn\.com|kaggle\.com|khanacademy\.org|codeit)/.test(combined)) return '학습 · 자료';
  if (/(?:news\.|medium\.com|substack\.com|brunch\.co\.kr|ycombinator\.com|bbc\.|nytimes\.)/.test(combined)) return '읽을거리';
  return '';
}

/**
 * Reads saved custom category names from `chrome.storage.local`.
 *
 * @returns {Promise<Array<string>>}
 */
export async function readCustomCategories() {
  const storage = globalThis.chrome?.storage?.local;
  if (!storage) return [];
  try {
    const res = await storage.get(CUSTOM_CATEGORIES_KEY);
    return Array.isArray(res?.[CUSTOM_CATEGORIES_KEY]) ? res[CUSTOM_CATEGORIES_KEY] : [];
  } catch {
    return [];
  }
}

/**
 * Adds a custom category name and persists it to `chrome.storage.local`.
 *
 * @param {string} name
 * @returns {Promise<Array<string>>}
 */
export async function addCustomCategory(name) {
  const clean = cleanCategoryName(name);
  if (!clean) throw new Error('카테고리 이름을 입력하세요.');
  const existing = await readCustomCategories();
  const merged = allCategories([...existing, clean]).filter(c => c.custom).map(c => c.name);
  if (merged.length > MAX_CUSTOM_CATEGORIES) {
    throw new Error(`커스텀 카테고리는 최대 ${MAX_CUSTOM_CATEGORIES}개까지 만들 수 있습니다.`);
  }
  const storage = globalThis.chrome?.storage?.local;
  if (storage) await storage.set({ [CUSTOM_CATEGORIES_KEY]: merged });
  return merged;
}

/**
 * Removes a custom category name from `chrome.storage.local`.
 *
 * @param {string} name
 * @returns {Promise<Array<string>>}
 */
export async function removeCustomCategory(name) {
  const existing = await readCustomCategories();
  const next = existing.filter(item => item !== name);
  const storage = globalThis.chrome?.storage?.local;
  if (storage) await storage.set({ [CUSTOM_CATEGORIES_KEY]: next });
  return next;
}
