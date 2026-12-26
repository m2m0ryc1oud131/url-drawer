/**
 * @fileoverview Seasonal theme controller with local-date auto activation,
 * automatic restoration on Dec 26 00:00, and accessible snow overlay.
 */

export const SEASON_THEME_STORAGE_KEY = 'drawerSeasonThemeOff';
export const SEASON_THEME_MODE_KEY = 'drawerSeasonThemeMode';

/** @typedef {'auto' | 'christmas' | 'off'} SeasonThemeMode */

const VALID_MODES = new Set(['auto', 'christmas', 'off']);

/**
 * Normalizes persisted theme mode while preserving backward compatibility
 * with the boolean `drawerSeasonThemeOff` key introduced in 1.33.1.
 *
 * @param {Record<string, unknown> | null | undefined} stored
 * @returns {SeasonThemeMode}
 */
export function resolveSeasonThemeMode(stored) {
  const mode = stored?.[SEASON_THEME_MODE_KEY];
  if (typeof mode === 'string' && VALID_MODES.has(mode)) {
    return /** @type {SeasonThemeMode} */ (mode);
  }
  return stored?.[SEASON_THEME_STORAGE_KEY] ? 'off' : 'auto';
}

/**
 * Determines which seasonal theme should be active for a given local date.
 * In `'auto'` mode, `'christmas'` activates on Dec 24–25 and restores to `''`
 * automatically at Dec 26 00:00 local time.
 *
 * @param {Date | number | string} [now]
 * @param {boolean | SeasonThemeMode} [preference]
 * @returns {'' | 'christmas'}
 */
export function activeSeasonTheme(now = new Date(), preference = 'auto') {
  const mode = typeof preference === 'boolean' ? (preference ? 'off' : 'auto') : preference;
  if (mode === 'off') return '';
  if (mode === 'christmas') return 'christmas';

  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return '';
  return date.getMonth() === 11 && (date.getDate() === 24 || date.getDate() === 25) ? 'christmas' : '';
}

/**
 * Returns milliseconds remaining until the next local midnight (+1 s buffer)
 * so open extension pages automatically transition without manual reload.
 *
 * @param {Date | number | string} [now]
 * @returns {number}
 */
export function msUntilNextLocalDay(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 0, 0, 1, 0);
  return Math.max(1000, next.getTime() - date.getTime());
}

/**
 * Precomputed snow particles: [left%, sizePx, durationSec, delaySec, driftPx, glyph]
 * Mixing subtle bokeh particles with crisp snowflake glyphs gives depth without noise.
 */
const SNOW_PARTICLES = [
  [3, 12, 13, -2, 16, '❄'],
  [9, 5, 11, -6, -12, ''],
  [15, 10, 15, -9, 14, '✻'],
  [21, 6, 12, -3, -15, ''],
  [28, 13, 14, -8, 18, '❄'],
  [34, 4, 16, -11, -10, ''],
  [40, 10, 12, -4, 12, '✦'],
  [46, 6, 15, -7, -14, ''],
  [53, 12, 13, -1, 15, '❄'],
  [59, 5, 11, -5, -13, ''],
  [65, 10, 16, -10, 14, '✻'],
  [71, 6, 13, -3, -11, ''],
  [77, 13, 14, -7, 17, '❄'],
  [83, 5, 12, -4, -14, ''],
  [89, 10, 15, -9, 12, '✦'],
  [95, 6, 11, -2, -12, ''],
  [12, 5, 17, -13, 10, ''],
  [37, 9, 18, -14, -12, '✻'],
  [62, 5, 16, -12, 11, ''],
  [86, 11, 17, -15, -13, '❄'],
];

/**
 * Mounts or removes the decorative non-interactive snow overlay.
 * Automatically disabled when the user prefers reduced motion.
 *
 * @param {boolean} active
 */
export function syncSnowLayer(active) {
  const existing = document.querySelector('.season-snow');
  const reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  if (!active || reducedMotion) {
    existing?.remove();
    return;
  }
  if (existing) return;

  const layer = document.createElement('div');
  layer.className = 'season-snow';
  layer.setAttribute('aria-hidden', 'true');

  for (const [left, size, duration, delay, drift, glyph] of SNOW_PARTICLES) {
    const flake = document.createElement('i');
    flake.style.left = `${left}%`;
    flake.style.setProperty('--snow-dur', `${duration}s`);
    flake.style.setProperty('--snow-delay', `${delay}s`);
    flake.style.setProperty('--snow-drift', `${drift}px`);
    if (glyph) {
      flake.className = 'snow-glyph';
      flake.textContent = glyph;
      flake.style.fontSize = `${size}px`;
    } else {
      flake.className = 'snow-dot';
      flake.style.width = `${size}px`;
      flake.style.height = `${size}px`;
    }
    layer.append(flake);
  }
  document.body?.append(layer);
}

/**
 * Reads the persisted seasonal theme mode from `chrome.storage.local`.
 *
 * @returns {Promise<SeasonThemeMode>}
 */
export async function readSeasonThemeMode() {
  const storage = globalThis.chrome?.storage?.local;
  if (!storage) return 'auto';
  try {
    const data = await storage.get([SEASON_THEME_MODE_KEY, SEASON_THEME_STORAGE_KEY]);
    return resolveSeasonThemeMode(data);
  } catch {
    return 'auto';
  }
}

/**
 * Persists the user's seasonal theme mode preference.
 *
 * @param {SeasonThemeMode} mode
 */
export async function writeSeasonThemeMode(mode) {
  const safeMode = VALID_MODES.has(mode) ? mode : 'auto';
  const storage = globalThis.chrome?.storage?.local;
  if (!storage) return;
  await storage.set({
    [SEASON_THEME_MODE_KEY]: safeMode,
    [SEASON_THEME_STORAGE_KEY]: safeMode === 'off',
  });
}

/**
 * Initializes seasonal theme synchronization for the current extension page
 * and cleans up timers/listeners on `pagehide`.
 */
export function installSeasonTheme() {
  if (typeof document === 'undefined') return;
  /** @type {SeasonThemeMode} */
  let mode = 'auto';
  let midnightTimer;

  const apply = () => {
    const theme = activeSeasonTheme(new Date(), mode);
    if (theme) document.documentElement.dataset.season = theme;
    else delete document.documentElement.dataset.season;
    syncSnowLayer(theme === 'christmas');
    clearTimeout(midnightTimer);
    midnightTimer = setTimeout(apply, msUntilNextLocalDay());
  };

  apply();
  readSeasonThemeMode().then(saved => {
    mode = saved;
    apply();
  });

  const storage = globalThis.chrome?.storage;
  const onChange = (changes, area) => {
    if (area !== 'local') return;
    if (!Object.hasOwn(changes, SEASON_THEME_MODE_KEY) && !Object.hasOwn(changes, SEASON_THEME_STORAGE_KEY)) return;
    readSeasonThemeMode().then(saved => {
      mode = saved;
      apply();
    });
  };
  storage?.onChanged?.addListener(onChange);

  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const onMotionChange = () => apply();
  motionQuery?.addEventListener?.('change', onMotionChange);

  window.addEventListener('pagehide', () => {
    clearTimeout(midnightTimer);
    storage?.onChanged?.removeListener(onChange);
    motionQuery?.removeEventListener?.('change', onMotionChange);
  }, { once: true });
}
