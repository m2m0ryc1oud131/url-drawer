/**
 * @fileoverview Dedicated Migration workspace (`view=migration`).
 * Unifies PC-to-PC transfer packages (AES-256-GCM encrypted or standard JSON),
 * cross-browser bookmark import, and offline archive folder transfer.
 */

import { $, rpc } from './ui.js';
import { diskConfig, chooseDiskFolder, diskPermission, saveDiskBackup } from './local-backup.js';
import { mountMigrationTools } from './migration-ui.js';

/**
 * Renders the dedicated Migration view inside `container`.
 *
 * @param {HTMLElement} container
 * @param {{ refreshInit: () => Promise<void>, onImported?: () => Promise<void> }} options
 */
export async function renderMigrationView(container, { refreshInit, onImported = async () => {} }) {
  container.innerHTML = `<div class="backup-grid">
    <div class="settings-col">
      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">PC-TO-PC MIGRATION</span>
            <h2>다른 PC로 이전 (마이그레이션 패키지)</h2>
          </div>
          <span class="pill">AES-256 지원</span>
        </div>
        <div id="migration-tools-slot"></div>
      </section>
    </div>

    <div class="settings-col">
      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">CROSS-BROWSER IMPORT</span>
            <h2>다른 브라우저 북마크 가져오기</h2>
          </div>
        </div>
        <p class="small muted">Chrome · Whale · Edge · Firefox 등에서 내보낸 북마크 HTML 파일이나 현재 브라우저의 즐겨찾기를 원본 폴더 구조 그대로 URL 서랍으로 가져옵니다.</p>
        <div class="sub-box">
          <strong>가져온 북마크는 어디로 들어가나요?</strong>
          <p class="small muted"><strong>링크 서랍</strong>에 통합 보관되며, 상단 필터에서 <code>북마크</code>만 보거나 <strong>폴더·사이트 묶음 보기</strong>로 수천 개 북마크도 한눈에 정리할 수 있습니다.</p>
        </div>
        <div class="toolbar">
          <button type="button" data-action="go-bookmarks" class="primary">북마크 가져오기 시작</button>
          <button type="button" data-action="go-links">링크 서랍 열기</button>
        </div>
      </section>

      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">OFFLINE ARCHIVE TRANSFER</span>
            <h2>오프라인 보관 페이지 폴더 통째 이동</h2>
          </div>
        </div>
        <p class="small muted">HTML · 이미지 · 음성 · 영상 실물 파일은 크기가 커서 브라우저 DB 이전 패키지에 포함되지 않습니다. 오프라인 보관함의 <strong>이동 준비</strong> 기능을 사용하면 이전 패키지와 실물 아카이브 파일을 <code>url-drawer-data</code> 폴더 하나로 묶어 USB나 외장하드로 옮길 수 있습니다.</p>
        <div class="toolbar">
          <button type="button" data-action="go-archive-folder">오프라인 보관 폴더 이동 준비</button>
        </div>
      </section>
    </div>
  </div>`;

  mountMigrationTools($('#migration-tools-slot', container), {
    refreshInit,
    onImported,
    saveToDisk: async (data, encrypted) => {
      let config = await diskConfig();
      if (!config?.handle) config = await chooseDiskFolder();
      await diskPermission(config, true);
      const payload = data || await rpc('transferExport');
      return saveDiskBackup(config, payload, { prefix: encrypted ? 'url-drawer-vault' : 'url-drawer-transfer' });
    },
  });
}
