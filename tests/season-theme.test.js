import test from 'node:test';
import assert from 'node:assert/strict';
import { activeSeasonTheme, msUntilNextLocalDay } from '../src/ui.js';

test('크리스마스 시즌 테마는 12월 24~25일에만 켜지고 26일에 자동 복구된다', () => {
  assert.equal(activeSeasonTheme(new Date(2026, 11, 23, 23, 59, 59)), '');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 24, 0, 0, 0)), 'christmas');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 24, 22, 35, 0)), 'christmas');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 25, 23, 59, 59)), 'christmas');
  assert.equal(activeSeasonTheme(new Date(2026, 11, 26, 0, 0, 0)), '');
  assert.equal(activeSeasonTheme(new Date(2027, 0, 1, 12, 0, 0)), '');
});

test('사용자가 시즌 테마를 끄면 크리스마스 당일에도 기본 테마를 유지한다', () => {
  assert.equal(activeSeasonTheme(new Date(2026, 11, 25, 12, 0, 0), true), '');
  assert.equal(activeSeasonTheme(new Date('invalid-date'), false), '');
});

test('다음 로컬 자정까지 남은 시간은 양수이며 하루를 넘지 않는다', () => {
  const wait = msUntilNextLocalDay(new Date(2026, 11, 25, 23, 59, 50));
  assert.equal(wait, 11000);
});
