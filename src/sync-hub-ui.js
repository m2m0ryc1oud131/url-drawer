/**
 * @fileoverview Dedicated Sync & Deduplication UI module (`view=sync`).
 * Combines Zero-OAuth AES-256-GCM Comprehensive Cloud Folder Sync
 * (OneDrive / Google Drive Desktop / iCloud / Dropbox — covering all 9 data areas
 * including incremental encrypted offline archive pages), optional Google OAuth
 * Drive Sync, and saved-link duplicate cleanup.
 */

import { $, esc, rpc, toast, dateText, sizeText } from './ui.js';
import {
  cloudSyncConfig,
  chooseCloudSyncFolder,
  cloudSyncPermission,
  inspectCloudSyncArchives,
  listCloudSyncSnapshots,
  pullCloudSyncArchives,
  pushCloudSyncArchives,
  pushCloudSyncSnapshot,
  readCloudSyncSnapshot,
} from './cloud-folder-sync.js';
import { connectLibrary, libraryConfig, libraryPermission } from './archive-library.js';
import {
  mergeClosedNoteUrlsIntoFolder,
  readArchiveLibrarySummary,
  readClosedNoteUrlsFromFolder,
} from './archive-sync.js';
import { passwordStrength } from './crypto-vault.js';
import { mountDrive } from './drive-ui.js';
import { mountRepeats } from './sync-ui.js';

function summarizeExtraBits(summary) {
  if (!summary) return '';
  const bits = [];
  if (summary.recovery) bits.push(`복구본 ${summary.recovery}개`);
  if (summary.trashedRecovery) bits.push(`휴지통 복구본 ${summary.trashedRecovery}개`);
  if (summary.trashedFolders) bits.push(`휴지통 폴더 ${summary.trashedFolders}개`);
  if (summary.hasSettings) bits.push('설정·테마');
  if (summary.customCategories) bits.push(`커스텀 카테고리 ${summary.customCategories}개`);
  if (summary.hasSecretVault) bits.push('보안 폴더(암호화)');
  if (summary.closedUrls) bits.push(`닫은 탭 기록 ${summary.closedUrls}개`);
  return bits.join(' · ');
}

/**
 * Mounts the dedicated Sync workspace into `root`.
 *
 * @param {HTMLElement} root
 * @param {{ refreshInit: () => Promise<void>, onImported?: () => Promise<void> }} options
 */
export async function mountSyncView(root, { refreshInit, onImported = async () => {} }) {
  let config = await cloudSyncConfig();
  let busy = false;
  let pendingRaw = null;
  let pendingArchiveInfo = null;
  let previewPassphrase = '';

  const [archiveInfoInitial, closedInfoInitial] = await Promise.all([
    readArchiveLibrarySummary({ prompt: false }).catch(() => ({ connected: false, granted: false, manifest: null })),
    readClosedNoteUrlsFromFolder({ prompt: false }).catch(() => ({ connected: false, granted: false, urls: [] })),
  ]);

  if (!root.isConnected) return;

  const manifest = chrome.runtime.getManifest();
  const hasConfiguredOAuth = Boolean(manifest.oauth2?.client_id);
  const showDriveUi = hasConfiguredOAuth || manifest.name.endsWith('DEV]');

  const archiveLabel = archiveInfoInitial.manifest
    ? `연결됨 (${archiveInfoInitial.manifest.entryCount}개 · ${sizeText(archiveInfoInitial.manifest.totalBytes)})`
    : archiveInfoInitial.connected
      ? '연결됨 (업로드 시 권한 확인)'
      : '미연결';
  const closedLabel = closedInfoInitial.granted
    ? `연결됨 (${closedInfoInitial.urls.length}개 URL)`
    : closedInfoInitial.connected
      ? '연결됨 (업로드 시 권한 확인)'
      : '대기열·최근 세션 자동 포함';

  root.innerHTML = `<div class="backup-summary-bar panel">
    <div class="backup-summary-item">
      <span class="card-kicker">CLOUD FOLDER SYNC</span>
      <strong id="sync-folder-summary">${esc(config ? config.name : '연결 안 됨')}</strong>
    </div>
    <div class="backup-summary-item">
      <span class="card-kicker">ENCRYPTION</span>
      <strong>AES-256-GCM 종단간 암호화</strong>
    </div>
    <div class="backup-summary-item">
      <span class="card-kicker">GOOGLE OAUTH SYNC</span>
      <strong>${hasConfiguredOAuth ? '연결 가능 (OAuth 설정됨)' : '미설정 (API 미포함)'}</strong>
    </div>
    <div class="toolbar">
      <button type="button" data-action="go-backup">백업 탭 열기</button>
      <button type="button" data-action="go-permissions">권한 관리</button>
    </div>
  </div>

  <div class="backup-grid">
    <div class="settings-col">
      <section class="panel settings-card" id="cloud-folder-sync-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">ZERO-SETUP FULL ENCRYPTED SYNC</span>
            <h2>클라우드 폴더 종합 암호화 동기화</h2>
          </div>
          <span class="pill">API 불필요 · 9대 영역</span>
        </div>
        <p class="small muted">PC에 로그인된 <strong>Google Drive 데스크톱 · OneDrive · iCloud · Dropbox</strong> 폴더를 지정하면 별도 API 키 없이 <strong>링크·북마크·탭 묶음·폴더/휴지통·복구본·설정/테마·보안 폴더·닫은 탭 기록·오프라인 보관 페이지</strong>까지 모두 <strong>AES-256-GCM 암호화</strong>해 기기 간 동기화합니다.</p>
        <p id="cloud-sync-status" class="small status-banner"></p>

        <div class="toolbar">
          <button type="button" id="cloud-sync-connect">클라우드 폴더 선택</button>
          <button type="button" id="cloud-sync-refresh">목록 새로고침</button>
        </div>

        <div class="sub-box">
          <strong>동기화 포함 범위 및 비밀번호 (양쪽 PC 동일하게 사용)</strong>
          <label class="check" style="margin-top:6px"><input id="cloud-sync-inc-secret" type="checkbox" checked>보안 폴더 포함 (이미 AES-256-GCM 이중 암호화된 상태로 안전 포함)</label>
          <label class="check"><input id="cloud-sync-inc-closed" type="checkbox" checked>최근 닫은 탭 기록 포함 · <span class="muted">${esc(closedLabel)}</span></label>
          <label class="check"><input id="cloud-sync-inc-archives" type="checkbox" checked>오프라인 보관 페이지 실물 파일 증분 암호화 동기화 (<code>url-drawer-sync-archives/</code>) · <span class="muted">${esc(archiveLabel)}</span></label>
          <label style="margin-top:8px">공통 비밀번호 (길이 제한 없음 · 자유 입력)
            <input id="cloud-sync-pass" type="password" minlength="1" maxlength="512" autocomplete="off" placeholder="업로드·불러오기에 사용할 공통 비밀번호 (PIN·짧은 암호 가능)">
          </label>
          <p id="cloud-sync-strength" class="small muted" style="margin-top:6px">비밀번호는 브라우저에 저장하지 않으며 매 작업 시 직접 입력합니다.</p>
          <div class="toolbar" style="margin-top:10px">
            <button type="button" id="cloud-sync-push" class="primary">이 PC 전체 자료 암호화 업로드</button>
          </div>
        </div>

        <div class="sub-box">
          <strong>다른 PC가 올린 동기화 자료 불러오기 · 병합</strong>
          <label style="margin-top:8px">동기화 스냅샷 선택
            <select id="cloud-sync-files" aria-label="클라우드 동기화 파일 목록">
              <option value="">먼저 클라우드 폴더를 연결하고 새로고침하세요</option>
            </select>
          </label>
          <div id="cloud-sync-pull-options" hidden style="margin-top:8px">
            <label class="check" id="cloud-opt-settings-wrap" hidden><input id="cloud-opt-settings" type="checkbox" checked>설정 · 커스텀 카테고리 · 시즌 테마도 함께 적용</label>
            <label class="check" id="cloud-opt-secret-wrap" hidden><input id="cloud-opt-secret" type="checkbox" checked>보안 폴더(암호화 볼트) 함께 복원</label>
            <label class="check" id="cloud-opt-secret-overwrite-wrap" hidden><input id="cloud-opt-secret-overwrite" type="checkbox">⚠ 이 PC에 이미 다른 보안 폴더가 있습니다 — 클라우드 보안 폴더로 덮어쓰기</label>
            <label class="check" id="cloud-opt-closed-wrap" hidden><input id="cloud-opt-closed" type="checkbox" checked>최근 닫은 탭 기록 함께 병합</label>
            <label class="check" id="cloud-opt-archives-wrap" hidden><input id="cloud-opt-archives" type="checkbox" checked>오프라인 보관 페이지 실물 파일도 함께 복호화해 내려받기</label>
          </div>
          <div class="toolbar" style="margin-top:10px">
            <button type="button" id="cloud-sync-preview" disabled>복호화 미리보기</button>
            <button type="button" id="cloud-sync-apply" class="primary" disabled>확인 후 안전 병합</button>
          </div>
          <p id="cloud-sync-result" class="small muted" role="status" aria-live="polite" style="margin-top:8px"></p>
        </div>
      </section>
    </div>

    <div class="settings-col">
      <section class="panel settings-card" id="google-drive-sync-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">GOOGLE OAUTH 2.0</span>
            <h2>Google Drive 직접 로그인 동기화</h2>
          </div>
          <span class="pill${hasConfiguredOAuth ? '' : ' pill-muted'}">${hasConfiguredOAuth ? 'OAuth 설정됨' : '미설정 (API 미포함)'}</span>
        </div>
        <div id="sync-drive-slot"></div>
        <div id="sync-drive-preview-box" class="sub-box" hidden>
          <p id="backup-preview" class="small" aria-live="polite"></p>
          <div class="toolbar">
            <button type="button" id="backup-merge" class="primary" disabled>미리보기 확인 후 병합</button>
          </div>
        </div>
      </section>

      <section class="panel settings-card" id="sync-dedupe-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">DEDUPLICATION</span>
            <h2>저장 링크 중복 정리</h2>
          </div>
        </div>
        <div id="sync-repeats-slot"></div>
      </section>
    </div>
  </div>`;

  const statusEl = $('#cloud-sync-status', root);
  const summaryEl = $('#sync-folder-summary', root);
  const passEl = $('#cloud-sync-pass', root);
  const strengthEl = $('#cloud-sync-strength', root);
  const filesSelect = $('#cloud-sync-files', root);
  const previewBtn = $('#cloud-sync-preview', root);
  const applyBtn = $('#cloud-sync-apply', root);
  const resultEl = $('#cloud-sync-result', root);

  const pullOptionsBox = $('#cloud-sync-pull-options', root);
  const optSettingsWrap = $('#cloud-opt-settings-wrap', root);
  const optSettings = $('#cloud-opt-settings', root);
  const optSecretWrap = $('#cloud-opt-secret-wrap', root);
  const optSecret = $('#cloud-opt-secret', root);
  const optSecretOverwriteWrap = $('#cloud-opt-secret-overwrite-wrap', root);
  const optSecretOverwrite = $('#cloud-opt-secret-overwrite', root);
  const optClosedWrap = $('#cloud-opt-closed-wrap', root);
  const optClosed = $('#cloud-opt-closed', root);
  const optArchivesWrap = $('#cloud-opt-archives-wrap', root);
  const optArchives = $('#cloud-opt-archives', root);

  window.addEventListener('pagehide', () => { previewPassphrase = ''; }, { once: true });

  const resetPullState = () => {
    pendingRaw = null;
    pendingArchiveInfo = null;
    previewPassphrase = '';
    applyBtn.disabled = true;
    pullOptionsBox.hidden = true;
    optSettingsWrap.hidden = true;
    optSecretWrap.hidden = true;
    optSecretOverwriteWrap.hidden = true;
    optClosedWrap.hidden = true;
    optArchivesWrap.hidden = true;
  };

  const paintFolderStatus = () => {
    if (!config) {
      statusEl.textContent = '연결된 클라우드 동기화 폴더가 없습니다. OneDrive·Google Drive·iCloud 폴더를 선택하세요.';
      summaryEl.textContent = '연결 안 됨';
      return;
    }
    const pushed = config.lastPushed ? `최근 업로드 ${dateText(config.lastPushed)}` : '업로드 이력 없음';
    const pulled = config.lastPulled ? ` · 최근 병합 ${dateText(config.lastPulled)}` : '';
    statusEl.textContent = `연결 폴더: ${config.name} · ${pushed}${pulled}`;
    summaryEl.textContent = config.name;
  };
  paintFolderStatus();

  passEl.addEventListener('input', () => {
    const info = passwordStrength(passEl.value);
    strengthEl.textContent = `비밀번호 강도: ${info.label} · ${info.hint}`;
  });

  const refreshFiles = async (promptPermission = false) => {
    if (!config?.handle) return;
    await cloudSyncPermission(config, promptPermission);
    const items = await listCloudSyncSnapshots(config);
    filesSelect.replaceChildren();
    if (!items.length) {
      filesSelect.add(new Option('저장된 암호화 동기화 파일이 없습니다.', ''));
      previewBtn.disabled = true;
      return;
    }
    for (const item of items) {
      filesSelect.add(new Option(`${item.name} · ${sizeText(item.size)}`, item.name));
    }
    previewBtn.disabled = false;
  };

  if (config?.handle) {
    refreshFiles(false).catch(() => {});
  }

  const runTask = fn => async event => {
    event.stopPropagation();
    if (busy) return;
    busy = true;
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await fn();
    } catch (error) {
      if (error.name !== 'AbortError') {
        resultEl.textContent = error.message;
        toast(error.message, true);
      }
    } finally {
      busy = false;
      if (btn.isConnected) btn.disabled = false;
    }
  };

  $('#cloud-sync-connect', root).onclick = runTask(async () => {
    config = await chooseCloudSyncFolder();
    paintFolderStatus();
    await refreshFiles(true);
    toast(`클라우드 동기화 폴더를 연결했습니다: ${config.name}`);
  });

  $('#cloud-sync-refresh', root).onclick = runTask(async () => {
    await refreshFiles(true);
    toast('동기화 폴더 목록을 새로고침했습니다.');
  });

  $('#cloud-sync-push', root).onclick = runTask(async () => {
    const pass = passEl.value;
    if (!pass.length) throw new Error('동기화 비밀번호를 입력하세요.');
    if (!config?.handle) config = await chooseCloudSyncFolder();

    const includeSecretVault = $('#cloud-sync-inc-secret', root).checked;
    const includeClosedTabs = $('#cloud-sync-inc-closed', root).checked;
    const includeArchives = $('#cloud-sync-inc-archives', root).checked;

    resultEl.textContent = '전체 데이터 수집 및 AES-256-GCM 암호화 중…';
    const closedInfo = includeClosedTabs
      ? await readClosedNoteUrlsFromFolder({ prompt: true }).catch(() => ({ urls: [] }))
      : { urls: [] };
    const archiveInfo = includeArchives
      ? await readArchiveLibrarySummary({ prompt: true }).catch(() => ({ handle: null, manifest: null }))
      : { handle: null, manifest: null };

    const sealed = await rpc('export', {
      deferGeneration: true,
      includeSecretVault,
      includeClosedTabs,
      closedNoteUrls: closedInfo.urls,
      archiveManifest: archiveInfo.manifest,
    });
    const saved = await pushCloudSyncSnapshot(config, JSON.stringify(sealed), pass);
    config = saved.config;

    let archiveSummary = '';
    if (includeArchives && archiveInfo.handle && (archiveInfo.manifest?.entryCount || 0) > 0) {
      resultEl.textContent = `오프라인 보관 페이지 ${archiveInfo.manifest.entryCount}개 증분 암호화 동기화 중…`;
      const archRes = await pushCloudSyncArchives(config, pass, {
        sourceDirHandle: archiveInfo.handle,
        onProgress: ({ current, total, title }) => {
          if (resultEl.isConnected) {
            resultEl.textContent = `오프라인 보관 페이지 업로드 중 (${current}/${total}) · ${title}`;
          }
        },
      });
      archiveSummary = ` · 오프라인 보관 페이지 신규/갱신 ${archRes.uploaded}개 / 변경 없음 건너뜀 ${archRes.skipped}개${archRes.failed.length ? ` / 실패 ${archRes.failed.length}개` : ''}`;
    }

    paintFolderStatus();
    await refreshFiles(false);
    resultEl.textContent = `암호화 동기화 완료: ${saved.name} (${sizeText(saved.size)})${archiveSummary}`;
    toast('클라우드 폴더에 전체 암호화 동기화를 완료했습니다.');
  });

  filesSelect.onchange = () => {
    resetPullState();
    previewBtn.disabled = !filesSelect.value;
  };

  previewBtn.onclick = runTask(async () => {
    if (!filesSelect.value) throw new Error('불러올 동기화 파일을 선택하세요.');
    const pass = passEl.value;
    if (!pass) throw new Error('복호화 비밀번호를 입력하세요.');
    resetPullState();
    resultEl.textContent = 'AES-256-GCM 복호화 및 변경 내용 분석 중…';
    const opened = await readCloudSyncSnapshot(config, filesSelect.value, pass);
    config = opened.config;
    paintFolderStatus();

    const preview = await rpc('import', {
      raw: opened.plaintext,
      apply: false,
      mode: 'update',
      duplicates: 'newer',
      restoreSettings: true,
      restoreSecretVault: true,
      restoreClosedTabs: true,
    });

    const archInfo = await inspectCloudSyncArchives(config, pass).catch(() => ({ present: false, entryCount: 0, totalBytes: 0 }));
    pendingRaw = opened.plaintext;
    pendingArchiveInfo = archInfo;
    previewPassphrase = pass;

    const summary = preview.extrasSummary || {};
    const hasSecret = Boolean(summary.hasSecretVault);
    const conflict = preview.extras?.secretVaultStatus === 'conflict';
    optSettingsWrap.hidden = !(summary.hasSettings || summary.hasSeasonTheme || summary.customCategories);
    optSecretWrap.hidden = !hasSecret || conflict;
    optSecretOverwriteWrap.hidden = !conflict;
    optSecretOverwrite.checked = false;
    optClosedWrap.hidden = !summary.closedUrls;
    optArchivesWrap.hidden = !(archInfo.present && archInfo.entryCount > 0);
    pullOptionsBox.hidden = optSettingsWrap.hidden && optSecretWrap.hidden && optSecretOverwriteWrap.hidden && optClosedWrap.hidden && optArchivesWrap.hidden;

    const extraText = summarizeExtraBits(summary);
    const archText = archInfo.present && archInfo.entryCount > 0
      ? ` · 오프라인 보관 페이지 ${archInfo.entryCount}개(${sizeText(archInfo.totalBytes)})`
      : '';
    applyBtn.disabled = !preview.fits;
    resultEl.textContent = `복호화 성공 · 전체 ${preview.total}개 · 새로 추가 ${preview.added}개 · 최신 갱신 ${preview.updated}개 · 동일 건너뜀 ${preview.skipped}개${extraText ? ` · 통합: ${extraText}` : ''}${archText}${preview.fits ? '' : ' · 저장 공간 초과'}`;
  });

  applyBtn.onclick = runTask(async () => {
    if (!pendingRaw) return;
    const restoreSettings = !optSettingsWrap.hidden && optSettings.checked;
    const restoreSecretVault = optSecretWrap.hidden ? optSecretOverwrite.checked : optSecret.checked;
    const overwriteSecretVault = !optSecretOverwriteWrap.hidden && optSecretOverwrite.checked;
    const restoreClosedTabs = optClosedWrap.hidden ? true : optClosed.checked;
    const restoreArchives = Boolean(pendingArchiveInfo?.present && !optArchivesWrap.hidden && optArchives.checked);

    if (!confirm(`복호화한 클라우드 동기화 자료를 현재 PC에 병합할까요? 더 최근에 수정한 로컬 항목은 유지됩니다.${overwriteSecretVault ? '\n⚠ 현재 보안 폴더를 클라우드 보안 폴더로 덮어씁니다.' : ''}`)) return;

    const done = await rpc('import', {
      raw: pendingRaw,
      apply: true,
      mode: 'update',
      duplicates: 'newer',
      restoreSettings,
      restoreSecretVault,
      overwriteSecretVault,
      restoreClosedTabs,
    });

    const notes = [`추가 ${done.added}개`, `갱신 ${done.updated}개`, `건너뜀 ${done.skipped}개`];
    if (done.extras?.recoveryAdded) notes.push(`복구본 +${done.extras.recoveryAdded}`);
    if (done.extras?.trashedFoldersAdded) notes.push(`휴지통 폴더 +${done.extras.trashedFoldersAdded}`);
    if (done.extras?.customCategoriesAdded) notes.push(`커스텀 카테고리 +${done.extras.customCategoriesAdded}`);
    if (done.extras?.settingsApplied) notes.push('설정·테마 적용');
    if (done.extras?.secretVaultApplied) notes.push('보안 폴더 복원');
    if (done.extras?.closedUrls?.length) {
      const merged = await mergeClosedNoteUrlsIntoFolder(done.extras.closedUrls, { prompt: false }).catch(() => ({ merged: 0 }));
      notes.push(merged.merged ? `닫은 탭.txt +${merged.merged}` : `닫은 탭 기록 ${done.extras.closedUrls.length}개 복원`);
    }

    if (restoreArchives && previewPassphrase) {
      let libCfg = await libraryConfig().catch(() => null);
      if (!libCfg?.handle) {
        resultEl.textContent = '오프라인 보관 페이지를 저장할 로컬 보관 폴더를 선택해 주세요…';
        libCfg = await connectLibrary();
      } else {
        await libraryPermission(libCfg, true);
      }
      const archRes = await pullCloudSyncArchives(config, previewPassphrase, {
        destDirHandle: libCfg.handle,
        onProgress: ({ current, total, title }) => {
          if (resultEl.isConnected) {
            resultEl.textContent = `오프라인 보관 페이지 복호화·저장 중 (${current}/${total}) · ${title}`;
          }
        },
      });
      notes.push(`오프라인 보관 페이지 내려받기 ${archRes.restored}개 / 유지 ${archRes.skipped}개`);
    }

    resetPullState();
    resultEl.textContent = `동기화 병합 완료 · ${notes.join(' · ')}`;
    await refreshInit();
    await onImported();
    toast('클라우드 동기화 전체 자료를 안전하게 병합했습니다.');
  });

  // Mount Google OAuth Drive section (when built with OAuth) and Saved-Link Deduplicator
  const driveSlot = $('#sync-drive-slot', root);
  const repeatsSlot = $('#sync-repeats-slot', root);
  let drivePendingRaw = null;
  const drivePreviewBox = $('#sync-drive-preview-box', root);
  const drivePreviewEl = $('#backup-preview', root);
  const driveMergeBtn = $('#backup-merge', root);

  if (showDriveUi) {
    mountDrive(driveSlot, async (text, label) => {
      drivePendingRaw = text;
      const res = await rpc('import', {
        raw: text,
        apply: false,
        mode: 'merge',
        duplicates: 'skip',
        restoreSettings: false,
        restoreSecretVault: true,
        restoreClosedTabs: true,
      });
      const extraText = summarizeExtraBits(res.extrasSummary);
      drivePreviewBox.hidden = false;
      drivePreviewEl.textContent = `Google Drive (${label}) · 전체 ${res.total}개 · 추가 ${res.added}개 · 건너뜀 ${res.skipped}개${extraText ? ` · 통합: ${extraText}` : ''}`;
      driveMergeBtn.disabled = !res.fits;
    });
    const mountedRepeats = driveSlot.querySelector('.sync-repeats');
    if (mountedRepeats) repeatsSlot.append(mountedRepeats);
  } else {
    driveSlot.innerHTML = `<p class="small muted">현재 설치된 <strong>로컬 전용 빌드</strong>는 Google Cloud OAuth 계정이 연결되어 있지 않습니다. 별도 OAuth 등록이나 API 설정 없이 왼쪽의 <strong>클라우드 폴더 종합 암호화 동기화</strong>(Google Drive 데스크톱 · OneDrive · iCloud 폴더 지정)로 오프라인 보관 페이지와 보안 폴더까지 모두 동기화할 수 있습니다.</p>
      <p class="small muted">개발자가 Google Cloud OAuth 클라이언트 ID를 포함해 빌드하면 이 영역에 Google 계정 로그인 버튼이 자동으로 활성화됩니다.</p>`;
    mountRepeats(repeatsSlot);
  }

  driveMergeBtn.onclick = runTask(async () => {
    if (!drivePendingRaw) return;
    if (!confirm('Google Drive에서 불러온 백업을 현재 자료에 병합할까요?')) return;
    const res = await rpc('import', {
      raw: drivePendingRaw,
      apply: true,
      mode: 'merge',
      duplicates: 'skip',
      restoreSettings: false,
      restoreSecretVault: true,
      restoreClosedTabs: true,
    });
    if (res.extras?.closedUrls?.length) {
      await mergeClosedNoteUrlsIntoFolder(res.extras.closedUrls, { prompt: false }).catch(() => {});
    }
    drivePendingRaw = null;
    driveMergeBtn.disabled = true;
    drivePreviewEl.textContent = `병합 완료 · 추가 ${res.added}개 · 건너뜀 ${res.skipped}개`;
    await refreshInit();
    await onImported();
    toast('Google Drive 백업을 병합했습니다.');
  });
}
