/**
 * @fileoverview Dedicated Backup & Restore UI module (`view=backup`).
 * Supports NIST/FIPS AES-256-GCM password-protected comprehensive backups
 * (all 9 data areas including recovery snapshots, trash, settings, custom categories,
 * seasonal theme, doubly-encrypted Secret Folder, closed-tab history, and optional
 * encrypted offline archive pages as a single `.zip` bundle or local folder mirror),
 * standard JSON backups, preview-before-restore, and local folder schedules.
 */

import { $, esc, rpc, toast, folderOptions, dateText, sizeText, download, fileName } from './ui.js';
import { LIMITS, validateBackup } from './core.js';
import {
  VAULT_CIPHER,
  VAULT_ITERATIONS,
  decryptVaultPayload,
  encryptVaultPayload,
  isEncryptedVault,
  passwordStrength,
} from './crypto-vault.js';
import {
  diskConfig,
  chooseDiskFolder,
  diskPermission,
  saveDiskBackup,
} from './local-backup.js';
import { connectLibrary, libraryConfig, libraryPermission } from './archive-library.js';
import {
  BACKUP_ARCHIVES_SUBDIR,
  buildComprehensiveZipBlob,
  mergeClosedNoteUrlsIntoFolder,
  pushEncryptedArchives,
  readArchiveLibrarySummary,
  readClosedNoteUrlsFromFolder,
  restoreArchivesFromZipBundle,
  unpackComprehensiveZipFile,
} from './archive-sync.js';

/**
 * Opens a modal dialog to save all normal-window tabs into a chosen or new folder.
 *
 * @param {{ folders: Array<object>, baseWindowId: number | null }} options
 */
export async function saveAllTabsFolder({ folders, baseWindowId }) {
  if (document.querySelector('.folder-dialog')) return null;

  const dialog = document.createElement('dialog');
  dialog.className = 'folder-dialog';
  dialog.innerHTML = `<form>
    <h2>전체 창 탭을 폴더로 저장</h2>
    <p>열려 있는 전체 일반 창의 웹(HTTP/HTTPS) 탭을 모두 저장합니다. 원래 탭은 닫히지 않으며 같은 주소도 각각 보관합니다.</p>
    <label>저장할 폴더
      <select id="tabs-folder-choice">
        <option value="">새 폴더 만들기</option>
        ${folderOptions(folders).replace('<option value="">미분류</option>', '')}
      </select>
    </label>
    <label id="tabs-folder-title-label">새 폴더 이름
      <input id="tabs-folder-title" maxlength="100" required>
    </label>
    <div class="toolbar">
      <button type="button" id="tabs-folder-cancel">취소</button>
      <button type="submit" class="primary">폴더에 저장</button>
    </div>
    <p class="small" id="tabs-folder-error" role="status"></p>
  </form>`;

  document.body.append(dialog);
  $('#tabs-folder-title', dialog).value = `전체 창 탭 · ${new Date().toLocaleString('ko-KR')}`;

  return new Promise(resolve => {
    let result = null;
    let busy = false;

    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    }, { once: true });

    $('#tabs-folder-cancel', dialog).onclick = () => {
      if (!busy) dialog.close();
    };
    dialog.addEventListener('cancel', event => {
      if (busy) event.preventDefault();
    });
    $('#tabs-folder-choice', dialog).onchange = () => {
      const existing = Boolean($('#tabs-folder-choice', dialog).value);
      $('#tabs-folder-title-label', dialog).hidden = existing;
      $('#tabs-folder-title', dialog).required = !existing;
    };
    $('form', dialog).onsubmit = async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      const data = {
        baseWindowId,
        folderId: $('#tabs-folder-choice', dialog).value,
        title: $('#tabs-folder-title', dialog).value,
      };
      const controls = [...dialog.querySelectorAll('input,select,button')];
      controls.forEach(el => { el.disabled = true; });
      try {
        result = await rpc('saveTabsToFolder', data);
        dialog.close();
      } catch (error) {
        if (dialog.isConnected) $('#tabs-folder-error', dialog).textContent = error.message;
      } finally {
        busy = false;
        controls.forEach(el => { el.disabled = false; });
      }
    };

    dialog.showModal();
    $('#tabs-folder-title', dialog).select();
  });
}

let pendingBackup;

/**
 * Triggers a full JSON backup to the connected local disk folder.
 *
 * @param {() => Promise<void>} refreshInit
 * @param {boolean} [retry]
 */
export function fullDiskBackup(refreshInit, retry = false) {
  if (pendingBackup) return pendingBackup;
  pendingBackup = (async () => {
    try {
      const config = await diskConfig();
      if (config?.handle && await config.handle.queryPermission({ mode: 'readwrite' }) !== 'granted') {
        await diskPermission(config, true);
      } else if (!config?.handle) {
        if (!retry) throw new Error('로컬 백업 폴더를 먼저 연결해주세요.');
        await chooseDiskFolder();
      }
      const saved = await rpc('fullDiskBackup', { retry });
      if (saved) {
        toast(`백업 파일 저장·검증 완료: ${saved.name}${saved.warning ? ` · ${saved.warning}` : ''}`);
      }
    } finally {
      await refreshInit();
    }
  })().finally(() => { pendingBackup = null; });
  return pendingBackup;
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function formatExtrasSummary(summary) {
  if (!summary) return '';
  const bits = [];
  if (summary.recovery) bits.push(`복구본 ${summary.recovery}개`);
  if (summary.trashedRecovery) bits.push(`휴지통 복구본 ${summary.trashedRecovery}개`);
  if (summary.trashedFolders) bits.push(`휴지통 폴더 ${summary.trashedFolders}개`);
  if (summary.hasSettings) bits.push('설정·테마');
  if (summary.customCategories) bits.push(`커스텀 카테고리 ${summary.customCategories}개`);
  if (summary.hasSecretVault) bits.push('보안 폴더(암호화)');
  if (summary.closedUrls) bits.push(`닫은 탭 기록 ${summary.closedUrls}개`);
  if (summary.archiveEntries) bits.push(`오프라인 보관함 목록 ${summary.archiveEntries}개`);
  return bits.join(' · ');
}

/**
 * Mounts the dedicated Backup & Restore workspace into `root`.
 *
 * @param {HTMLElement} root
 * @param {object} options
 */
export async function mountBackupTools(root, {
  beginOpen,
  refreshInit,
  onImported = async () => {},
  settings = {},
  backupFailed: initialBackupFailed = false,
  used = 0,
  limit = LIMITS.data,
}) {
  let raw = null;
  let pendingEncryptedRaw = null;
  let pendingEncryptedLabel = '';
  let pendingZipBundle = null;
  let unlockedPassphrase = '';
  let fileVersion = 0;
  let config = await diskConfig();
  let busy = false;
  let hasBackupFailed = initialBackupFailed;
  let currentSettings = { ...settings };

  const [archiveInfoInitial, closedInfoInitial] = await Promise.all([
    readArchiveLibrarySummary({ prompt: false }).catch(() => ({ connected: false, granted: false, manifest: null })),
    readClosedNoteUrlsFromFolder({ prompt: false }).catch(() => ({ connected: false, granted: false, urls: [] })),
  ]);

  if (!root.isConnected) return;

  const intervalLabel = currentSettings.backupInterval === 'daily'
    ? '매일 자동 백업'
    : currentSettings.backupInterval === 'weekly'
      ? '매주 자동 백업'
      : '자동 백업 꺼짐';

  const archiveBadgeText = archiveInfoInitial.manifest
    ? `연결됨 (${archiveInfoInitial.manifest.entryCount}개 · ${sizeText(archiveInfoInitial.manifest.totalBytes)})`
    : archiveInfoInitial.connected
      ? '연결됨 (권한 확인 필요)'
      : '미연결';

  const closedBadgeText = closedInfoInitial.granted
    ? `연결됨 (${closedInfoInitial.urls.length}개 URL)`
    : closedInfoInitial.connected
      ? '연결됨 (권한 확인 필요)'
      : '대기열·최근 세션 자동 포함';

  root.innerHTML = `<div class="backup-summary-bar panel">
    <div class="backup-summary-item">
      <span class="card-kicker">STORAGE</span>
      <strong>${esc(sizeText(used))} / ${esc(sizeText(limit))}</strong>
    </div>
    <div class="backup-summary-item">
      <span class="card-kicker">ENCRYPTION STANDARD</span>
      <strong>${esc(VAULT_CIPHER)} · 600K PBKDF2</strong>
    </div>
    <div class="backup-summary-item">
      <span class="card-kicker">LOCAL FOLDER</span>
      <strong id="disk-summary-name">${esc(config ? config.name : '연결 안 됨')}</strong>
    </div>
    <div class="backup-summary-item">
      <span class="card-kicker">SCHEDULE</span>
      <strong id="disk-summary-schedule">${esc(intervalLabel)}</strong>
    </div>
    <div class="toolbar">
      <button data-action="export">일반 종합 JSON 내보내기</button>
      <button data-action="export-txt">URL 목록 TXT</button>
    </div>
  </div>

  <div class="backup-grid">
    <div class="settings-col">
      <section class="panel settings-card" id="backup-vault-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">COMPREHENSIVE ENCRYPTED BACKUP</span>
            <h2>종합 암호화 백업 만들기</h2>
          </div>
          <span class="pill">AES-256-GCM</span>
        </div>
        <p class="small muted">링크 · 즐겨찾기 · 북마크 · 카테고리 · 탭 묶음 · 폴더(휴지통 포함) · 복구본(휴지통 포함) · 설정 · 시즌 테마를 <strong>AES-256-GCM + PBKDF2-SHA-256 (${VAULT_ITERATIONS.toLocaleString()}회)</strong>로 한 번에 암호화합니다.</p>
        <div class="sub-box">
          <strong>추가 포함 범위 (전체 통합)</strong>
          <label class="check" style="margin-top:6px"><input id="vault-inc-secret" type="checkbox" checked>보안 폴더 포함 (이미 AES-256-GCM 이중 암호화된 상태로 안전 포함)</label>
          <label class="check"><input id="vault-inc-closed" type="checkbox" checked>최근 닫은 탭 기록 포함 · <span class="muted">${esc(closedBadgeText)}</span></label>
          <label class="check"><input id="vault-inc-archives" type="checkbox" ${archiveInfoInitial.connected ? 'checked' : ''}>오프라인 보관 페이지 실물 파일 포함 (HTML·이미지·영상·메모·암호 금고) · <span class="muted">${esc(archiveBadgeText)}</span></label>
          <p class="small muted" style="margin-top:4px">오프라인 보관 페이지가 포함되면 다운로드 시 단일 <code>.zip</code> 암호화 패키지로 묶이고, 연결 폴더 저장 시 <code>${BACKUP_ARCHIVES_SUBDIR}/</code>에 변경분만 증분 암호화 저장됩니다.</p>
        </div>
        <form id="vault-export-form" autocomplete="off">
          <label>암호화 비밀번호 (길이 제한 없음 · 자유 입력)
            <input id="vault-pass" type="password" minlength="1" maxlength="512" autocomplete="new-password" placeholder="복원 시 필요한 비밀번호 입력 (PIN·짧은 암호 가능)">
          </label>
          <label>비밀번호 다시 입력
            <input id="vault-pass-confirm" type="password" minlength="1" maxlength="512" autocomplete="new-password" placeholder="비밀번호 확인">
          </label>
          <div id="vault-strength" class="status-banner small">원하는 비밀번호를 자유롭게 입력하세요 (길이 제한 없음).</div>
          <p class="small muted">주의: 비밀번호는 어디에도 저장되지 않습니다. 분실하면 암호화 백업을 복구할 수 없습니다.</p>
          <div class="toolbar">
            <button type="submit" id="vault-download" class="primary">암호화 종합 백업 다운로드</button>
            <button type="button" id="vault-disk-save">연결 폴더에 암호화 백업</button>
          </div>
          <p id="vault-export-status" class="small muted" role="status" aria-live="polite"></p>
        </form>
      </section>

      <section class="panel settings-card" id="backup-file-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">RESTORE &amp; IMPORT</span>
            <h2>백업 파일 불러오기 · 복원</h2>
          </div>
          <span class="pill">JSON · ZIP 지원</span>
        </div>
        <p class="small muted">암호화 종합 백업(<code>.zip</code> / <code>.json</code>)과 일반 JSON 백업(구버전 v1.0~v1.34 포함)을 모두 복원할 수 있습니다.</p>
        <label>백업 파일 선택 (.json 또는 .zip)
          <input id="backup-file" type="file" accept="application/json,.json,.zip,application/zip">
        </label>

        <div id="backup-unlock-box" class="sub-box" hidden>
          <strong>🔒 암호화된 백업 파일입니다</strong>
          <p class="small muted">설정했던 비밀번호를 입력해 AES-256-GCM 무결성 검증 및 복호화를 진행하세요.</p>
          <div class="inline-form" style="margin-top:10px">
            <input id="backup-unlock-pass" type="password" maxlength="512" autocomplete="off" placeholder="복호화 비밀번호 입력">
            <button type="button" id="backup-unlock-btn" class="primary">잠금 해제</button>
          </div>
        </div>

        <div id="backup-preview" aria-live="polite"></div>

        <div id="backup-import-options" class="sub-box" hidden>
          <div class="form-row">
            <label>가져오기 방식
              <select id="backup-mode">
                <option value="merge">병합 · 기존 항목 유지</option>
                <option value="update">같은 항목만 더 최근 내용으로 갱신</option>
              </select>
            </label>
            <label>같은 URL 처리
              <select id="backup-duplicates">
                <option value="skip">건너뛰기</option>
                <option value="keep">둘 다 보관</option>
                <option value="newer">더 최근 내용으로 갱신</option>
              </select>
            </label>
          </div>
          <div id="backup-extras-checks" hidden style="margin-top:8px">
            <label class="check" id="backup-opt-settings-wrap" hidden><input id="backup-opt-settings" type="checkbox" checked>설정 · 커스텀 카테고리 · 시즌 테마도 함께 복원</label>
            <label class="check" id="backup-opt-secret-wrap" hidden><input id="backup-opt-secret" type="checkbox" checked>보안 폴더(암호화 볼트) 함께 복원</label>
            <label class="check" id="backup-opt-secret-overwrite-wrap" hidden><input id="backup-opt-secret-overwrite" type="checkbox">⚠ 이 PC에 이미 다른 보안 폴더가 있습니다 — 백업의 보안 폴더로 덮어쓰기</label>
            <label class="check" id="backup-opt-closed-wrap" hidden><input id="backup-opt-closed" type="checkbox" checked>최근 닫은 탭 기록 함께 복원</label>
            <label class="check" id="backup-opt-archives-wrap" hidden><input id="backup-opt-archives" type="checkbox" checked>ZIP 안의 오프라인 보관 페이지 실물 파일도 함께 복원</label>
          </div>
          <p class="small muted">이 PC에서 더 최근에 수정한 항목은 덮어쓰지 않으며, 파일에 없는 기존 자료도 지우지 않습니다.</p>
        </div>

        <div id="backup-restore-options" class="sub-box" hidden>
          <label>복원할 범위
            <select id="backup-scope"></select>
          </label>
          <label class="check"><input id="backup-dedupe" type="checkbox">백업 안의 중복 URL 합치기</label>
          <label class="check"><input id="backup-skip-open" type="checkbox" checked>이미 열린 URL 건너뛰기</label>
          <p class="small muted">휴지통 항목은 복원에서 제외됩니다. 첫 20개 이후에는 계속 열기 확인 창이 표시됩니다.</p>
        </div>

        <div class="toolbar">
          <button id="backup-merge" disabled>미리보기 확인 후 복원</button>
          <button id="backup-restore" class="primary" disabled>백업의 탭 바로 열기</button>
        </div>
      </section>
    </div>

    <div class="settings-col">
      <section class="panel settings-card" id="backup-disk-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">LOCAL FOLDER &amp; SCHEDULE</span>
            <h2>로컬 백업 폴더 및 자동 예약</h2>
          </div>
        </div>
        <p class="small muted">지정한 로컬 폴더에 종합 백업 파일(링크·폴더·묶음·복구본·휴지통·설정·보안 폴더 암호화본·닫은 탭 대기열)을 누적 저장합니다. 이전 백업 파일은 자동으로 삭제하지 않습니다.</p>
        <p id="disk-status" class="small status-banner"></p>
        <label>자동 예약 백업 주기
          <select id="backup-interval">
            <option value="off">끄기</option>
            <option value="daily">매일 자동 백업</option>
            <option value="weekly">매주 자동 백업</option>
          </select>
        </label>
        <div class="toolbar">
          <button id="disk-connect">백업 폴더 선택</button>
          <button id="disk-allow">폴더 접근 허용</button>
          <button id="disk-save" class="primary">폴더에 전체 백업</button>
          <button id="disk-incremental">변경분만 추가 백업</button>
        </div>
      </section>

      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">DEDICATED WORKSPACES</span>
            <h2>관련 전문 관리 메뉴</h2>
          </div>
        </div>
        <p class="small muted">목적별로 화면을 분리해 실수를 줄이고 원하는 작업만 집중해서 처리할 수 있습니다.</p>
        <div class="about-legal-list">
          <div class="about-legal-row">
            <div>
              <strong>동기화</strong>
              <p class="small muted">클라우드 폴더 암호화 동기화(오프라인 보관함 포함) · Google Drive · 중복 정리</p>
            </div>
            <button type="button" data-action="go-sync">열기</button>
          </div>
          <div class="about-legal-row">
            <div>
              <strong>마이그레이션</strong>
              <p class="small muted">새 PC 이전 패키지 · 다른 브라우저 북마크 가져오기 · 보관 폴더 이동</p>
            </div>
            <button type="button" data-action="go-migration">열기</button>
          </div>
          <div class="about-legal-row">
            <div>
              <strong>권한 관리</strong>
              <p class="small muted">브라우저 선택 권한 및 연결 폴더 접근 상태 조회·허용·해제</p>
            </div>
            <button type="button" data-action="go-permissions">열기</button>
          </div>
          <div class="about-legal-row">
            <div>
              <strong>데이터 파쇄</strong>
              <p class="small muted">휴지통 비우기 · 로컬 백업 난수 덮어쓰기 파쇄 · 브라우저 데이터 초기화</p>
            </div>
            <button type="button" data-action="go-shred" class="danger">열기</button>
          </div>
        </div>
      </section>
    </div>
  </div>`;

  const updateDiskStatus = () => {
    const label = config
      ? `연결 폴더: ${config.name} · ${config.lastSaved ? `마지막 백업 ${dateText(config.lastSaved)}` : '아직 이 폴더에 백업하지 않았습니다.'}`
      : '연결된 로컬 백업 폴더가 없습니다.';
    $('#disk-status', root).textContent = label;
    const summaryName = $('#disk-summary-name', root);
    if (summaryName) summaryName.textContent = config ? config.name : '연결 안 됨';
  };

  const updateScheduleSummary = value => {
    const summarySchedule = $('#disk-summary-schedule', root);
    if (!summarySchedule) return;
    summarySchedule.textContent = value === 'daily'
      ? '매일 자동 백업'
      : value === 'weekly'
        ? '매주 자동 백업'
        : '자동 백업 꺼짐';
  };

  updateDiskStatus();

  const passInput = $('#vault-pass', root);
  const passConfirm = $('#vault-pass-confirm', root);
  const strengthEl = $('#vault-strength', root);
  const exportStatus = $('#vault-export-status', root);

  const paintStrength = () => {
    const info = passwordStrength(passInput.value);
    strengthEl.textContent = `비밀번호 강도: ${info.label} · ${info.hint}`;
  };
  passInput.addEventListener('input', paintStrength);

  const readValidatedPassphrase = () => {
    const pass = passInput.value;
    if (!pass.length) throw new Error('암호화 비밀번호를 입력하세요.');
    if (pass !== passConfirm.value) throw new Error('두 비밀번호가 서로 일치하지 않습니다.');
    return pass;
  };

  const collectAndEncryptSnapshot = async passphrase => {
    const includeSecretVault = $('#vault-inc-secret', root).checked;
    const includeClosedTabs = $('#vault-inc-closed', root).checked;
    const includeArchives = $('#vault-inc-archives', root).checked;

    const closedInfo = includeClosedTabs
      ? await readClosedNoteUrlsFromFolder({ prompt: true }).catch(() => ({ urls: [] }))
      : { urls: [] };
    const archiveInfo = includeArchives
      ? await readArchiveLibrarySummary({ prompt: true }).catch(() => ({ handle: null, manifest: null }))
      : { handle: null, manifest: null };

    const sealed = await rpc('export', {
      includeSecretVault,
      includeClosedTabs,
      closedNoteUrls: closedInfo.urls,
      archiveManifest: archiveInfo.manifest,
    });
    const envelope = await encryptVaultPayload(JSON.stringify(sealed), passphrase, { purpose: 'backup' });
    return {
      envelope,
      includeArchives,
      archiveHandle: archiveInfo.handle,
      archiveCount: archiveInfo.manifest?.entryCount || 0,
    };
  };

  $('#vault-export-form', root).onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const btn = $('#vault-download', root);
    busy = true;
    btn.disabled = true;
    exportStatus.textContent = 'AES-256-GCM 키 유도 및 종합 암호화 중…';
    try {
      const pass = readValidatedPassphrase();
      const { envelope, includeArchives, archiveHandle, archiveCount } = await collectAndEncryptSnapshot(pass);
      const vaultJsonText = JSON.stringify(envelope);
      if (includeArchives && archiveHandle && archiveCount > 0) {
        exportStatus.textContent = `오프라인 보관 페이지 ${archiveCount}개 암호화 패키징 중…`;
        const zipRes = await buildComprehensiveZipBlob({
          vaultJsonText,
          passphrase: pass,
          sourceDirHandle: archiveHandle,
          includeArchives: true,
          onProgress: ({ current, total, title }) => {
            if (exportStatus.isConnected) {
              exportStatus.textContent = `오프라인 보관 페이지 암호화 중 (${current}/${total}) · ${title}`;
            }
          },
        });
        downloadBlob(zipRes.blob, fileName('url-drawer-full-vault', 'zip'));
        exportStatus.textContent = `종합 암호화 ZIP 백업 완료 (${sizeText(zipRes.size)} · 오프라인 보관 페이지 ${zipRes.archiveCount}개 포함${zipRes.failed.length ? ` · 실패 ${zipRes.failed.length}개` : ''})`;
      } else {
        download(vaultJsonText, fileName('url-drawer-vault'));
        exportStatus.textContent = 'AES-256-GCM 종합 암호화 백업 파일 다운로드를 시작했습니다.';
      }
      passInput.value = '';
      passConfirm.value = '';
      paintStrength();
      toast('종합 암호화 백업 파일을 생성했습니다.');
    } catch (error) {
      exportStatus.textContent = error.message;
      toast(error.message, true);
    } finally {
      busy = false;
      if (btn.isConnected) btn.disabled = false;
    }
  };

  $('#vault-disk-save', root).onclick = async event => {
    event.stopPropagation();
    if (busy) return;
    const btn = event.currentTarget;
    busy = true;
    btn.disabled = true;
    exportStatus.textContent = '암호화 후 로컬 폴더에 저장하는 중…';
    try {
      const pass = readValidatedPassphrase();
      if (!config?.handle) config = await chooseDiskFolder();
      await diskPermission(config, true);
      const { envelope, includeArchives, archiveHandle, archiveCount } = await collectAndEncryptSnapshot(pass);
      const saved = await saveDiskBackup(config, envelope, { prefix: 'url-drawer-vault' });
      let archiveNote = '';
      if (includeArchives && archiveHandle && archiveCount > 0) {
        exportStatus.textContent = `오프라인 보관 페이지 ${archiveCount}개 증분 암호화 저장 중…`;
        const archRes = await pushEncryptedArchives(config.handle, pass, {
          sourceDirHandle: archiveHandle,
          subdir: BACKUP_ARCHIVES_SUBDIR,
          onProgress: ({ current, total, title }) => {
            if (exportStatus.isConnected) {
              exportStatus.textContent = `오프라인 보관 페이지 저장 중 (${current}/${total}) · ${title}`;
            }
          },
        });
        archiveNote = ` · 오프라인 보관 페이지 저장 ${archRes.uploaded}개 / 유지 ${archRes.skipped}개`;
      }
      config = await diskConfig();
      updateDiskStatus();
      passInput.value = '';
      passConfirm.value = '';
      paintStrength();
      exportStatus.textContent = `암호화 백업 저장 완료: ${saved.name} (${sizeText(saved.size)})${archiveNote}`;
      toast(`암호화 백업 저장 완료: ${saved.name}`);
    } catch (error) {
      if (error.name !== 'AbortError') {
        exportStatus.textContent = error.message;
        toast(error.message, true);
      }
    } finally {
      busy = false;
      if (btn.isConnected) btn.disabled = false;
    }
  };

  const interval = $('#backup-interval', root);
  const duplicates = $('#backup-duplicates', root);
  interval.value = ['daily', 'weekly'].includes(currentSettings.backupInterval) ? currentSettings.backupInterval : 'off';
  duplicates.value = ['keep', 'newer'].includes(currentSettings.duplicatePolicy) ? currentSettings.duplicatePolicy : 'skip';

  const allow = $('#disk-allow', root);
  function paintBackup(failed) {
    hasBackupFailed = failed;
    allow.textContent = failed ? '폴더 접근 허용 후 백업 재시도' : '폴더 접근 허용';
  }
  paintBackup(hasBackupFailed);

  interval.addEventListener('backup-status', async event => {
    paintBackup(event.detail.failed);
    if (!busy) {
      interval.value = event.detail.interval || 'off';
      updateScheduleSummary(interval.value);
    }
    try {
      config = await diskConfig();
      updateDiskStatus();
    } catch (error) {
      toast(error.message, true);
    }
  });

  const task = fn => async event => {
    event.stopPropagation();
    if (busy) return;
    busy = true;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await fn();
    } catch (error) {
      if (error.name !== 'AbortError') toast(error.message, true);
    } finally {
      busy = false;
      if (button.isConnected) button.disabled = false;
    }
  };

  $('#disk-connect', root).onclick = task(async () => {
    config = await chooseDiskFolder();
    updateDiskStatus();
    toast(`백업 폴더를 연결했습니다: ${config.name}`);
  });
  allow.onclick = task(async () => {
    if (hasBackupFailed) return fullDiskBackup(refreshInit, true);
    await diskPermission(config, true);
    toast('로컬 백업 폴더 접근을 허용했습니다.');
  });
  $('#disk-save', root).onclick = task(() => fullDiskBackup(refreshInit));
  $('#disk-incremental', root).onclick = task(async () => {
    await diskPermission(config, true);
    const data = await rpc('export', { incremental: true });
    const saved = await saveDiskBackup(config, data);
    config = await diskConfig();
    updateDiskStatus();
    toast(`변경분 ${data.records.length}개 저장 완료: ${saved.name}${saved.warning ? ` · ${saved.warning}` : ''}`);
  });

  interval.onchange = async () => {
    const previous = currentSettings.backupInterval || 'off';
    interval.disabled = true;
    try {
      if (interval.value !== 'off') {
        if (!config?.handle) config = await chooseDiskFolder();
        await diskPermission(config, true);
      }
      currentSettings = await rpc('settings', { backupInterval: interval.value });
      updateDiskStatus();
      updateScheduleSummary(interval.value);
      await refreshInit();
      toast(interval.value === 'off' ? '자동 예약 백업을 껐습니다.' : '자동 예약 백업 주기를 저장했습니다.');
    } catch (error) {
      interval.value = previous;
      updateScheduleSummary(previous);
      if (error.name !== 'AbortError') toast(error.message, true);
    } finally {
      interval.disabled = false;
    }
  };

  duplicates.onchange = async () => {
    const previous = currentSettings.duplicatePolicy || 'skip';
    duplicates.disabled = true;
    try {
      currentSettings = await rpc('settings', { duplicatePolicy: duplicates.value });
      if (raw) await refreshImportPreview();
      await refreshInit();
      toast('중복 URL 처리 방식을 저장했습니다.');
    } catch (error) {
      duplicates.value = previous;
      toast(error.message, true);
    } finally {
      duplicates.disabled = false;
    }
  };

  const extrasChecksBox = $('#backup-extras-checks', root);
  const optSettingsWrap = $('#backup-opt-settings-wrap', root);
  const optSettings = $('#backup-opt-settings', root);
  const optSecretWrap = $('#backup-opt-secret-wrap', root);
  const optSecret = $('#backup-opt-secret', root);
  const optSecretOverwriteWrap = $('#backup-opt-secret-overwrite-wrap', root);
  const optSecretOverwrite = $('#backup-opt-secret-overwrite', root);
  const optClosedWrap = $('#backup-opt-closed-wrap', root);
  const optClosed = $('#backup-opt-closed', root);
  const optArchivesWrap = $('#backup-opt-archives-wrap', root);
  const optArchives = $('#backup-opt-archives', root);

  const resetRestore = () => {
    raw = null;
    pendingEncryptedRaw = null;
    pendingEncryptedLabel = '';
    pendingZipBundle = null;
    unlockedPassphrase = '';
    $('#backup-unlock-box', root).hidden = true;
    $('#backup-unlock-pass', root).value = '';
    $('#backup-import-options', root).hidden = true;
    $('#backup-restore-options', root).hidden = true;
    extrasChecksBox.hidden = true;
    optSettingsWrap.hidden = true;
    optSecretWrap.hidden = true;
    optSecretOverwriteWrap.hidden = true;
    optClosedWrap.hidden = true;
    optArchivesWrap.hidden = true;
    $('#backup-merge', root).disabled = true;
    $('#backup-restore', root).disabled = true;
  };

  window.addEventListener('pagehide', () => { unlockedPassphrase = ''; }, { once: true });

  const refreshImportPreview = async (label = '') => {
    const result = await rpc('import', {
      raw,
      apply: false,
      mode: $('#backup-mode', root).value,
      duplicates: $('#backup-duplicates', root).value,
      restoreSettings: optSettings.checked,
      restoreSecretVault: optSecret.checked,
      overwriteSecretVault: optSecretOverwrite.checked,
      restoreClosedTabs: optClosed.checked,
    });
    const modeNote = result.kind === 'incremental'
      ? `변경분 백업 · 삭제 참고 ${result.removedIds}개(기존 자료 유지)`
      : result.legacy ? '이전 버전 백업' : '무결성 검증 완료';
    const prefix = label ? `${label} · ` : '';
    const extraText = formatExtrasSummary(result.extrasSummary);
    const zipArchiveCount = pendingZipBundle?.hasArchives ? Number(pendingZipBundle.manifest?.archiveCount || 0) : 0;
    const zipText = zipArchiveCount ? ` · ZIP 오프라인 보관 페이지 ${zipArchiveCount}개 포함` : '';
    $('#backup-preview', root).textContent = `${prefix}${modeNote} · 전체 ${result.total}개 · 추가 ${result.added}개 · 갱신 ${result.updated}개 · 건너뜀 ${result.skipped}개${extraText ? ` · 통합 포함: ${extraText}` : ''}${zipText}${result.fits ? '' : ' · 브라우저 저장 공간 상한을 초과합니다.'}`;

    const summary = result.extrasSummary || {};
    const hasSecret = Boolean(summary.hasSecretVault);
    const secretConflict = result.extras?.secretVaultStatus === 'conflict';
    optSettingsWrap.hidden = !(summary.hasSettings || summary.hasSeasonTheme || summary.customCategories);
    optSecretWrap.hidden = !hasSecret || secretConflict;
    optSecretOverwriteWrap.hidden = !secretConflict;
    if (!secretConflict) optSecretOverwrite.checked = false;
    optClosedWrap.hidden = !summary.closedUrls;
    optArchivesWrap.hidden = !pendingZipBundle?.hasArchives;
    extrasChecksBox.hidden = optSettingsWrap.hidden && optSecretWrap.hidden && optSecretOverwriteWrap.hidden && optClosedWrap.hidden && optArchivesWrap.hidden;

    $('#backup-merge', root).disabled = !result.fits;
    return result;
  };

  const inspectBackupText = async (text, label = '', { keepZip = false } = {}) => {
    const version = ++fileVersion;
    const savedZip = keepZip ? pendingZipBundle : null;
    const savedPass = keepZip ? unlockedPassphrase : '';
    resetRestore();
    if (keepZip) {
      pendingZipBundle = savedZip;
      unlockedPassphrase = savedPass;
    }
    if (isEncryptedVault(text)) {
      pendingEncryptedRaw = text;
      pendingEncryptedLabel = label || '암호화 백업';
      $('#backup-unlock-box', root).hidden = false;
      $('#backup-preview', root).textContent = `🔒 AES-256-GCM 암호화 백업이 감지되었습니다.${savedZip?.hasArchives ? ` (오프라인 보관 페이지 ${savedZip.manifest?.archiveCount || 0}개 포함 ZIP)` : ''} 비밀번호를 입력해 잠금을 해제하세요.`;
      $('#backup-unlock-pass', root).focus();
      return;
    }
    try {
      const peek = JSON.parse(text);
      if (peek?.app === 'url-drawer' && peek?.schemaVersion === 2) {
        throw new Error('PC 이전(마이그레이션) 전용 파일입니다. 왼쪽 마이그레이션 탭에서 가져오세요.');
      }
    } catch (error) {
      if (error?.message?.includes('마이그레이션')) throw error;
    }
    const records = validateBackup(text);
    const active = records.filter(r => !r.deletedAt);
    const groups = active.filter(r => r.type === 'group');
    const folders = active.filter(r => r.type === 'folder');
    raw = text;
    await refreshImportPreview(label);
    if (!root.isConnected || version !== fileVersion) return;
    $('#backup-import-options', root).hidden = false;
    const scope = $('#backup-scope', root);
    const links = active.filter(r => r.type === 'link').length;
    scope.innerHTML = `<option value="all">휴지통 제외 전체</option>
      ${links ? `<option value="links">저장 링크 전체 (${links}개)</option>` : ''}
      ${folders.map(f => `<option value="folder:${esc(f.id)}">폴더 · ${esc(f.title)}</option>`).join('')}
      ${groups.map(g => `<option value="group:${esc(g.id)}">탭 묶음 · ${esc(g.title)} (${g.tabs.length}개)</option>`).join('')}`;
    $('#backup-restore-options', root).hidden = false;
    $('#backup-restore', root).disabled = !links && !groups.length;
  };

  const unlockEncryptedBackup = async () => {
    if (!pendingEncryptedRaw) return;
    const btn = $('#backup-unlock-btn', root);
    const passEl = $('#backup-unlock-pass', root);
    const pass = passEl.value;
    if (!pass) {
      toast('복호화 비밀번호를 입력하세요.', true);
      passEl.focus();
      return;
    }
    btn.disabled = true;
    $('#backup-preview', root).textContent = 'AES-256-GCM 복호화 및 무결성 검증 중…';
    try {
      const decrypted = await decryptVaultPayload(pendingEncryptedRaw, pass);
      if (decrypted.purpose === 'migration') {
        throw new Error('PC 이전(마이그레이션) 전용 암호화 파일입니다. 마이그레이션 탭에서 가져오세요.');
      }
      unlockedPassphrase = pass;
      const label = `${pendingEncryptedLabel} (AES-256 복호화 완료)`;
      await inspectBackupText(decrypted.plaintext, label, { keepZip: Boolean(pendingZipBundle) });
      toast('비밀번호 확인 및 복호화에 성공했습니다.');
    } catch (error) {
      $('#backup-preview', root).textContent = error.message;
      toast(error.message, true);
    } finally {
      if (btn.isConnected) btn.disabled = false;
    }
  };

  $('#backup-unlock-btn', root).onclick = unlockEncryptedBackup;
  $('#backup-unlock-pass', root).addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      unlockEncryptedBackup();
    }
  });

  $('#backup-mode', root).onchange = () => {
    if (raw) refreshImportPreview().catch(error => toast(error.message, true));
  };

  $('#backup-file', root).onchange = async event => {
    const file = event.target.files[0];
    resetRestore();
    $('#backup-preview', root).textContent = '';
    if (!file) return;
    const isZip = file.name.toLowerCase().endsWith('.zip') || file.type === 'application/zip';
    try {
      if (isZip) {
        $('#backup-preview', root).textContent = '종합 백업 ZIP 패키지를 읽고 있습니다…';
        const bundle = await unpackComprehensiveZipFile(file);
        pendingZipBundle = bundle;
        await inspectBackupText(bundle.vaultJsonText, file.name, { keepZip: true });
        return;
      }
      if (file.size > LIMITS.backup * 1.5) {
        $('#backup-preview', root).textContent = '파일 크기가 백업 상한을 초과했습니다.';
        return;
      }
      await inspectBackupText(await file.text(), file.name);
    } catch (error) {
      if (root.isConnected) {
        $('#backup-preview', root).textContent = error.message;
        toast(error.message, true);
      }
    }
  };

  $('#backup-merge', root).onclick = task(async () => {
    if (!raw) return;
    const mode = $('#backup-mode', root).value;
    const duplicateMode = $('#backup-duplicates', root).value;
    const restoreSettings = !optSettingsWrap.hidden && optSettings.checked;
    const restoreSecretVault = optSecretWrap.hidden ? optSecretOverwrite.checked : optSecret.checked;
    const overwriteSecretVault = !optSecretOverwriteWrap.hidden && optSecretOverwrite.checked;
    const restoreClosedTabs = optClosedWrap.hidden ? true : optClosed.checked;
    const restoreArchives = Boolean(pendingZipBundle?.hasArchives && !optArchivesWrap.hidden && optArchives.checked);

    const message = mode === 'update'
      ? `미리보기한 백업을 현재 자료에 병합할까요? 같은 항목 중 백업이 더 최근인 경우만 갱신하고, 백업에 없는 기존 자료는 유지합니다.${overwriteSecretVault ? '\n⚠ 현재 보안 폴더를 백업의 보안 폴더로 덮어씁니다.' : ''}`
      : `미리보기한 백업을 현재 자료에 병합할까요? 기존 항목은 덮어쓰지 않고 유지합니다.${overwriteSecretVault ? '\n⚠ 현재 보안 폴더를 백업의 보안 폴더로 덮어씁니다.' : ''}`;
    if (!confirm(message)) return;

    const result = await rpc('import', {
      raw,
      apply: true,
      mode,
      duplicates: duplicateMode,
      restoreSettings,
      restoreSecretVault,
      overwriteSecretVault,
      restoreClosedTabs,
    });

    const notes = [`추가 ${result.added}개`, `갱신 ${result.updated}개`, `건너뜀 ${result.skipped}개`];
    if (result.extras?.recoveryAdded) notes.push(`복구본 +${result.extras.recoveryAdded}`);
    if (result.extras?.trashedFoldersAdded) notes.push(`휴지통 폴더 +${result.extras.trashedFoldersAdded}`);
    if (result.extras?.customCategoriesAdded) notes.push(`커스텀 카테고리 +${result.extras.customCategoriesAdded}`);
    if (result.extras?.settingsApplied) notes.push('설정·테마 복원');
    if (result.extras?.secretVaultApplied) notes.push('보안 폴더 복원');
    if (result.extras?.closedUrls?.length) {
      const merged = await mergeClosedNoteUrlsIntoFolder(result.extras.closedUrls, { prompt: false }).catch(() => ({ merged: 0 }));
      notes.push(merged.merged ? `닫은 탭.txt +${merged.merged}` : `닫은 탭 기록 ${result.extras.closedUrls.length}개 복원`);
    }

    if (restoreArchives && pendingZipBundle && unlockedPassphrase) {
      let libCfg = await libraryConfig().catch(() => null);
      if (!libCfg?.handle) {
        $('#backup-preview', root).textContent = '오프라인 보관 페이지를 복원할 폴더를 선택해 주세요…';
        libCfg = await connectLibrary();
      } else {
        await libraryPermission(libCfg, true);
      }
      const archRes = await restoreArchivesFromZipBundle(pendingZipBundle, unlockedPassphrase, {
        destDirHandle: libCfg.handle,
        onProgress: ({ current, total, title }) => {
          if (root.isConnected) {
            $('#backup-preview', root).textContent = `오프라인 보관 페이지 복원 중 (${current}/${total}) · ${title}`;
          }
        },
      });
      notes.push(`오프라인 보관 페이지 복원 ${archRes.restored}개 / 유지 ${archRes.skipped}개`);
    }

    $('#backup-preview', root).textContent = `복원 완료 · ${notes.join(' · ')}`;
    resetRestore();
    $('#backup-file', root).value = '';
    await refreshInit();
    await onImported();
    toast('종합 백업을 안전하게 복원했습니다.');
  });

  $('#backup-restore', root).onclick = task(async () => {
    if (!raw) return;
    const plan = await rpc('backupTabs', {
      raw,
      scope: $('#backup-scope', root).value,
      dedupe: $('#backup-dedupe', root).checked,
    });
    if (!plan.tabs.length) throw new Error('선택한 범위에 복원할 웹 URL이 없습니다.');
    await beginOpen(plan.tabs, { restore: true, skipExisting: $('#backup-skip-open', root).checked });
  });
}
