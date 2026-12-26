/**
 * @fileoverview Comprehensive full-state snapshot & non-destructive restore engine.
 *
 * Extends URL Drawer backups, cloud folder sync, and PC migration packages so
 * every user-visible data category is preserved cleanly without leaking secrets
 * or breaking backward compatibility with v1.x files:
 *  1. Links / Favorites / Bookmarks / Memos / Tags / Categories (in `records`)
 *  2. Tab Groups (in `records`)
 *  3. Folders — active (`records`) + Trash folders (`extras.trashedFolders`)
 *  4. Recovery snapshots — manual, auto, closed-window, active + Trash (`extras.recovery`)
 *  5. Trash items across all types
 *  6. Settings (`__settings`), Custom Categories (`drawerCustomCategories`), Season Theme (`drawerSeasonThemeMode`)
 *  7. Secret Folder (`drawerSecretVaultEnvelope` — kept doubly AES-256-GCM encrypted + autoLockMinutes)
 *  8. Closed Tab History (`최근 닫은 탭.txt` + pending queue + recent closed sessions)
 *  9. Offline Archive Library metadata summary (`extras.archiveManifest`; binaries synced via `archive-sync.js`)
 */

import {
  DRAWER_DEFAULTS,
  LIMITS,
  archiveOptions,
  bytes,
  canonical,
  cleanFolder,
  cleanGroup,
  cleanTab,
  fingerprint,
  openingSettings,
  safeText,
  uid,
  urlInfo,
  validOpenTarget,
  validTabBatch,
  validTabDelay,
} from './core.js';
import { CUSTOM_CATEGORIES_KEY, MAX_CUSTOM_CATEGORIES, allCategories, cleanCategoryName } from './categories.js';
import { menuSettings } from './context-menu.js';
import { validateVaultEnvelope } from './crypto-vault.js';
import { transaction } from './database.js';
import { SEASON_THEME_MODE_KEY, SEASON_THEME_STORAGE_KEY, resolveSeasonThemeMode } from './season-theme.js';
import { THEME_STORAGE_KEY, normalizeThemePrefs } from './theme.js';
import { LANGUAGE_STORAGE_KEY, normalizeLanguagePref } from './i18n.js';
import { SECRET_VAULT_KEY, SECRET_VAULT_LOCK_MINUTES_KEY } from './secret-vault.js';

export const RESTORED_CLOSED_URLS_KEY = 'drawerRestoredClosedUrls';
export const MAX_CLOSED_NOTE_URLS = 5000;

const RECOVERY_TYPES = new Set(['recovery.manual', 'recovery.auto', 'recovery.closed']);
const SETTING_BOOLEANS = ['automatic', 'startupPrompt', 'autoRestore'];
const OPTIONAL_BOOLEANS = ['autoStart', 'multipleDrawerTabs', 'preserveBookmarkFolders'];
const VALID_THEME_MODES = new Set(['auto', 'christmas', 'off']);
const VALID_LOCK_MINUTES = new Set([0, 5, 15, 30]);
const SECRET_FIELD_NAMES = new Set(['password', 'secret', 'master', 'masterPassword', 'passphrase', 'credentials', 'token']);

function stripSecretFields(value) {
  if (Array.isArray(value)) return value.map(stripSecretFields);
  if (!value || typeof value !== 'object') return value;
  const copy = {};
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_FIELD_NAMES.has(key)) continue;
    copy[key] = stripSecretFields(child);
  }
  return copy;
}

const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 100 && !id.startsWith('__');

function dedupeWebUrls(list, limit = MAX_CLOSED_NOTE_URLS) {
  const seen = new Set();
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const raw of list) {
    if (out.length >= limit) break;
    try {
      const normalized = urlInfo(raw).url;
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(normalized);
    } catch {
      /* HTTP(S)가 아닌 주소는 건너뜁니다. */
    }
  }
  return out;
}

/**
 * Validates and sanitizes an optional settings block for snapshots/migrations.
 *
 * @param {unknown} rawSettings
 */
export function validatePortableSettings(rawSettings) {
  if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
    throw new Error('백업된 설정 형식이 올바르지 않습니다.');
  }
  if (SETTING_BOOLEANS.some(key => typeof rawSettings[key] !== 'boolean')) {
    throw new Error('백업된 필수 설정 값이 올바르지 않습니다.');
  }
  if (OPTIONAL_BOOLEANS.some(key => Object.hasOwn(rawSettings, key) && typeof rawSettings[key] !== 'boolean')) {
    throw new Error('백업된 서랍 설정 값이 올바르지 않습니다.');
  }
  if (
    (Object.hasOwn(rawSettings, 'tabDelayMs') && !validTabDelay(rawSettings.tabDelayMs)) ||
    (Object.hasOwn(rawSettings, 'waitForTabLoad') && typeof rawSettings.waitForTabLoad !== 'boolean') ||
    (Object.hasOwn(rawSettings, 'openTarget') && !validOpenTarget(rawSettings.openTarget)) ||
    (Object.hasOwn(rawSettings, 'tabBatch') && !validTabBatch(rawSettings.tabBatch))
  ) {
    throw new Error('백업된 탭 열기 설정이 올바르지 않습니다.');
  }
  const settings = Object.fromEntries(SETTING_BOOLEANS.map(key => [key, rawSettings[key]]));
  for (const key of [...OPTIONAL_BOOLEANS, 'tabDelayMs', 'waitForTabLoad', 'openTarget', 'tabBatch']) {
    if (Object.hasOwn(rawSettings, key)) settings[key] = rawSettings[key];
  }
  if (Object.hasOwn(rawSettings, 'contextMenus')) {
    settings.contextMenus = menuSettings(rawSettings.contextMenus);
  }
  if (Object.hasOwn(rawSettings, 'backupInterval')) {
    if (!['off', 'daily', 'weekly'].includes(rawSettings.backupInterval)) {
      throw new Error('백업된 자동 백업 주기가 올바르지 않습니다.');
    }
    settings.backupInterval = rawSettings.backupInterval;
  }
  if (Object.hasOwn(rawSettings, 'duplicatePolicy')) {
    if (!['skip', 'keep', 'newer'].includes(rawSettings.duplicatePolicy)) {
      throw new Error('백업된 중복 URL 정책이 올바르지 않습니다.');
    }
    settings.duplicatePolicy = rawSettings.duplicatePolicy;
  }
  if (Object.hasOwn(rawSettings, 'archiveOptions')) {
    if (rawSettings.archiveOptions === null) throw new Error('보관 옵션 형식이 올바르지 않습니다.');
    archiveOptions(null, rawSettings.archiveOptions);
    settings.archiveOptions = archiveOptions(null, rawSettings.archiveOptions);
  }
  return settings;
}

/**
 * Extracts portable settings from the stored `__settings` record.
 *
 * @param {Record<string, any> | undefined} storedSettings
 */
export function buildPortableSettings(storedSettings) {
  const settings = { ...DRAWER_DEFAULTS };
  for (const key of Object.keys(settings)) {
    if (typeof storedSettings?.[key] === 'boolean') settings[key] = storedSettings[key];
  }
  Object.assign(settings, openingSettings(storedSettings));
  settings.archiveOptions = archiveOptions(storedSettings?.archiveOptions);
  settings.contextMenus = menuSettings(storedSettings?.contextMenus);
  if (['off', 'daily', 'weekly'].includes(storedSettings?.backupInterval)) {
    settings.backupInterval = storedSettings.backupInterval;
  }
  if (['skip', 'keep', 'newer'].includes(storedSettings?.duplicatePolicy)) {
    settings.duplicatePolicy = storedSettings.duplicatePolicy;
  }
  return settings;
}

/**
 * Validates and normalizes an array of recovery snapshots (active or trashed).
 *
 * @param {unknown} rawList
 * @param {{ maxItems?: number }} [options]
 */
export async function validateRecoveryList(rawList, { maxItems = 32 } = {}) {
  if (!Array.isArray(rawList) || rawList.length > maxItems) {
    throw new Error('복구본 목록 형식이 올바르지 않습니다.');
  }
  const seen = new Set();
  const list = [];
  for (const record of rawList) {
    if (!record || !validId(record.id) || seen.has(record.id) || !RECOVERY_TYPES.has(record.type)) {
      throw new Error('복구본 ID 또는 종류가 올바르지 않습니다.');
    }
    seen.add(record.id);
    const clean = cleanGroup(record);
    const tabs = record.tabs.map(cleanTab);
    const hash = await fingerprint(tabs);
    if (hash !== record.hash) throw new Error('복구본의 탭 검증에 실패했습니다.');
    if (!Number.isSafeInteger(record.createdAt) || record.createdAt <= 0 || !Number.isSafeInteger(record.updatedAt) || record.updatedAt <= 0) {
      throw new Error('복구본의 저장 시간이 올바르지 않습니다.');
    }
    const deletedAt = record.deletedAt == null ? null : Number(record.deletedAt);
    if (deletedAt !== null && (!Number.isSafeInteger(deletedAt) || deletedAt <= 0)) {
      throw new Error('복구본의 삭제 시간이 올바르지 않습니다.');
    }
    const next = {
      ...clean,
      tabs,
      id: record.id,
      type: record.type,
      hash,
      windows: new Set(tabs.map(t => t.windowOrder)).size,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      deletedAt,
      rev: 1,
    };
    if (bytes(next) > LIMITS.recovery / 2) throw new Error('복구본 한 개는 1.5MB를 넘을 수 없습니다.');
    list.push(next);
  }
  return list;
}

/**
 * Validates and normalizes trashed folder records.
 *
 * @param {unknown} rawFolders
 */
export function validateTrashedFolders(rawFolders) {
  if (!Array.isArray(rawFolders) || rawFolders.length > 2000) {
    throw new Error('휴지통 폴더 목록 형식이 올바르지 않습니다.');
  }
  const seen = new Set();
  const out = [];
  for (const folder of rawFolders) {
    if (!folder || !validId(folder.id) || seen.has(folder.id)) {
      throw new Error('휴지통 폴더 ID가 올바르지 않습니다.');
    }
    seen.add(folder.id);
    const clean = cleanFolder(folder);
    const deletedAt = Number(folder.deletedAt);
    if (!Number.isSafeInteger(deletedAt) || deletedAt <= 0) {
      throw new Error('휴지통 폴더 삭제 시간이 올바르지 않습니다.');
    }
    const previousParentId = typeof folder.previousParentId === 'string' ? safeText(folder.previousParentId, 100, '이전 상위 폴더') : '';
    const previousItemIds = Array.isArray(folder.previousItemIds)
      ? folder.previousItemIds.filter(validId).slice(0, 5000)
      : [];
    out.push({
      ...clean,
      id: folder.id,
      type: 'folder',
      parentId: '',
      previousParentId,
      previousItemIds,
      createdAt: Number.isSafeInteger(folder.createdAt) && folder.createdAt > 0 ? folder.createdAt : deletedAt,
      updatedAt: Number.isSafeInteger(folder.updatedAt) && folder.updatedAt > 0 ? folder.updatedAt : deletedAt,
      deletedAt,
    });
  }
  return out;
}

/**
 * Validates an optional encrypted Secret Folder section.
 * Only already-encrypted AES-256-GCM envelopes with purpose `'secret-vault'` are accepted.
 *
 * @param {unknown} rawSecretVault
 */
export function validateSecretVaultSection(rawSecretVault) {
  if (rawSecretVault === null || rawSecretVault === undefined) return null;
  if (typeof rawSecretVault !== 'object' || Array.isArray(rawSecretVault)) {
    throw new Error('보안 폴더 백업 형식이 올바르지 않습니다.');
  }
  const envelope = validateVaultEnvelope(rawSecretVault.envelope);
  if (envelope.purpose !== 'secret-vault') {
    throw new Error('보안 폴더 전용 AES-256-GCM 암호화 볼트가 아닙니다.');
  }
  const rawMinutes = Number(rawSecretVault.autoLockMinutes);
  const autoLockMinutes = VALID_LOCK_MINUTES.has(rawMinutes) ? rawMinutes : 15;
  return { envelope, autoLockMinutes };
}

/**
 * Validates custom category list.
 *
 * @param {unknown} rawList
 */
export function validateCustomCategories(rawList) {
  if (!Array.isArray(rawList)) throw new Error('커스텀 카테고리 형식이 올바르지 않습니다.');
  const cleaned = [];
  for (const item of rawList) {
    const name = cleanCategoryName(item);
    if (name) cleaned.push(name);
  }
  return allCategories(cleaned).filter(c => c.custom).map(c => c.name).slice(0, MAX_CUSTOM_CATEGORIES);
}

/**
 * Validates optional closed-tab history section.
 *
 * @param {unknown} rawClosed
 */
export function validateClosedTabNoteSection(rawClosed) {
  if (rawClosed === null || rawClosed === undefined) return null;
  if (typeof rawClosed !== 'object' || Array.isArray(rawClosed)) {
    throw new Error('최근 닫은 탭 백업 형식이 올바르지 않습니다.');
  }
  const urls = dedupeWebUrls(rawClosed.urls, MAX_CLOSED_NOTE_URLS);
  const savedAt = Number.isSafeInteger(rawClosed.savedAt) && rawClosed.savedAt > 0 ? rawClosed.savedAt : 0;
  return {
    urls,
    savedAt,
    enabled: rawClosed.enabled === true,
  };
}

/**
 * Validates optional offline archive library manifest summary.
 *
 * @param {unknown} rawManifest
 */
export function validateArchiveManifest(rawManifest) {
  if (rawManifest === null || rawManifest === undefined) return null;
  if (typeof rawManifest !== 'object' || Array.isArray(rawManifest)) {
    throw new Error('오프라인 보관함 요약 형식이 올바르지 않습니다.');
  }
  const rawEntries = Array.isArray(rawManifest.entries) ? rawManifest.entries : [];
  if (rawEntries.length > 2000) throw new Error('오프라인 보관함 항목 수가 상한을 초과했습니다.');
  const entries = [];
  for (const entry of rawEntries) {
    if (!entry || typeof entry.id !== 'string' || !/^[a-f0-9-]{36}$/.test(entry.id)) continue;
    let url = '';
    try { url = urlInfo(entry.url).url; } catch { continue; }
    entries.push({
      id: entry.id,
      title: safeText(String(entry.title || ''), 200, '보관 제목'),
      url,
      createdAt: Number.isSafeInteger(entry.createdAt) && entry.createdAt > 0 ? entry.createdAt : 0,
      updatedAt: Number.isSafeInteger(entry.updatedAt) && entry.updatedAt > 0 ? entry.updatedAt : 0,
      deletedAt: Number.isSafeInteger(entry.deletedAt) && entry.deletedAt > 0 ? entry.deletedAt : 0,
      bytes: Number.isSafeInteger(entry.bytes) && entry.bytes >= 0 ? entry.bytes : 0,
    });
  }
  return {
    folderName: safeText(String(rawManifest.folderName || ''), 200, '보관 폴더 이름'),
    entryCount: entries.length,
    totalBytes: entries.reduce((sum, item) => sum + item.bytes, 0),
    hasPasswords: rawManifest.hasPasswords === true,
    entries,
  };
}

/**
 * Validates the complete optional `extras` extension payload carried inside
 * comprehensive backups, cloud sync snapshots, and PC migrations.
 *
 * @param {unknown} rawExtras
 */
export async function validateBackupExtras(rawExtras) {
  if (rawExtras === null || rawExtras === undefined) return null;
  if (typeof rawExtras !== 'object' || Array.isArray(rawExtras)) {
    throw new Error('확장 백업(extras) 형식이 올바르지 않습니다.');
  }
  if (rawExtras.version !== undefined && rawExtras.version !== 1) {
    throw new Error('지원하지 않는 확장 백업 버전입니다.');
  }
  const out = { version: 1 };
  if (Object.hasOwn(rawExtras, 'recovery') && rawExtras.recovery !== undefined) {
    out.recovery = await validateRecoveryList(rawExtras.recovery);
  }
  if (Object.hasOwn(rawExtras, 'trashedFolders') && rawExtras.trashedFolders !== undefined) {
    out.trashedFolders = validateTrashedFolders(rawExtras.trashedFolders);
  }
  if (Object.hasOwn(rawExtras, 'settings') && rawExtras.settings !== undefined && rawExtras.settings !== null) {
    out.settings = validatePortableSettings(rawExtras.settings);
  }
  if (Object.hasOwn(rawExtras, 'customCategories') && rawExtras.customCategories !== undefined) {
    out.customCategories = validateCustomCategories(rawExtras.customCategories);
  }
  if (Object.hasOwn(rawExtras, 'seasonThemeMode') && rawExtras.seasonThemeMode !== undefined && rawExtras.seasonThemeMode !== null) {
    if (!VALID_THEME_MODES.has(rawExtras.seasonThemeMode)) {
      throw new Error('백업된 시즌 테마 설정 값이 올바르지 않습니다.');
    }
    out.seasonThemeMode = rawExtras.seasonThemeMode;
  }
  if (Object.hasOwn(rawExtras, 'themePrefs') && rawExtras.themePrefs !== undefined && rawExtras.themePrefs !== null) {
    if (typeof rawExtras.themePrefs !== 'object' || Array.isArray(rawExtras.themePrefs)) {
      throw new Error('백업된 테마 설정 형식이 올바르지 않습니다.');
    }
    out.themePrefs = normalizeThemePrefs(rawExtras.themePrefs);
  }
  if (Object.hasOwn(rawExtras, 'languagePref') && rawExtras.languagePref !== undefined && rawExtras.languagePref !== null) {
    if (typeof rawExtras.languagePref !== 'string' || !['auto', 'ko', 'en'].includes(rawExtras.languagePref)) {
      throw new Error('백업된 언어 설정 값이 올바르지 않습니다.');
    }
    out.languagePref = normalizeLanguagePref(rawExtras.languagePref);
  }
  if (Object.hasOwn(rawExtras, 'secretVault') && rawExtras.secretVault !== undefined) {
    out.secretVault = validateSecretVaultSection(rawExtras.secretVault);
  }
  if (Object.hasOwn(rawExtras, 'closedTabNote') && rawExtras.closedTabNote !== undefined) {
    out.closedTabNote = validateClosedTabNoteSection(rawExtras.closedTabNote);
  }
  if (Object.hasOwn(rawExtras, 'archiveManifest') && rawExtras.archiveManifest !== undefined) {
    out.archiveManifest = validateArchiveManifest(rawExtras.archiveManifest);
  }
  return out;
}

/**
 * Summarizes validated `extras` into clean UI preview counts.
 *
 * @param {Record<string, any> | null | undefined} extras
 */
export function summarizeExtras(extras) {
  if (!extras) {
    return {
      recovery: 0,
      trashedRecovery: 0,
      trashedFolders: 0,
      hasSettings: false,
      customCategories: 0,
      hasSeasonTheme: false,
      hasSecretVault: false,
      closedUrls: 0,
      archiveEntries: 0,
    };
  }
  const recoveries = Array.isArray(extras.recovery) ? extras.recovery : [];
  return {
    recovery: recoveries.filter(r => !r.deletedAt).length,
    trashedRecovery: recoveries.filter(r => r.deletedAt).length,
    trashedFolders: Array.isArray(extras.trashedFolders) ? extras.trashedFolders.length : 0,
    hasSettings: Boolean(extras.settings),
    customCategories: Array.isArray(extras.customCategories) ? extras.customCategories.length : 0,
    hasSeasonTheme: Boolean(extras.seasonThemeMode || extras.themePrefs),
    hasThemePrefs: Boolean(extras.themePrefs),
    hasLanguagePref: Boolean(extras.languagePref),
    hasSecretVault: Boolean(extras.secretVault?.envelope),
    closedUrls: Array.isArray(extras.closedTabNote?.urls) ? extras.closedTabNote.urls.length : 0,
    archiveEntries: Number(extras.archiveManifest?.entryCount || 0),
  };
}

/**
 * Collects all extended user data from IndexedDB + `chrome.storage.local` + optional UI-supplied
 * file data (`closedNoteUrls`, `archiveManifest`) for comprehensive backup, sync, or migration.
 *
 * @param {object} [params]
 */
export async function collectFullExtras({
  allDbRecords = null,
  storage = null,
  closedNoteUrls = [],
  closedNotePending = [],
  closedNoteSavedAt = 0,
  closedNoteEnabled = false,
  recentSessionUrls = [],
  archiveManifest = null,
  includeRecovery = true,
  includeTrashedFolders = true,
  includeSettings = true,
  includeSecretVault = true,
  includeClosedTabs = true,
} = {}) {
  const dbRecords = allDbRecords || await transaction('readonly', db => db.all());
  const localStore = storage || globalThis.chrome?.storage?.local || null;
  const stored = localStore
    ? await localStore.get([
        CUSTOM_CATEGORIES_KEY,
        SEASON_THEME_MODE_KEY,
        SEASON_THEME_STORAGE_KEY,
        THEME_STORAGE_KEY,
        LANGUAGE_STORAGE_KEY,
        SECRET_VAULT_KEY,
        SECRET_VAULT_LOCK_MINUTES_KEY,
        RESTORED_CLOSED_URLS_KEY,
      ])
    : {};

  const extras = { version: 1 };

  if (includeRecovery) {
    extras.recovery = dbRecords
      .filter(r => RECOVERY_TYPES.has(r.type))
      .map(stripSecretFields);
  }

  if (includeTrashedFolders) {
    extras.trashedFolders = dbRecords
      .filter(r => r.type === 'folder' && r.deletedAt)
      .map(stripSecretFields);
  }

  if (includeSettings) {
    const storedSettings = dbRecords.find(r => r.id === '__settings')?.value;
    extras.settings = buildPortableSettings(storedSettings);
    const rawCats = Array.isArray(stored?.[CUSTOM_CATEGORIES_KEY]) ? stored[CUSTOM_CATEGORIES_KEY] : [];
    extras.customCategories = validateCustomCategories(rawCats);
    extras.seasonThemeMode = resolveSeasonThemeMode(stored);
    if (stored?.[THEME_STORAGE_KEY]) {
      extras.themePrefs = normalizeThemePrefs(stored[THEME_STORAGE_KEY]);
    }
    if (stored?.[LANGUAGE_STORAGE_KEY]) {
      extras.languagePref = normalizeLanguagePref(stored[LANGUAGE_STORAGE_KEY]);
    }
  }

  if (includeSecretVault && stored?.[SECRET_VAULT_KEY]) {
    try {
      const envelope = validateVaultEnvelope(stored[SECRET_VAULT_KEY]);
      if (envelope.purpose === 'secret-vault') {
        const mins = Number(stored?.[SECRET_VAULT_LOCK_MINUTES_KEY]);
        extras.secretVault = {
          envelope,
          autoLockMinutes: VALID_LOCK_MINUTES.has(mins) ? mins : 15,
        };
      }
    } catch {
      /* 손상된 보안 폴더 데이터는 백업에 포함하지 않습니다. */
    }
  }

  if (includeClosedTabs) {
    const restoredList = Array.isArray(stored?.[RESTORED_CLOSED_URLS_KEY]) ? stored[RESTORED_CLOSED_URLS_KEY] : [];
    const mergedUrls = dedupeWebUrls([
      ...closedNoteUrls,
      ...closedNotePending,
      ...recentSessionUrls,
      ...restoredList,
    ]);
    if (mergedUrls.length) {
      extras.closedTabNote = {
        urls: mergedUrls,
        savedAt: closedNoteSavedAt || Date.now(),
        enabled: closedNoteEnabled === true,
      };
    }
  }

  if (archiveManifest) {
    extras.archiveManifest = validateArchiveManifest(archiveManifest);
  }

  return validateBackupExtras(extras);
}

function secretEnvelopeSignature(envelope) {
  if (!envelope) return '';
  return `${envelope.salt}|${envelope.iv}|${envelope.ciphertext}`;
}

function recoverySignature(r) {
  return canonical({
    type: r.type,
    title: r.title,
    note: r.note || '',
    hash: r.hash,
    createdAt: r.createdAt,
    deletedAt: Number(r.deletedAt) || null,
  });
}

function trashedFolderSignature(f) {
  return canonical({
    title: f.title,
    previousParentId: f.previousParentId || '',
    deletedAt: Number(f.deletedAt) || 0,
  });
}

/**
 * Previews or applies comprehensive `extras` non-destructively into IndexedDB & `chrome.storage.local`.
 *
 * @param {Record<string, any> | null | undefined} rawExtras
 * @param {object} [options]
 */
export async function importFullExtras(rawExtras, {
  apply = false,
  restoreSettings = true,
  restoreSecretVault = true,
  overwriteSecretVault = false,
  restoreClosedTabs = true,
  storage = null,
} = {}) {
  const extras = await validateBackupExtras(rawExtras);
  if (!extras) {
    return {
      present: false,
      summary: summarizeExtras(null),
      recoveryAdded: 0,
      recoverySkipped: 0,
      recoveryLimitSkipped: 0,
      trashedFoldersAdded: 0,
      trashedFoldersSkipped: 0,
      customCategoriesAdded: 0,
      settingsApplied: false,
      seasonThemeApplied: false,
      secretVaultStatus: 'none',
      secretVaultApplied: false,
      closedUrlsAdded: 0,
      closedUrls: [],
      deltaBytes: 0,
    };
  }

  const localStore = storage || globalThis.chrome?.storage?.local || null;
  const stored = localStore
    ? await localStore.get([
        CUSTOM_CATEGORIES_KEY,
        SECRET_VAULT_KEY,
        RESTORED_CLOSED_URLS_KEY,
      ])
    : {};

  // 1. Inspect Secret Folder conflict status
  let secretVaultStatus = 'none';
  if (extras.secretVault?.envelope) {
    const currentEnvelope = stored?.[SECRET_VAULT_KEY];
    if (!currentEnvelope) {
      secretVaultStatus = 'restore';
    } else if (secretEnvelopeSignature(currentEnvelope) === secretEnvelopeSignature(extras.secretVault.envelope)) {
      secretVaultStatus = 'same';
    } else {
      secretVaultStatus = overwriteSecretVault ? 'overwrite' : 'conflict';
    }
  }

  // 2. Inspect Custom Categories additive merge
  const existingCats = Array.isArray(stored?.[CUSTOM_CATEGORIES_KEY]) ? stored[CUSTOM_CATEGORIES_KEY] : [];
  const existingCatSet = new Set(existingCats);
  const incomingCats = Array.isArray(extras.customCategories) ? extras.customCategories : [];
  const mergedCats = allCategories([...existingCats, ...incomingCats])
    .filter(c => c.custom)
    .map(c => c.name)
    .slice(0, MAX_CUSTOM_CATEGORIES);
  const customCategoriesAdded = mergedCats.filter(name => !existingCatSet.has(name)).length;

  // 3. Inspect Closed Tab URLs merge
  const existingClosed = Array.isArray(stored?.[RESTORED_CLOSED_URLS_KEY]) ? stored[RESTORED_CLOSED_URLS_KEY] : [];
  const existingClosedSet = new Set(existingClosed);
  const incomingClosed = Array.isArray(extras.closedTabNote?.urls) ? extras.closedTabNote.urls : [];
  const mergedClosed = dedupeWebUrls([...existingClosed, ...incomingClosed], MAX_CLOSED_NOTE_URLS);
  const closedUrlsAdded = mergedClosed.filter(url => !existingClosedSet.has(url)).length;

  // 4. Plan IndexedDB additions (recovery + trashedFolders + optional settings)
  const dbOutcome = await transaction(apply ? 'readwrite' : 'readonly', async db => {
    const existing = await db.all();
    const usedIds = new Set(existing.map(r => r.id));

    // Recoveries (active + trashed)
    const existingRecoveries = existing.filter(r => RECOVERY_TYPES.has(r.type));
    const recSigs = new Set(existingRecoveries.map(recoverySignature));
    let activeRecBytes = existingRecoveries.filter(r => !r.deletedAt).reduce((s, r) => s + bytes(r), 0);
    const activeRecCounts = { 'recovery.manual': 0, 'recovery.auto': 0, 'recovery.closed': 0 };
    for (const r of existingRecoveries) {
      if (!r.deletedAt) activeRecCounts[r.type] = (activeRecCounts[r.type] || 0) + 1;
    }

    const recToAdd = [];
    let recoverySkipped = 0;
    let recoveryLimitSkipped = 0;
    for (const rec of extras.recovery || []) {
      const sig = recoverySignature(rec);
      if (recSigs.has(sig)) {
        recoverySkipped++;
        continue;
      }
      if (!rec.deletedAt) {
        const cap = rec.type === 'recovery.manual' ? 10 : 3;
        const size = bytes(rec);
        if ((activeRecCounts[rec.type] || 0) >= cap || activeRecBytes + size > LIMITS.recovery) {
          recoveryLimitSkipped++;
          continue;
        }
        activeRecCounts[rec.type] = (activeRecCounts[rec.type] || 0) + 1;
        activeRecBytes += size;
      }
      const next = structuredClone(rec);
      if (usedIds.has(next.id)) next.id = uid();
      usedIds.add(next.id);
      recSigs.add(sig);
      recToAdd.push(next);
    }

    // Trashed folders
    const existingTrashedFolders = existing.filter(r => r.type === 'folder' && r.deletedAt);
    const folderSigs = new Set(existingTrashedFolders.map(trashedFolderSignature));
    const foldersToAdd = [];
    let trashedFoldersSkipped = 0;
    for (const folder of extras.trashedFolders || []) {
      const sig = trashedFolderSignature(folder);
      if (usedIds.has(folder.id) || folderSigs.has(sig)) {
        trashedFoldersSkipped++;
        continue;
      }
      const next = structuredClone(folder);
      usedIds.add(next.id);
      folderSigs.add(sig);
      foldersToAdd.push(next);
    }

    // Settings
    const oldSettings = existing.find(r => r.id === '__settings');
    let nextSettings = null;
    let settingRecord = null;
    if (extras.settings) {
      nextSettings = {
        ...DRAWER_DEFAULTS,
        ...oldSettings?.value,
        ...openingSettings(oldSettings?.value),
        ...extras.settings,
        archiveOptions: archiveOptions(oldSettings?.value?.archiveOptions, extras.settings.archiveOptions),
      };
      settingRecord = { id: '__settings', type: 'settings', value: nextSettings, updatedAt: Date.now() };
    }

    const used = await db.meta('bytes', 0);
    const deltaBytes =
      recToAdd.reduce((s, r) => s + bytes(r), 0) +
      foldersToAdd.reduce((s, r) => s + bytes(r), 0) +
      (restoreSettings && settingRecord ? Math.max(0, bytes(settingRecord) - (oldSettings ? bytes(oldSettings) : 0)) : 0);

    if (used + deltaBytes > LIMITS.data) {
      throw new Error('확장 자료를 포함하면 저장 공간 24MB를 넘습니다. 기존 자료를 정리한 뒤 다시 시도하세요.');
    }

    if (apply) {
      for (const rec of recToAdd) await db.put(rec);
      for (const folder of foldersToAdd) await db.put(folder);
      if (restoreSettings && settingRecord) await db.put(settingRecord);
    }

    return {
      recoveryAdded: recToAdd.length,
      recoverySkipped,
      recoveryLimitSkipped,
      trashedFoldersAdded: foldersToAdd.length,
      trashedFoldersSkipped,
      settings: nextSettings,
      settingsApplied: Boolean(apply && restoreSettings && settingRecord),
      deltaBytes,
    };
  });

  // 5. Apply chrome.storage.local updates when apply === true
  let seasonThemeApplied = false;
  let secretVaultApplied = false;
  if (apply && localStore) {
    const writes = {};
    if (customCategoriesAdded > 0) {
      writes[CUSTOM_CATEGORIES_KEY] = mergedCats;
    }
    if (restoreSettings && extras.seasonThemeMode && VALID_THEME_MODES.has(extras.seasonThemeMode)) {
      writes[SEASON_THEME_MODE_KEY] = extras.seasonThemeMode;
      writes[SEASON_THEME_STORAGE_KEY] = extras.seasonThemeMode === 'off';
      seasonThemeApplied = true;
    }
    if (restoreSettings && extras.themePrefs) {
      writes[THEME_STORAGE_KEY] = normalizeThemePrefs(extras.themePrefs);
      seasonThemeApplied = true;
    }
    if (restoreSettings && extras.languagePref) {
      writes[LANGUAGE_STORAGE_KEY] = normalizeLanguagePref(extras.languagePref);
      seasonThemeApplied = true;
    }
    if (
      restoreSecretVault &&
      extras.secretVault?.envelope &&
      (secretVaultStatus === 'restore' || secretVaultStatus === 'overwrite')
    ) {
      writes[SECRET_VAULT_KEY] = extras.secretVault.envelope;
      writes[SECRET_VAULT_LOCK_MINUTES_KEY] = extras.secretVault.autoLockMinutes;
      secretVaultApplied = true;
    }
    if (restoreClosedTabs && incomingClosed.length) {
      writes[RESTORED_CLOSED_URLS_KEY] = mergedClosed;
    }
    if (Object.keys(writes).length) {
      await localStore.set(writes);
    }
  }

  return {
    present: true,
    summary: summarizeExtras(extras),
    ...dbOutcome,
    customCategoriesAdded,
    seasonThemeApplied,
    secretVaultStatus,
    secretVaultApplied,
    closedUrlsAdded: restoreClosedTabs ? closedUrlsAdded : 0,
    closedUrls: restoreClosedTabs ? incomingClosed : [],
  };
}
