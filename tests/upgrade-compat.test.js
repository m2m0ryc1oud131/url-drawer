import test from 'node:test';
import assert from 'node:assert/strict';
import { backfillListings, queryCatalog, transaction } from '../src/database.js';
import { openBackup, planLibraryImport, sealBackup } from '../src/data-protect.js';
import { importMigration, validateMigration } from '../src/migration.js';
import { canonical, fingerprint } from '../src/core.js';
import { resolveSeasonThemeMode } from '../src/season-theme.js';
import { installFakeIndexedDB } from './fake-indexeddb.js';

installFakeIndexedDB();

test('v1.33 기존 IndexedDB 데이터(listingsVersion 없음·category 없음)가 v2.0.0 업데이트 시 무손실로 all-links에 자동 색인된다', async () => {
  globalThis.__URL_DRAWER_TEST_DB = `url-drawer-test-upgrade-${Date.now()}`;
  const now = Date.now();
  const legacyRecords = [
    { id: 'f-old', type: 'folder', title: '기존 폴더', parentId: '', createdAt: now - 5000, updatedAt: now - 5000 },
    { id: 'l-old', type: 'link', title: '기존 일반 링크', url: 'https://example.com/old', key: 'https://example.com/old', note: '구버전 메모', tags: ['v1'], folderId: 'f-old', favorite: false, archived: false, rev: 1, createdAt: now - 4000, updatedAt: now - 4000, deletedAt: null },
    { id: 'l-fav', type: 'link', title: '기존 즐겨찾기', url: 'https://example.com/fav', key: 'https://example.com/fav', note: '', tags: [], folderId: '', favorite: true, archived: false, rev: 1, createdAt: now - 3000, updatedAt: now - 3000, deletedAt: null },
    { id: 'l-bm', type: 'link', title: '기존 북마크', url: 'https://example.com/bm', key: 'https://example.com/bm', note: '', tags: [], folderId: 'f-old', favorite: false, archived: false, source: '북마크', sourcePath: '북마크 바', bookmarkPlacement: true, rev: 1, createdAt: now - 2000, updatedAt: now - 2000, deletedAt: null },
    { id: 'g-old', type: 'group', title: '기존 탭 묶음', folderId: 'f-old', note: '', tabs: [{ url: 'https://example.com/t1', title: '탭1', note: '', pinned: false, windowOrder: 0, index: 0 }], rev: 1, createdAt: now - 1000, updatedAt: now - 1000, deletedAt: null },
  ];

  // Simulate v1.33 state: records exist, listingsReady=true, but listingsVersion is NOT set yet
  await transaction('readwrite', async db => {
    for (const r of legacyRecords) await db.put(r);
    await db.setMeta('listingsReady', true);
    await db.setMeta('listingsVersion', 0);
  });

  const upgrade = await backfillListings();
  assert.equal(upgrade.skipped, false);

  const allLinks = await queryCatalog({ view: 'all-links', page: 0 });
  assert.equal(allLinks.count, 3);
  assert.deepEqual(new Set(allLinks.rows.map(r => r.id)), new Set(['l-old', 'l-fav', 'l-bm']));

  const folderAll = await queryCatalog({ view: 'all-links', page: 0, folderId: 'f-old' });
  assert.equal(folderAll.count, 2);

  const groups = await queryCatalog({ view: 'groups', page: 0 });
  assert.equal(groups.count, 1);
  assert.equal(groups.rows[0].id, 'g-old');

  // Second run skips cleanly
  const second = await backfillListings();
  assert.equal(second.skipped, true);
  delete globalThis.__URL_DRAWER_TEST_DB;
});

test('v1.0 레거시 백업(integrity·category 없음)과 v1.33 무결성 봉인 백업 모두 v2.0.0에서 복원된다', async () => {
  const legacyRaw = JSON.stringify({
    app: 'url-drawer',
    schemaVersion: 1,
    records: [
      { id: 'legacy-1', type: 'link', url: 'https://example.org/v1', title: '초기 버전 링크', note: '메모', createdAt: 1700000000000, updatedAt: 1700000000000 },
    ],
  });
  const openedLegacy = await openBackup(legacyRaw);
  assert.equal(openedLegacy.legacy, true);
  assert.equal(openedLegacy.records.length, 1);
  const planLegacy = planLibraryImport([], openedLegacy.records, { mode: 'merge', duplicates: 'skip' });
  assert.equal(planLegacy.added.length, 1);

  const sealedV133 = await sealBackup([
    { id: 'v133-1', type: 'link', url: 'https://example.org/v133', key: 'https://example.org/v133', title: '1.33 링크', note: '', tags: [], folderId: '', favorite: true, archived: false, rev: 1, createdAt: 1700000001000, updatedAt: 1700000001000, deletedAt: null },
  ]);
  const openedV133 = await openBackup(JSON.stringify(sealedV133));
  assert.equal(openedV133.legacy, false);
  assert.equal(openedV133.records[0].favorite, true);
});

test('v1.31~v1.33 구형 PC 이전 파일(schemaVersion 2 · 신규 설정 키 없음)도 v2.0.0에서 무손실 마이그레이션된다', async () => {
  globalThis.__URL_DRAWER_TEST_DB = `url-drawer-test-migcompat-${Date.now()}`;
  const tabs = [{ url: 'https://example.com/rec', title: '복구 탭', note: '', pinned: false, windowOrder: 0, index: 0 }];
  const payload = {
    app: 'url-drawer',
    schemaVersion: 2,
    kind: 'computer-transfer',
    version: '1.31.0',
    exportedAt: '2026-12-20T00:00:00.000Z',
    records: [
      { id: 'old-link-1', type: 'link', url: 'https://example.com/from-131', key: 'https://example.com/from-131', title: '1.31 링크', note: '', tags: [], folderId: '', favorite: false, archived: false, rev: 1, createdAt: 1700000000000, updatedAt: 1700000000000, deletedAt: null },
    ],
    recovery: [
      { id: 'old-rec-1', type: 'recovery.manual', title: '1.31 복구본', note: '', tabs, hash: await fingerprint(tabs), windows: 1, createdAt: 1700000000000, updatedAt: 1700000000000, rev: 1 },
    ],
    // Minimal v1.31 settings without newer keys
    settings: { automatic: true, startupPrompt: false, autoRestore: false },
  };
  const raw = JSON.stringify({ ...payload, integrity: await fingerprint(canonical(payload)) });
  const validated = await validateMigration(raw);
  assert.equal(validated.records.length, 1);
  assert.equal(validated.recovery.length, 1);

  const imported = await importMigration(raw, { apply: true, restoreSettings: true });
  assert.equal(imported.added, 2);
  assert.equal(imported.settingsApplied, true);
  delete globalThis.__URL_DRAWER_TEST_DB;
});

test('v1.33.1 시즌 테마 boolean 설정이 v2.0.0 3모드 설정으로 자동 호환된다', () => {
  assert.equal(resolveSeasonThemeMode({ drawerSeasonThemeOff: true }), 'off');
  assert.equal(resolveSeasonThemeMode({ drawerSeasonThemeOff: false }), 'auto');
});
