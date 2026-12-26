import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_THEME_PREFS,
  THEME_PRESETS,
  deriveCustomAccentVars,
  normalizeHexColor,
  normalizeThemePrefs,
  resolveColorScheme,
} from '../src/theme.js';
import { summarizeExtras, validateBackupExtras } from '../src/full-snapshot.js';

test('HEX 색상 정규화는 3자리·6자리 대소문자를 처리하고 잘못된 입력은 빈 문자열을 반환한다', () => {
  assert.equal(normalizeHexColor('#ABC'), '#aabbcc');
  assert.equal(normalizeHexColor('  #1A65D6 '), '#1a65d6');
  assert.equal(normalizeHexColor(''), '');
  assert.equal(normalizeHexColor('#12345'), '');
  assert.equal(normalizeHexColor('red'), '');
  assert.equal(normalizeHexColor(null), '');
});

test('테마 설정 정규화는 유효한 값을 유지하고 알 수 없는 필드는 기본값으로 안전 복구한다', () => {
  assert.deepEqual(normalizeThemePrefs(null), DEFAULT_THEME_PREFS);
  assert.deepEqual(normalizeThemePrefs({
    colorScheme: 'dark',
    preset: 'indigo',
    customAccent: '#F5A623',
    fontSize: 'large',
    density: 'compact',
    radius: 'pill',
    ambientEffect: 'aurora',
  }), {
    colorScheme: 'dark',
    preset: 'indigo',
    customAccent: '#f5a623',
    fontSize: 'large',
    density: 'compact',
    radius: 'pill',
    ambientEffect: 'aurora',
  });
  assert.deepEqual(normalizeThemePrefs({
    colorScheme: 'invalid',
    preset: 'unknown',
    customAccent: 'not-a-hex',
    fontSize: 'huge',
    density: 'tight',
    radius: 'circle',
    ambientEffect: 'fireworks',
  }), DEFAULT_THEME_PREFS);
});

test('화면 모드 해석은 수동 라이트·다크 지정을 OS 설정보다 우선 적용한다', () => {
  assert.equal(resolveColorScheme('system', false), 'light');
  assert.equal(resolveColorScheme('system', true), 'dark');
  assert.equal(resolveColorScheme('light', true), 'light');
  assert.equal(resolveColorScheme('dark', false), 'dark');
});

test('커스텀 강조색 파생 변수는 라이트·다크 모드 및 밝은/어두운 색 모두 명암비 안전값을 생성한다', () => {
  const lightYellow = deriveCustomAccentVars('#ffe600', 'light');
  assert.ok(lightYellow);
  assert.equal(lightYellow['--custom-action-ink'], '#141918');
  assert.match(lightYellow['--custom-accent'], /^#[0-9a-f]{6}$/);

  const lightNavy = deriveCustomAccentVars('#112244', 'light');
  assert.equal(lightNavy['--custom-action-ink'], '#ffffff');

  const darkNavy = deriveCustomAccentVars('#112244', 'dark');
  assert.ok(darkNavy);
  // Dark mode accent should be lifted far brighter than original dark navy for readability
  const liftedR = parseInt(darkNavy['--custom-accent'].slice(1, 3), 16);
  const liftedB = parseInt(darkNavy['--custom-accent'].slice(5, 7), 16);
  assert.ok(liftedB > 180 && liftedR > 100, `expected lifted dark accent, got ${darkNavy['--custom-accent']}`);
  assert.equal(deriveCustomAccentVars('invalid', 'light'), null);
});

test('상시 컬러 프리셋 8종은 고유 ID와 라이트·다크 미리보기 스와치를 모두 포함한다', () => {
  assert.equal(THEME_PRESETS.length, 8);
  const ids = new Set(THEME_PRESETS.map(p => p.id));
  assert.equal(ids.size, 8);
  for (const preset of THEME_PRESETS) {
    assert.ok(preset.name.length > 0);
    assert.equal(preset.lightPreview.length, 3);
    assert.equal(preset.darkPreview.length, 3);
    for (const hex of [...preset.lightPreview, ...preset.darkPreview]) {
      assert.match(hex, /^#[0-9a-f]{6}$/);
    }
  }
});

test('9대 영역 종합 백업 extras는 themePrefs를 검증·요약하며 구버전(미포함)과 하위 호환된다', async () => {
  const validated = await validateBackupExtras({
    version: 1,
    seasonThemeMode: 'auto',
    themePrefs: {
      colorScheme: 'dark',
      preset: 'espresso',
      customAccent: '#C46A16',
      fontSize: 'small',
      density: 'comfortable',
      radius: 'sharp',
      ambientEffect: 'dots',
    },
  });
  assert.equal(validated.themePrefs.preset, 'espresso');
  assert.equal(validated.themePrefs.customAccent, '#c46a16');
  const summary = summarizeExtras(validated);
  assert.equal(summary.hasThemePrefs, true);
  assert.equal(summary.hasSeasonTheme, true);

  const legacy = await validateBackupExtras({ version: 1, seasonThemeMode: 'off' });
  assert.equal(legacy.themePrefs, undefined);
  assert.equal(summarizeExtras(legacy).hasSeasonTheme, true);
});
