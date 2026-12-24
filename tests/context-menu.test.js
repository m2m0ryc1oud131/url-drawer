import test from 'node:test';
import assert from 'node:assert/strict';
import { menuSettings, installContextMenus } from '../src/context-menu.js';
import { contextUrls } from '../src/core.js';

test('메뉴는 아카이빙이 첫 항목이고 설정 배열은 공유하지 않는다', () => {
  const items = menuSettings(); assert.equal(items[0].id, 'archive'); items[0].title = 'changed';
  assert.notEqual(menuSettings()[0].title, 'changed');
  assert.ok(menuSettings().every(item => item.enabled));
});
test('메뉴 입력 검증은 중복·임의 동작·빈 이름·제어 문자·브라우저 치환 기호를 거절한다', () => {
  for (const title of ['', ' ', '%s', 'a\nb', 'a'.repeat(61)]) {
    const items = menuSettings(); items[0].title = title; assert.throws(() => menuSettings(items));
  }
  assert.throws(() => menuSettings(null)); assert.throws(() => menuSettings([]));
  const duplicate = menuSettings(); duplicate[0] = duplicate[1]; assert.throws(() => menuSettings(duplicate));
  const unknown = menuSettings(); unknown[0].id = 'eval'; assert.throws(() => menuSettings(unknown));
  const custom = menuSettings().reverse(); custom[0].enabled = false;
  assert.deepEqual(menuSettings(custom), custom);
});
test('미디어 우클릭은 직접 주소를 저장하고 탭 메뉴는 pageUrl 없이 탭 주소를 사용한다', () => {
  assert.equal(contextUrls({ srcUrl: 'https://example.com/sound.mp3' }, {}).at(0).url, 'https://example.com/sound.mp3');
  assert.equal(contextUrls({}, { url: 'https://example.com/', title: '탭' }).at(0).title, '탭');
  assert.deepEqual(contextUrls({}, { incognito: true }), []);
  assert.throws(() => contextUrls({ srcUrl: 'blob:https://example.com/x' }, {}));
});
test('구형 브라우저의 탭 메뉴 거절은 웹페이지 메뉴로 대체하고 숨김·순서를 반영한다', async () => {
  const created = [], oldChrome = globalThis.chrome;
  globalThis.chrome = { runtime: { lastError: null }, contextMenus: {
    removeAll(done) { created.length = 0; done(); },
    create(properties, done) {
      if (properties.contexts.includes('tab')) throw new Error('Invalid enum value tab for contexts');
      created.push(properties); done();
    }
  } };
  try {
    const config = menuSettings().reverse(); config[0].enabled = false;
    await installContextMenus(config);
    assert.deepEqual(created.map(item => item.id), ['url-drawer-save', 'url-drawer-favorite', 'url-drawer-archive']);
    assert.ok(created.every(item => item.contexts.includes('audio') && item.contexts.includes('action')));
    await installContextMenus(config.map(item => ({ ...item, enabled: false }))); assert.equal(created.length, 0);
  } finally { globalThis.chrome = oldChrome; }
});
