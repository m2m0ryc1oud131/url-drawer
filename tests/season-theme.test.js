import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activeSeasonTheme,
  msUntilNextLocalDay,
  resolveSeasonThemeMode,
  SEASON_THEME_MODE_KEY,
  SEASON_THEME_STORAGE_KEY,
} from '../src/season-theme.js';

test('크리스마스 시즌 테마는 자동 모드에서 12월 24~25일에만 켜지고 26일에 자동 복구된다', () => {
  assert.equal(activeSeasonTheme(new Date(2026, 11, 23, 23, 59, 59), 'auto'), '');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 24, 0, 0, 0), 'auto'), 'christmas');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 24, 22, 35, 0), 'auto'), 'christmas');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 25, 23, 59, 59), 'auto'), 'christmas');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 26, 0, 0, 0), 'auto'), '');
  assert.equal(activeSeasonTheme(new Date(2027, 0, 1, 12, 0, 0), 'auto'), '');
});

test('미리보기(christmas)와 끄기(off) 모드 및 기존 boolean 하위 호환을 정확히 처리한다', () => {
  assert.equal(activeSeasonTheme(new Date(2026, 6, 15, 12, 0, 0), 'christmas'), 'christmas');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 25, 12, 0, 0), 'off'), '');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 25, 12, 0, 0), true), '');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 25, 12, 0, 0), false), 'christmas');
  assert.equal(activeSeasonTheme(new Date('invalid-date'), 'auto'), '');
});

test('저장소 키 해석은 신규 모드 키를 우선하고 구형 boolean 키와 호환된다', () => {
  assert.equal(resolveSeasonThemeMode({}), 'auto');
  assert.equal(resolveSeasonThemeMode({ [SEASON_THEME_STORAGE_KEY]: true }), 'off');
  assert.equal(resolveSeasonThemeMode({ [SEASON_THEME_MODE_KEY]: 'christmas', [SEASON_THEME_STORAGE_KEY]: true }), 'christmas');
  assert.equal(resolveSeasonThemeMode({ [SEASON_THEME_MODE_KEY]: 'invalid' }), 'auto');
});

test('다음 로컬 자정까지 남은 시간은 양수이며 자정 + 1초를 반환한다', () => {
  const wait = msUntilNextLocalDay(new Date(2026, 11, 25, 23, 59, 50));
  assert.equal(wait, 11000);
});
