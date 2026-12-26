/**
 * @fileoverview Runtime Internationalization (i18n) engine for URL Drawer.
 * Supports instant, zero-reload live switching between Korean (`ko`) and
 * English (`en`), plus `'auto'` mode following the browser locale, with
 * cross-tab/popup storage sync, lossless restoration, and strict user-content
 * protection so saved titles, URLs, notes, tags, and folder names are never altered.
 */

import { EXACT_EN, PATTERN_EN } from './i18n-en.js';

export const LANGUAGE_STORAGE_KEY = 'drawerLanguagePref';

/** @typedef {'auto' | 'ko' | 'en'} LanguagePref */
/** @typedef {'ko' | 'en'} ActiveLanguage */

const VALID_PREFS = new Set(['auto', 'ko', 'en']);
const HANGUL_RE = /[가-힣]/;

/** @type {ActiveLanguage} */
let activeLanguage = 'ko';

/**
 * Normalizes a persisted or imported language preference safely.
 *
 * @param {unknown} raw
 * @returns {LanguagePref}
 */
export function normalizeLanguagePref(raw) {
  if (typeof raw === 'string' && VALID_PREFS.has(raw)) {
    return /** @type {LanguagePref} */ (raw);
  }
  return 'auto';
}

/**
 * Resolves the effective active language (`'ko' | 'en'`) from preference and browser locale.
 *
 * @param {LanguagePref} pref
 * @param {string} [browserLocale]
 * @returns {ActiveLanguage}
 */
export function resolveLanguage(pref, browserLocale = '') {
  const safe = normalizeLanguagePref(pref);
  if (safe === 'ko' || safe === 'en') return safe;
  const loc = String(browserLocale || '').trim().toLowerCase();
  if (!loc || loc.startsWith('ko')) return 'ko';
  return 'en';
}

/**
 * Returns the currently active runtime language (`'ko' | 'en'`).
 *
 * @returns {ActiveLanguage}
 */
export function getLanguage() {
  return activeLanguage;
}

/**
 * Returns the active BCP-47 locale string for date/number formatting.
 *
 * @returns {'ko-KR' | 'en-US'}
 */
export function getLocale() {
  return activeLanguage === 'en' ? 'en-US' : 'ko-KR';
}

/**
 * Sets the active runtime language directly (useful for tests or instant preview).
 *
 * @param {ActiveLanguage} lang
 */
export function setLanguage(lang) {
  activeLanguage = lang === 'en' ? 'en' : 'ko';
}

/**
 * Reads the persisted language preference from `chrome.storage.local`.
 *
 * @returns {Promise<LanguagePref>}
 */
export async function readLanguagePref() {
  const storage = globalThis.chrome?.storage?.local;
  if (!storage) return 'auto';
  try {
    const data = await storage.get(LANGUAGE_STORAGE_KEY);
    return normalizeLanguagePref(data?.[LANGUAGE_STORAGE_KEY]);
  } catch {
    return 'auto';
  }
}

/**
 * Persists the user's language preference to `chrome.storage.local`.
 *
 * @param {LanguagePref} pref
 * @returns {Promise<LanguagePref>}
 */
export async function writeLanguagePref(pref) {
  const safe = normalizeLanguagePref(pref);
  const storage = globalThis.chrome?.storage?.local;
  if (storage) {
    await storage.set({ [LANGUAGE_STORAGE_KEY]: safe });
  }
  return safe;
}

const MONTH_NAMES_EN = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function translateSingleSegment(core) {
  if (!core || !HANGUL_RE.test(core)) return core;

  // 1. Exact phrase dictionary lookup (O(1))
  if (Object.hasOwn(EXACT_EN, core)) return EXACT_EN[core];

  // 2. Ordered dynamic template / pattern rules
  let result = core;
  for (const [regex, replacement] of PATTERN_EN) {
    if (regex.test(result)) {
      result = result.replace(regex, replacement);
      if (!HANGUL_RE.test(result)) return result;
    }
  }

  // 3. Korean date/time tokens (e.g. "12월 26일", "오전 2:45")
  if (HANGUL_RE.test(result)) {
    result = result
      .replace(/(\d{1,2})월\s*(\d{1,2})일/g, (_, m, d) => `${MONTH_NAMES_EN[Number(m)] || m} ${d}`)
      .replace(/오전\s*(\d{1,2}:\d{2})/g, '$1 AM')
      .replace(/오후\s*(\d{1,2}:\d{2})/g, '$1 PM');
  }

  return result;
}

/**
 * Translates any UI string from Korean to English when `lang === 'en'`.
 * Preserves leading/trailing whitespace, multi-line structure, and ` · ` segments.
 *
 * @param {string} text
 * @param {ActiveLanguage} [lang]
 * @returns {string}
 */
export function translateText(text, lang = activeLanguage) {
  if (lang !== 'en' || typeof text !== 'string' || !text || !HANGUL_RE.test(text)) {
    return text;
  }

  // Direct exact check before stripping whitespace (handles intentional leading/trailing fragments)
  if (Object.hasOwn(EXACT_EN, text)) return EXACT_EN[text];

  const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  const lead = match ? match[1] : '';
  const core = match ? match[2] : text;
  const tail = match ? match[3] : '';
  if (!core) return text;

  // 1. Try whole core string first (exact + regex patterns)
  let out = translateSingleSegment(core);
  if (!HANGUL_RE.test(out)) return `${lead}${out}${tail}`;

  // 2. Multi-line strings: translate each line independently
  if (out.includes('\n')) {
    out = out.split('\n').map(line => translateText(line, 'en')).join('\n');
    if (!HANGUL_RE.test(out)) return `${lead}${out}${tail}`;
  }

  // 3. Compound ` · ` delimited status/meta segments
  if (out.includes(' · ')) {
    out = out.split(' · ').map(part => translateSingleSegment(part.trim())).join(' · ');
    if (!HANGUL_RE.test(out)) return `${lead}${out}${tail}`;
  }

  // 4. Compound ` / ` delimited segments
  if (out.includes(' / ')) {
    out = out.split(' / ').map(part => translateSingleSegment(part.trim())).join(' / ');
    if (!HANGUL_RE.test(out)) return `${lead}${out}${tail}`;
  }

  // 5. Try one final pattern sweep on the partially translated string
  out = translateSingleSegment(out);
  return `${lead}${out}${tail}`;
}

/**
 * Shorthand translator using the currently active runtime language.
 *
 * @param {string} text
 * @returns {string}
 */
export function t(text) {
  return translateText(text, activeLanguage);
}

/* --------------------------------------------------------------------------
   Lossless, User-Content-Safe Live DOM Translator
   -------------------------------------------------------------------------- */

const SKIP_ANCESTOR_SELECTOR = [
  'script',
  'style',
  'textarea',
  'code',
  'pre',
  '[data-no-i18n]',
  '[data-url-link]',
  '.group-note-preview',
  '.archive-entry-note',
  '.archive-source-url',
  '#library-location',
  '#offline-location',
  '#md-location',
].join(', ');

/**
 * Direct parents whose own text nodes hold user-authored titles/names (never translate
 * their direct text, while still allowing child UI badges like `.link-kind-badge` or
 * `.category-badge` to translate cleanly).
 */
const USER_TITLE_DIRECT_PARENT_SELECTOR = [
  '.record-title',
  '.popup-tab-title',
  '.archive-library-row > div:first-child > strong',
  '.recovery-card h3',
  '#folders [data-action=folder-view]',
  '.bookmark-folder-list button > span',
  '.snapshot-meta > strong',
  '.trash-extra-row > div:first-child > strong',
  '#current-page-label',
].join(', ');

const TRANSLATABLE_ATTRS = ['placeholder', 'title', 'aria-label'];

/** @type {WeakMap<Text, string>} */
const textOriginals = new WeakMap();
/** @type {WeakMap<Element, Record<string, string>>} */
const attrOriginals = new WeakMap();

let domTranslating = false;

function isUserContentTextNode(node) {
  const parent = node.parentElement;
  if (!parent) return true;
  if (parent.closest(SKIP_ANCESTOR_SELECTOR)) return true;
  if (parent.closest('.theme-live-preview, .lang-live-preview')) return false;
  if (parent.matches(USER_TITLE_DIRECT_PARENT_SELECTOR)) return true;
  if (parent.matches('.record-sub') && !HANGUL_RE.test(node.nodeValue || '')) return true;
  return false;
}

function applyTextNode(node, lang) {
  const current = node.nodeValue || '';
  if (!current.trim()) return;
  if (isUserContentTextNode(node)) return;

  if (lang === 'en') {
    if (!textOriginals.has(node)) {
      if (!HANGUL_RE.test(current)) return;
      textOriginals.set(node, current);
    } else if (HANGUL_RE.test(current)) {
      // Dynamic JS update wrote a fresh Korean string into the same text node
      textOriginals.set(node, current);
    }
    const source = textOriginals.get(node);
    const next = translateText(source, 'en');
    if (next !== current) node.nodeValue = next;
  } else if (textOriginals.has(node)) {
    const original = textOriginals.get(node);
    if (original !== current) node.nodeValue = original;
  }
}

function applyElementAttrs(el, lang) {
  if (!(el instanceof Element)) return;
  if (el.closest('[data-no-i18n], script, style')) return;

  for (const attr of TRANSLATABLE_ATTRS) {
    if (!el.hasAttribute(attr)) continue;
    const current = el.getAttribute(attr) || '';
    if (!current) continue;
    let map = attrOriginals.get(el);
    if (lang === 'en') {
      if (!map || !(attr in map) || HANGUL_RE.test(current)) {
        if (!HANGUL_RE.test(current)) continue;
        if (!map) {
          map = {};
          attrOriginals.set(el, map);
        }
        map[attr] = current;
      }
      const next = translateText(map[attr], 'en');
      if (next !== current) el.setAttribute(attr, next);
    } else if (map && attr in map) {
      if (map[attr] !== current) el.setAttribute(attr, map[attr]);
    }
  }
}

/**
 * Walks and translates (or restores to Korean) an entire DOM subtree cleanly.
 *
 * @param {Node} root
 * @param {ActiveLanguage} [lang]
 */
export function translateTree(root, lang = activeLanguage) {
  if (typeof document === 'undefined' || !root) return;
  const prev = domTranslating;
  domTranslating = true;
  try {
    if (root.nodeType === Node.TEXT_NODE) {
      applyTextNode(/** @type {Text} */ (root), lang);
      return;
    }
    if (root.nodeType === Node.ELEMENT_NODE) {
      applyElementAttrs(/** @type {Element} */ (root), lang);
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.nodeType === Node.TEXT_NODE) {
        applyTextNode(/** @type {Text} */ (node), lang);
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        applyElementAttrs(/** @type {Element} */ (node), lang);
      }
    }
  } finally {
    domTranslating = prev;
  }
}

let originalDocTitle = '';
let dialogsWrapped = false;

function syncDocumentTitle(lang) {
  if (typeof document === 'undefined') return;
  if (!originalDocTitle || HANGUL_RE.test(document.title)) {
    originalDocTitle = document.title;
  }
  document.documentElement.lang = lang;
  document.documentElement.dataset.lang = lang;
  const nextTitle = lang === 'en' ? translateText(originalDocTitle, 'en') : originalDocTitle;
  if (document.title !== nextTitle) document.title = nextTitle;
}

function wrapNativeDialogs() {
  if (dialogsWrapped || typeof window === 'undefined') return;
  dialogsWrapped = true;
  const nativeConfirm = window.confirm?.bind(window);
  const nativePrompt = window.prompt?.bind(window);
  if (nativeConfirm) {
    window.confirm = message => nativeConfirm(translateText(String(message ?? ''), activeLanguage));
  }
  if (nativePrompt) {
    window.prompt = (message, defaultValue) => {
      const msg = translateText(String(message ?? ''), activeLanguage);
      const def = defaultValue === undefined ? undefined : translateText(String(defaultValue), activeLanguage);
      return nativePrompt(msg, def);
    };
  }
}

/**
 * Installs live multi-language DOM translation, native dialog interception,
 * and cross-tab/popup storage synchronization on the current extension page.
 */
export function installI18n() {
  if (typeof document === 'undefined') return;
  if (document.documentElement.dataset.i18nInstalled === '1') return;
  document.documentElement.dataset.i18nInstalled = '1';

  wrapNativeDialogs();

  let pref = 'auto';
  const apply = () => {
    const nextLang = resolveLanguage(pref, globalThis.navigator?.language || 'ko');
    const changed = nextLang !== activeLanguage;
    activeLanguage = nextLang;
    syncDocumentTitle(activeLanguage);
    if (document.body) translateTree(document.body, activeLanguage);
    if (changed) {
      document.dispatchEvent(new CustomEvent('drawer-language-changed', { detail: { lang: activeLanguage, pref } }));
    }
  };

  // Observe dynamic UI mutations and translate on the fly when English is active
  const observer = new MutationObserver(mutations => {
    if (domTranslating || activeLanguage !== 'en') return;
    domTranslating = true;
    try {
      for (const m of mutations) {
        if (m.type === 'characterData' && m.target.nodeType === Node.TEXT_NODE) {
          applyTextNode(/** @type {Text} */ (m.target), 'en');
        } else if (m.type === 'attributes' && m.target.nodeType === Node.ELEMENT_NODE) {
          applyElementAttrs(/** @type {Element} */ (m.target), 'en');
        } else if (m.type === 'childList') {
          for (const added of m.addedNodes) {
            translateTree(added, 'en');
          }
        }
      }
    } finally {
      domTranslating = false;
    }
  });

  const startObserving = () => {
    if (!document.body) return;
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: TRANSLATABLE_ATTRS,
    });
  };
  startObserving();

  const reload = async () => {
    pref = await readLanguagePref();
    apply();
  };
  reload();

  const storage = globalThis.chrome?.storage;
  const onStorageChange = (changes, area) => {
    if (area !== 'local' || !Object.hasOwn(changes, LANGUAGE_STORAGE_KEY)) return;
    reload();
  };
  storage?.onChanged?.addListener(onStorageChange);

  window.addEventListener('pagehide', () => {
    observer.disconnect();
    storage?.onChanged?.removeListener(onStorageChange);
    delete document.documentElement.dataset.i18nInstalled;
  }, { once: true });
}
