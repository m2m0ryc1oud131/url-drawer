/**
 * @fileoverview Unified Theme Studio engine for URL Drawer.
 * Manages light/dark color scheme, 8 curated color presets, custom hex accents
 * with automatic WCAG contrast harmonization, typography scale, list density,
 * corner radius, ambient background effects, and Christmas seasonal sync.
 */

import {
  SEASON_THEME_MODE_KEY,
  SEASON_THEME_STORAGE_KEY,
  activeSeasonTheme,
  msUntilNextLocalDay,
  readSeasonThemeMode,
  syncSnowLayer,
} from './season-theme.js';

export const THEME_STORAGE_KEY = 'drawerThemePrefs';

/** @typedef {'system' | 'light' | 'dark'} ColorSchemePref */
/** @typedef {'emerald' | 'ocean' | 'indigo' | 'rose' | 'amber' | 'teal' | 'espresso' | 'mono'} ThemePresetId */
/** @typedef {'small' | 'medium' | 'large'} FontSizePref */
/** @typedef {'compact' | 'normal' | 'comfortable'} DensityPref */
/** @typedef {'sharp' | 'rounded' | 'pill'} RadiusPref */
/** @typedef {'none' | 'aurora' | 'dots' | 'grid' | 'snow'} AmbientEffectPref */

/**
 * @typedef {{
 *   colorScheme: ColorSchemePref,
 *   preset: ThemePresetId,
 *   customAccent: string,
 *   fontSize: FontSizePref,
 *   density: DensityPref,
 *   radius: RadiusPref,
 *   ambientEffect: AmbientEffectPref,
 * }} ThemePrefs
 */

/** @type {Readonly<ThemePrefs>} */
export const DEFAULT_THEME_PREFS = Object.freeze({
  colorScheme: 'system',
  preset: 'emerald',
  customAccent: '',
  fontSize: 'medium',
  density: 'normal',
  radius: 'rounded',
  ambientEffect: 'none',
});

/**
 * Eight curated, cohesive color presets with dedicated light & dark palettes.
 */
export const THEME_PRESETS = Object.freeze([
  {
    id: 'emerald',
    name: '포레스트 에메랄드',
    tagline: 'URL 서랍 시그니처 차분한 그린',
    lightPreview: ['#ffffff', '#f5f8f7', '#116b55'],
    darkPreview: ['#1c2522', '#141b19', '#6ee0b8'],
  },
  {
    id: 'ocean',
    name: '오션 블루',
    tagline: '깨끗하고 시원한 워크스페이스 블루',
    lightPreview: ['#ffffff', '#f4f7fb', '#1a65d6'],
    darkPreview: ['#1a212d', '#121822', '#6ea8ff'],
  },
  {
    id: 'indigo',
    name: '리니어 인디고',
    tagline: '세련된 모던 개발자 퍼플·인디고',
    lightPreview: ['#ffffff', '#f6f6fb', '#5b4bdb'],
    darkPreview: ['#1f1e2e', '#151421', '#a494ff'],
  },
  {
    id: 'rose',
    name: '블러쉬 로즈',
    tagline: '부드럽고 생기 있는 웜 로즈 핑크',
    lightPreview: ['#ffffff', '#fbf5f7', '#c83e64'],
    darkPreview: ['#271c21', '#1a1216', '#ff80a3'],
  },
  {
    id: 'amber',
    name: '웜 앰버',
    tagline: '따뜻하고 안정감 있는 호박색 포인트',
    lightPreview: ['#fffefb', '#faf6ef', '#b86214'],
    darkPreview: ['#26201a', '#191511', '#f2b15c'],
  },
  {
    id: 'teal',
    name: '아쿠아 틸',
    tagline: '청량하고 선명한 민트 사이안',
    lightPreview: ['#ffffff', '#f3f9fa', '#0d7a8a'],
    darkPreview: ['#182428', '#111a1d', '#58d2e2'],
  },
  {
    id: 'espresso',
    name: '코지 에스프레소',
    tagline: '눈이 편안한 따뜻한 종이·세피아 톤',
    lightPreview: ['#fffdf9', '#f7f2ea', '#7c4d2b'],
    darkPreview: ['#25201c', '#1a1613', '#dfa77a'],
  },
  {
    id: 'mono',
    name: '모노크롬 슬레이트',
    tagline: '군더더기 없는 무채색 극집중 모드',
    lightPreview: ['#ffffff', '#f5f6f8', '#262b33'],
    darkPreview: ['#202328', '#15171b', '#d4dbe6'],
  },
]);

export const QUICK_ACCENTS = Object.freeze([
  { hex: '#116b55', label: '에메랄드' },
  { hex: '#1a65d6', label: '코발트' },
  { hex: '#5b4bdb', label: '인디고' },
  { hex: '#8b46d6', label: '바이올렛' },
  { hex: '#c83e64', label: '로즈' },
  { hex: '#d4483b', label: '코랄 레드' },
  { hex: '#c46a16', label: '앰버' },
  { hex: '#0d7a8a', label: '틸' },
  { hex: '#7c4d2b', label: '에스프레소' },
  { hex: '#334155', label: '슬레이트' },
]);

const VALID_COLOR_SCHEMES = new Set(['system', 'light', 'dark']);
const VALID_PRESETS = new Set(THEME_PRESETS.map(p => p.id));
const VALID_FONT_SIZES = new Set(['small', 'medium', 'large']);
const VALID_DENSITIES = new Set(['compact', 'normal', 'comfortable']);
const VALID_RADII = new Set(['sharp', 'rounded', 'pill']);
const VALID_AMBIENTS = new Set(['none', 'aurora', 'dots', 'grid', 'snow']);

/**
 * Validates and normalizes a CSS hex color to lowercase `#rrggbb`.
 * Returns `''` when empty or invalid.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeHexColor(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return '';
  const short = /^#([0-9a-f]{3})$/.exec(trimmed);
  if (short) {
    const [r, g, b] = short[1];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  return '';
}

/**
 * Normalizes persisted or imported theme preferences safely against defaults.
 *
 * @param {unknown} raw
 * @returns {ThemePrefs}
 */
export function normalizeThemePrefs(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    colorScheme: VALID_COLOR_SCHEMES.has(src.colorScheme) ? src.colorScheme : DEFAULT_THEME_PREFS.colorScheme,
    preset: VALID_PRESETS.has(src.preset) ? src.preset : DEFAULT_THEME_PREFS.preset,
    customAccent: normalizeHexColor(src.customAccent),
    fontSize: VALID_FONT_SIZES.has(src.fontSize) ? src.fontSize : DEFAULT_THEME_PREFS.fontSize,
    density: VALID_DENSITIES.has(src.density) ? src.density : DEFAULT_THEME_PREFS.density,
    radius: VALID_RADII.has(src.radius) ? src.radius : DEFAULT_THEME_PREFS.radius,
    ambientEffect: VALID_AMBIENTS.has(src.ambientEffect) ? src.ambientEffect : DEFAULT_THEME_PREFS.ambientEffect,
  };
}

/**
 * Resolves the effective `'light' | 'dark'` scheme from preference and OS state.
 *
 * @param {ColorSchemePref} prefScheme
 * @param {boolean} systemPrefersDark
 * @returns {'light' | 'dark'}
 */
export function resolveColorScheme(prefScheme, systemPrefersDark) {
  if (prefScheme === 'light' || prefScheme === 'dark') return prefScheme;
  return systemPrefersDark ? 'dark' : 'light';
}

function hexToRgb(hex) {
  const clean = normalizeHexColor(hex);
  if (!clean) return null;
  return {
    r: parseInt(clean.slice(1, 3), 16),
    g: parseInt(clean.slice(3, 5), 16),
    b: parseInt(clean.slice(5, 7), 16),
  };
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: s * 100, l: l * 100 };
}

function hslToHex(h, s, l) {
  const sn = Math.max(0, Math.min(100, s)) / 100;
  const ln = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  const hh = ((h % 360) + 360) % 360;
  if (hh < 60) [rn, gn, bn] = [c, x, 0];
  else if (hh < 120) [rn, gn, bn] = [x, c, 0];
  else if (hh < 180) [rn, gn, bn] = [0, c, x];
  else if (hh < 240) [rn, gn, bn] = [0, x, c];
  else if (hh < 300) [rn, gn, bn] = [x, 0, c];
  else [rn, gn, bn] = [c, 0, x];
  const toHex = n => Math.round((n + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(rn)}${toHex(gn)}${toHex(bn)}`;
}

function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const lin = v => {
    const n = v / 255;
    return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b);
}

/**
 * Derives WCAG-friendly accent, button, hover, focus, wash, and chart tokens
 * from any user-chosen hex color for either light or dark surfaces.
 *
 * @param {string} rawHex
 * @param {'light' | 'dark'} scheme
 * @returns {Record<string, string> | null}
 */
export function deriveCustomAccentVars(rawHex, scheme) {
  const hex = normalizeHexColor(rawHex);
  if (!hex) return null;
  const rgb = hexToRgb(hex);
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);

  if (scheme === 'dark') {
    const accent = hslToHex(h, Math.min(92, Math.max(s, 36)), Math.max(66, Math.min(82, l < 66 ? 72 : l)));
    const accentHover = hslToHex(h, Math.min(94, Math.max(s, 38)), Math.max(58, Math.min(76, 64)));
    const action = hslToHex(h, Math.min(85, Math.max(s, 28)), Math.max(38, Math.min(56, l < 38 ? 44 : l > 56 ? 48 : l)));
    const actionHover = hslToHex(h, Math.min(88, Math.max(s, 30)), Math.min(62, rgbToHsl(...Object.values(hexToRgb(action))).l + 6));
    const actionInk = relativeLuminance(action) > 0.42 ? '#121619' : '#ffffff';
    return {
      '--custom-accent': accent,
      '--custom-accent-hover': accentHover,
      '--custom-action': action,
      '--custom-action-hover': actionHover,
      '--custom-action-ink': actionInk,
      '--custom-tone-0': accent,
      '--custom-tone-1': hslToHex(h, Math.max(18, s * 0.65), 58),
      '--custom-tone-2': hslToHex(h, Math.max(12, s * 0.45), 46),
      '--custom-tone-3': hslToHex(h, Math.max(8, s * 0.3), 36),
    };
  }

  // Light mode: ensure links/accent text stay dark enough on white surfaces
  const accentL = Math.min(44, Math.max(24, l));
  const accent = hslToHex(h, s, accentL);
  const accentHover = hslToHex(h, Math.min(95, s + 4), Math.max(18, accentL - 7));
  const action = hex;
  const actionHover = hslToHex(h, Math.min(95, s + 4), Math.max(14, l - 8));
  const actionInk = relativeLuminance(action) > 0.42 ? '#141918' : '#ffffff';
  return {
    '--custom-accent': accent,
    '--custom-accent-hover': accentHover,
    '--custom-action': action,
    '--custom-action-hover': actionHover,
    '--custom-action-ink': actionInk,
    '--custom-tone-0': accent,
    '--custom-tone-1': hslToHex(h, Math.max(18, s * 0.7), Math.min(62, accentL + 16)),
    '--custom-tone-2': hslToHex(h, Math.max(14, s * 0.45), Math.min(76, accentL + 30)),
    '--custom-tone-3': hslToHex(h, Math.max(10, s * 0.3), 86),
  };
}

const CUSTOM_VAR_KEYS = [
  '--custom-accent',
  '--custom-accent-hover',
  '--custom-action',
  '--custom-action-hover',
  '--custom-action-ink',
  '--custom-tone-0',
  '--custom-tone-1',
  '--custom-tone-2',
  '--custom-tone-3',
];

/**
 * Reads persisted user theme preferences from `chrome.storage.local`.
 *
 * @returns {Promise<ThemePrefs>}
 */
export async function readThemePrefs() {
  const storage = globalThis.chrome?.storage?.local;
  if (!storage) return { ...DEFAULT_THEME_PREFS };
  try {
    const data = await storage.get(THEME_STORAGE_KEY);
    return normalizeThemePrefs(data?.[THEME_STORAGE_KEY]);
  } catch {
    return { ...DEFAULT_THEME_PREFS };
  }
}

/**
 * Merges and persists partial or full theme preferences to `chrome.storage.local`.
 *
 * @param {Partial<ThemePrefs>} patch
 * @returns {Promise<ThemePrefs>}
 */
export async function writeThemePrefs(patch) {
  const current = await readThemePrefs();
  const next = normalizeThemePrefs({ ...current, ...patch });
  const storage = globalThis.chrome?.storage?.local;
  if (storage) {
    await storage.set({ [THEME_STORAGE_KEY]: next });
  }
  return next;
}

/**
 * Resets user theme preferences back to clean defaults.
 *
 * @returns {Promise<ThemePrefs>}
 */
export async function resetThemePrefs() {
  const next = { ...DEFAULT_THEME_PREFS };
  const storage = globalThis.chrome?.storage?.local;
  if (storage) {
    await storage.set({ [THEME_STORAGE_KEY]: next });
  }
  return next;
}

/**
 * Applies theme preferences and seasonal state directly to `document.documentElement`.
 *
 * @param {ThemePrefs} prefs
 * @param {{ seasonTheme?: '' | 'christmas', systemPrefersDark?: boolean }} [options]
 */
export function applyThemeToDocument(prefs, { seasonTheme = '', systemPrefersDark = false } = {}) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const safe = normalizeThemePrefs(prefs);
  const scheme = resolveColorScheme(safe.colorScheme, systemPrefersDark);

  root.dataset.colorScheme = scheme;
  root.dataset.themePreset = safe.preset;
  root.dataset.fontSize = safe.fontSize;
  root.dataset.density = safe.density;
  root.dataset.radius = safe.radius;
  root.dataset.ambient = safe.ambientEffect;
  root.style.colorScheme = scheme;

  if (seasonTheme) root.dataset.season = seasonTheme;
  else delete root.dataset.season;

  const customVars = !seasonTheme && safe.customAccent
    ? deriveCustomAccentVars(safe.customAccent, scheme)
    : null;

  if (customVars) {
    root.dataset.customAccent = 'true';
    for (const [key, value] of Object.entries(customVars)) {
      root.style.setProperty(key, value);
    }
  } else {
    delete root.dataset.customAccent;
    for (const key of CUSTOM_VAR_KEYS) {
      root.style.removeProperty(key);
    }
  }

  syncSnowLayer(seasonTheme === 'christmas' || safe.ambientEffect === 'snow');
}

/**
 * Installs live theme + seasonal synchronization across all extension pages.
 * Automatically reacts to storage changes (multi-tab / popup sync),
 * OS dark mode changes, reduced motion changes, and local midnight transitions.
 */
export function installTheme() {
  if (typeof document === 'undefined') return;
  if (document.documentElement.dataset.themeInstalled === '1') return;
  document.documentElement.dataset.themeInstalled = '1';

  let prefs = { ...DEFAULT_THEME_PREFS };
  let seasonMode = 'auto';
  let midnightTimer;

  const darkQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');

  const apply = () => {
    const seasonTheme = activeSeasonTheme(new Date(), seasonMode);
    applyThemeToDocument(prefs, {
      seasonTheme,
      systemPrefersDark: Boolean(darkQuery?.matches),
    });
    clearTimeout(midnightTimer);
    midnightTimer = setTimeout(apply, msUntilNextLocalDay());
  };

  // Immediate synchronous pass using defaults + OS dark mode to avoid layout jump
  apply();

  const reload = async () => {
    const [nextPrefs, nextSeason] = await Promise.all([readThemePrefs(), readSeasonThemeMode()]);
    prefs = nextPrefs;
    seasonMode = nextSeason;
    apply();
  };
  reload();

  const storage = globalThis.chrome?.storage;
  const onStorageChange = (changes, area) => {
    if (area !== 'local') return;
    if (
      !Object.hasOwn(changes, THEME_STORAGE_KEY)
      && !Object.hasOwn(changes, SEASON_THEME_MODE_KEY)
      && !Object.hasOwn(changes, SEASON_THEME_STORAGE_KEY)
    ) return;
    reload();
  };
  storage?.onChanged?.addListener(onStorageChange);

  const onMediaChange = () => apply();
  darkQuery?.addEventListener?.('change', onMediaChange);
  motionQuery?.addEventListener?.('change', onMediaChange);

  window.addEventListener('pagehide', () => {
    clearTimeout(midnightTimer);
    storage?.onChanged?.removeListener(onStorageChange);
    darkQuery?.removeEventListener?.('change', onMediaChange);
    motionQuery?.removeEventListener?.('change', onMediaChange);
    delete document.documentElement.dataset.themeInstalled;
  }, { once: true });
}
