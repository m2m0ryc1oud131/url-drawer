import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LANGUAGE_STORAGE_KEY,
  getLanguage,
  getLocale,
  normalizeLanguagePref,
  resolveLanguage,
  setLanguage,
  translateText,
} from '../src/i18n.js';
import { EXACT_EN, MENU_TITLES_EN } from '../src/i18n-en.js';
import { MENU_DEFAULTS } from '../src/context-menu.js';
import { summarizeExtras, validateBackupExtras } from '../src/full-snapshot.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(__dirname, '../src');
const HANGUL_RE = /[가-힣]/;

test('normalizeLanguagePref accepts auto/ko/en and falls back to auto', () => {
  assert.equal(normalizeLanguagePref('auto'), 'auto');
  assert.equal(normalizeLanguagePref('ko'), 'ko');
  assert.equal(normalizeLanguagePref('en'), 'en');
  assert.equal(normalizeLanguagePref('fr'), 'auto');
  assert.equal(normalizeLanguagePref(''), 'auto');
  assert.equal(normalizeLanguagePref(null), 'auto');
  assert.equal(normalizeLanguagePref(123), 'auto');
});

test('resolveLanguage respects explicit overrides and browser locale in auto mode', () => {
  assert.equal(resolveLanguage('ko', 'en-US'), 'ko');
  assert.equal(resolveLanguage('en', 'ko-KR'), 'en');
  assert.equal(resolveLanguage('auto', 'ko-KR'), 'ko');
  assert.equal(resolveLanguage('auto', 'ko'), 'ko');
  assert.equal(resolveLanguage('auto', ''), 'ko');
  assert.equal(resolveLanguage('auto', 'en-US'), 'en');
  assert.equal(resolveLanguage('auto', 'en-GB'), 'en');
  assert.equal(resolveLanguage('auto', 'ja-JP'), 'en');
});

test('setLanguage / getLanguage / getLocale switch runtime locale cleanly', () => {
  const prev = getLanguage();
  try {
    setLanguage('en');
    assert.equal(getLanguage(), 'en');
    assert.equal(getLocale(), 'en-US');
    setLanguage('ko');
    assert.equal(getLanguage(), 'ko');
    assert.equal(getLocale(), 'ko-KR');
  } finally {
    setLanguage(prev);
  }
});

test('translateText preserves Korean when ko and translates exact, dynamic, compound & multiline UI strings when en', () => {
  assert.equal(translateText('탭 묶음', 'ko'), '탭 묶음');
  assert.equal(translateText('탭 묶음', 'en'), 'Tab Groups');
  assert.equal(translateText('언어', 'en'), 'Language');
  assert.equal(translateText('현재 창 탭 저장', 'en'), 'Save Current Window');
  assert.equal(translateText('전체 창 복구본 저장', 'en'), 'Save All-Window Snapshot');
  assert.equal(translateText('URL 복사', 'en'), 'Copy URL');

  // Guard against over-broad regex collisions
  assert.equal(translateText('폴더 선택', 'en'), 'Choose Folder');
  assert.equal(translateText('다시 선택', 'en'), 'Choose Again');
  assert.equal(translateText('보관본 선택', 'en'), 'Select Archive');
  assert.equal(translateText('백업의 탭 바로 열기', 'en'), 'Open Tabs from Backup');
  assert.equal(
    translateText('이미 저장한 URL입니다. 기존 항목을 열어 확인하세요.', 'en'),
    'This URL is already saved. Open the existing entry to review it.'
  );

  // Dynamic patterns & compound segments
  assert.equal(translateText('선택한 탭 7개 열기 ↗', 'en'), 'Open 7 Selected Tabs ↗');
  assert.equal(translateText('현재 창 탭 12개를 새 탭 묶음으로 저장했습니다.', 'en'), 'Saved 12 current-window tabs as a new tab group.');
  assert.equal(translateText('7개 탭 · 12월 26일', 'en'), '7 tabs · Dec 26');
  assert.equal(translateText('URL 서랍 · 개인정보와 보관 안내', 'en'), 'URL Drawer · Privacy & Data Guide');
  assert.equal(translateText('  탭 묶음  ', 'en'), '  Tab Groups  ');

  // Multiline translation
  const multi = translateText('## 다시 볼 내용\n- [ ] 할 일', 'en');
  assert.equal(HANGUL_RE.test(multi), false, `Expected no Hangul in multiline translation, got: ${multi}`);
});

test('MENU_TITLES_EN covers every context menu default id in clean English', () => {
  for (const item of MENU_DEFAULTS) {
    assert.ok(Object.hasOwn(MENU_TITLES_EN, item.id), `Missing MENU_TITLES_EN entry for ${item.id}`);
    assert.equal(typeof MENU_TITLES_EN[item.id], 'string');
    assert.ok(MENU_TITLES_EN[item.id].length > 0);
    assert.equal(HANGUL_RE.test(MENU_TITLES_EN[item.id]), false);
  }
});

test('EXACT_EN contains no leftover Hangul in English values', () => {
  const leaks = Object.entries(EXACT_EN).filter(([, val]) => HANGUL_RE.test(val));
  assert.deepEqual(leaks, [], `Found Hangul in EXACT_EN values: ${JSON.stringify(leaks.slice(0, 5))}`);
});

test('HTML chrome pages (manager, popup, privacy, archive-viewer) translate to English without leftover Hangul', () => {
  const htmlFiles = ['manager.html', 'popup.html', 'privacy.html', 'archive-viewer.html'];
  const missing = [];
  for (const file of htmlFiles) {
    const html = fs.readFileSync(path.join(SRC_DIR, file), 'utf8');
    // Strip script/style blocks and check text nodes + placeholder/title/aria-label attributes
    const stripped = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
    for (const m of stripped.matchAll(/>([^<>]+)</g)) {
      const txt = m[1].replace(/\s+/g, ' ').trim();
      if (!txt || !HANGUL_RE.test(txt)) continue;
      const out = translateText(txt, 'en');
      if (HANGUL_RE.test(out)) missing.push({ file, kind: 'text', orig: txt, out });
    }
    for (const m of stripped.matchAll(/\b(?:placeholder|title|aria-label)="([^"]+)"/g)) {
      const val = m[1].replace(/&#10;/g, '\n').trim();
      if (!val || !HANGUL_RE.test(val)) continue;
      const out = translateText(val, 'en');
      if (HANGUL_RE.test(out)) missing.push({ file, kind: 'attr', orig: val, out });
    }
  }
  assert.deepEqual(missing, [], `Untranslated HTML chrome strings found: ${JSON.stringify(missing.slice(0, 10), null, 2)}`);
});

test('full-snapshot validates, summarizes, and preserves backward compatibility for languagePref', async () => {
  assert.equal(LANGUAGE_STORAGE_KEY, 'drawerLanguagePref');

  const validated = await validateBackupExtras({ version: 1, languagePref: 'en' });
  assert.equal(validated.languagePref, 'en');
  assert.equal(summarizeExtras(validated).hasLanguagePref, true);

  // Backward compatibility: older v1.x/v2.0.x/v2.1.x backups without languagePref remain valid
  const legacy = await validateBackupExtras({ version: 1, seasonThemeMode: 'auto' });
  assert.equal(legacy.languagePref, undefined);
  assert.equal(summarizeExtras(legacy).hasLanguagePref, false);

  // Invalid languagePref rejected
  await assert.rejects(
    () => validateBackupExtras({ version: 1, languagePref: 'zz' }),
    /언어 설정/
  );
});
