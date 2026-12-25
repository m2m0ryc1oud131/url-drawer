/**
 * @fileoverview PC Migration UI module (supports AES-256-GCM encrypted & standard packages
 * covering links, groups, folders, trash, recoveries, settings, categories, theme,
 * doubly-encrypted Secret Folder, closed-tab history, and archive metadata).
 */

import { $, rpc, toast, download, fileName, sizeText } from './ui.js';
import { LIMITS } from './core.js';
import {
  decryptVaultPayload,
  encryptVaultPayload,
  isEncryptedVault,
  passwordStrength,
} from './crypto-vault.js';
import {
  mergeClosedNoteUrlsIntoFolder,
  readArchiveLibrarySummary,
  readClosedNoteUrlsFromFolder,
} from './archive-sync.js';

export function mountMigrationTools(root, { refreshInit, onImported, saveToDisk }) {
  const section = document.createElement('section');
  section.className = 'migration-tools';
  section.innerHTML = `<p class="small muted">확장 폴더만 복사하면 브라우저 내부 자료는 이동하지 않습니다. <strong>PC 이전 패키지</strong>를 내보내 새 컴퓨터에서 안전하게 복원하세요.</p>
    <ol class="small muted" style="padding-left:18px;line-height:1.7">
      <li>이 PC에서 <strong>암호화(권장) 또는 일반 PC 이전 패키지</strong>를 저장합니다.</li>
      <li>새 PC에 URL 서랍을 설치하고 저장한 파일을 복사합니다.</li>
      <li>새 PC의 <strong>마이그레이션</strong> 탭에서 파일을 선택해 미리보기 확인 후 가져옵니다.</li>
    </ol>
    <p class="small muted"><strong>전체 포함 항목</strong>: 링크 · 즐겨찾기 · 북마크 · 카테고리 · 메모 · 폴더(휴지통 포함) · 탭 묶음 · 복구본(휴지통 포함) · 설정 · 시즌 테마 · 보안 폴더(AES-256 암호화 유지) · 최근 닫은 탭 기록 (브라우저 로그인·쿠키는 제외)</p>

    <div class="sub-box">
      <strong>1단계 · 이 PC에서 내보내기</strong>
      <label class="check" style="margin-top:8px"><input id="transfer-inc-secret" type="checkbox" checked>보안 폴더 포함 (이미 AES-256-GCM 암호화된 상태로 안전 포함)</label>
      <label class="check"><input id="transfer-inc-closed" type="checkbox" checked>최근 닫은 탭 기록 포함 (<code>최근 닫은 탭.txt</code> + 대기열 + 최근 세션)</label>
      <label style="margin-top:8px">암호화 비밀번호 (선택 · 입력 시 길이 제한 없이 AES-256-GCM 암호화 적용)
        <input id="transfer-export-pass" type="password" maxlength="512" autocomplete="new-password" placeholder="비워두면 일반 JSON, 비밀번호 입력 시 암호화 패키지 생성">
      </label>
      <p id="transfer-strength" class="small muted" style="margin-top:6px">비밀번호를 설정하면 새 PC에서 비밀번호 입력 전까지 내용을 볼 수 없습니다.</p>
      <div class="toolbar" style="margin-top:10px">
        <button id="transfer-export" class="primary">PC 이전 패키지 내보내기</button>
        <button id="transfer-disk" type="button">연결 폴더에 저장</button>
      </div>
    </div>

    <div class="sub-box">
      <strong>2단계 · 새 PC에서 불러오기</strong>
      <label style="margin-top:8px">이전 패키지 파일 선택
        <input id="transfer-file" type="file" accept="application/json,.json">
      </label>
      <div id="transfer-unlock-box" hidden style="margin-top:10px">
        <p class="small"><strong>🔒 AES-256-GCM 암호화된 이전 패키지입니다.</strong> 비밀번호를 입력해 잠금을 해제하세요.</p>
        <div class="inline-form">
          <input id="transfer-unlock-pass" type="password" maxlength="512" autocomplete="off" placeholder="복호화 비밀번호 입력">
          <button type="button" id="transfer-unlock-btn" class="primary">잠금 해제</button>
        </div>
      </div>
      <div id="transfer-preview" class="small" role="status" aria-live="polite"></div>
      <label class="check" style="margin-top:8px"><input id="transfer-settings" type="checkbox" checked>자동 저장 · 시작 복구 · 탭 열기 · 우클릭 메뉴 · 시즌 테마 설정도 함께 적용</label>
      <label class="check" id="transfer-secret-wrap" hidden><input id="transfer-secret" type="checkbox" checked>보안 폴더(암호화 볼트) 함께 복원</label>
      <label class="check" id="transfer-secret-overwrite-wrap" hidden><input id="transfer-secret-overwrite" type="checkbox">⚠ 이 PC에 이미 다른 보안 폴더가 있습니다 — 가져온 보안 폴더로 덮어쓰기</label>
      <label class="check" id="transfer-closed-wrap" hidden><input id="transfer-closed" type="checkbox" checked>최근 닫은 탭 기록 함께 복원</label>
      <p class="small muted">체크하지 않은 항목은 현재 PC 상태를 그대로 유지합니다.</p>
      <div class="toolbar" style="margin-top:10px">
        <button id="transfer-apply" class="primary" disabled>미리보기 확인 후 가져오기</button>
      </div>
    </div>`;

  root.prepend(section);

  let raw = null;
  let encryptedRaw = null;
  let generation = 0;
  let busy = false;

  const exportPassEl = $('#transfer-export-pass', section);
  const strengthEl = $('#transfer-strength', section);
  const status = $('#transfer-preview', section);
  const file = $('#transfer-file', section);
  const unlockBox = $('#transfer-unlock-box', section);
  const unlockPassEl = $('#transfer-unlock-pass', section);
  const unlockBtn = $('#transfer-unlock-btn', section);
  const settings = $('#transfer-settings', section);
  const secretWrap = $('#transfer-secret-wrap', section);
  const secretCheck = $('#transfer-secret', section);
  const secretOverwriteWrap = $('#transfer-secret-overwrite-wrap', section);
  const secretOverwriteCheck = $('#transfer-secret-overwrite', section);
  const closedWrap = $('#transfer-closed-wrap', section);
  const closedCheck = $('#transfer-closed', section);
  const apply = $('#transfer-apply', section);

  exportPassEl.addEventListener('input', () => {
    if (!exportPassEl.value) {
      strengthEl.textContent = '비밀번호를 비워두면 일반 JSON으로, 입력하면 길이 제한 없이 AES-256-GCM 암호화 패키지로 저장합니다.';
      return;
    }
    const info = passwordStrength(exportPassEl.value);
    strengthEl.textContent = `암호화 강도: ${info.label} · ${info.hint}`;
  });

  const buildPayload = async () => {
    const includeSecretVault = $('#transfer-inc-secret', section).checked;
    const includeClosedTabs = $('#transfer-inc-closed', section).checked;
    const [closedInfo, archiveInfo] = await Promise.all([
      includeClosedTabs ? readClosedNoteUrlsFromFolder({ prompt: false }).catch(() => ({ urls: [] })) : Promise.resolve({ urls: [] }),
      readArchiveLibrarySummary({ prompt: false }).catch(() => ({ manifest: null })),
    ]);
    const plainObj = await rpc('transferExport', {
      includeSecretVault,
      includeClosedTabs,
      closedNoteUrls: closedInfo.urls,
      archiveManifest: archiveInfo.manifest,
    });
    const pass = exportPassEl.value;
    if (!pass) return { data: plainObj, encrypted: false };
    const envelope = await encryptVaultPayload(JSON.stringify(plainObj), pass, { purpose: 'migration' });
    return { data: envelope, encrypted: true };
  };

  const showPreview = (result, encryptedLabel = '') => {
    const { counts, settings: nextSettings, extras, extrasSummary } = result;
    const toggle = value => (value ? '켜짐' : '꺼짐');
    const parts = [
      `링크 ${counts.links}개`,
      `탭 묶음 ${counts.groups}개`,
      `폴더 ${counts.folders}개`,
      `복구본 ${counts.recovery}개`,
      `휴지통 ${counts.trash}개`,
    ];
    if (extrasSummary?.customCategories) parts.push(`커스텀 카테고리 ${extrasSummary.customCategories}개`);
    if (extrasSummary?.hasSecretVault) parts.push('보안 폴더 포함');
    if (extrasSummary?.closedUrls) parts.push(`닫은 탭 기록 ${extrasSummary.closedUrls}개`);
    if (extrasSummary?.archiveEntries) parts.push(`오프라인 보관 목록 ${extrasSummary.archiveEntries}개`);

    status.textContent = `${encryptedLabel}검증 완료 · ${parts.join(' · ')} · 추가 ${result.added}개 · 이미 보관 ${result.skipped}개 · 가져온 뒤 ${sizeText(result.expected)} / ${sizeText(LIMITS.data)}. 설정 적용 시 관리 창 중복 ${toggle(nextSettings.multipleDrawerTabs)}, 자동 시작 ${toggle(nextSettings.autoStart)}, 자동 복구 ${toggle(nextSettings.automatic)}`;

    const hasSecret = Boolean(extrasSummary?.hasSecretVault);
    const conflict = extras?.secretVaultStatus === 'conflict';
    secretWrap.hidden = !hasSecret || conflict;
    secretOverwriteWrap.hidden = !conflict;
    secretOverwriteCheck.checked = false;
    closedWrap.hidden = !extrasSummary?.closedUrls;
    closedCheck.checked = true;
  };

  const inspectMigrationText = async (text, token, encryptedLabel = '') => {
    const result = await rpc('transferImport', { raw: text, apply: false });
    if (!section.isConnected || token !== generation) return;
    raw = text;
    encryptedRaw = null;
    unlockBox.hidden = true;
    showPreview(result, encryptedLabel);
    apply.disabled = false;
  };

  file.onchange = async () => {
    if (busy) return;
    const token = ++generation;
    raw = null;
    encryptedRaw = null;
    apply.disabled = true;
    unlockBox.hidden = true;
    secretWrap.hidden = true;
    secretOverwriteWrap.hidden = true;
    closedWrap.hidden = true;
    unlockPassEl.value = '';
    status.textContent = '';
    settings.checked = true;
    const selected = file.files[0];
    if (!selected) return;
    status.textContent = '이전 패키지를 검증하고 있습니다…';
    try {
      if (selected.size > LIMITS.backup * 1.5) throw new Error('이전 파일은 32MB 이하로 선택해주세요.');
      const text = await selected.text();
      if (isEncryptedVault(text)) {
        encryptedRaw = text;
        unlockBox.hidden = false;
        status.textContent = '🔒 암호화된 PC 이전 패키지입니다. 비밀번호를 입력해 잠금을 해제하세요.';
        unlockPassEl.focus();
        return;
      }
      await inspectMigrationText(text, token);
    } catch (error) {
      if (section.isConnected && token === generation) {
        status.textContent = error.message;
        toast(error.message, true);
      }
    }
  };

  const unlockMigration = async () => {
    if (!encryptedRaw || busy) return;
    const pass = unlockPassEl.value;
    if (!pass) {
      toast('복호화 비밀번호를 입력하세요.', true);
      unlockPassEl.focus();
      return;
    }
    const token = generation;
    unlockBtn.disabled = true;
    status.textContent = 'AES-256-GCM 복호화 및 검증 중…';
    try {
      const decrypted = await decryptVaultPayload(encryptedRaw, pass);
      if (decrypted.purpose !== 'migration') {
        throw new Error('PC 이전용 파일이 아닙니다. 백업 또는 동기화 탭에서 불러오세요.');
      }
      await inspectMigrationText(decrypted.plaintext, token, 'AES-256 복호화 성공 · ');
      toast('이전 패키지 잠금을 해제했습니다.');
    } catch (error) {
      status.textContent = error.message;
      toast(error.message, true);
    } finally {
      if (unlockBtn.isConnected) unlockBtn.disabled = false;
    }
  };

  unlockBtn.onclick = unlockMigration;
  unlockPassEl.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      unlockMigration();
    }
  });

  $('#transfer-export', section).onclick = async event => {
    event.stopPropagation();
    const button = event.currentTarget;
    if (button.disabled) return;
    button.disabled = true;
    try {
      const { data, encrypted } = await buildPayload();
      download(JSON.stringify(data), fileName(encrypted ? 'url-drawer-transfer-vault' : 'url-drawer-transfer'));
      exportPassEl.value = '';
      toast(encrypted ? 'AES-256 암호화 PC 이전 패키지를 저장했습니다.' : 'PC 이전 패키지를 저장했습니다.');
    } catch (error) {
      toast(error.message, true);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };

  $('#transfer-disk', section).onclick = async event => {
    event.stopPropagation();
    const button = event.currentTarget;
    if (button.disabled) return;
    button.disabled = true;
    try {
      const { data, encrypted } = await buildPayload();
      const saved = await saveToDisk(data, encrypted);
      exportPassEl.value = '';
      toast(`연결 폴더에 이전 패키지 저장 완료: ${saved.name}`);
    } catch (error) {
      if (error.name !== 'AbortError') toast(error.message, true);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };

  apply.onclick = async event => {
    event.stopPropagation();
    if (busy || !raw) return;
    const text = raw;
    const restoreSettings = settings.checked;
    const restoreSecretVault = secretWrap.hidden ? secretOverwriteCheck.checked : secretCheck.checked;
    const overwriteSecretVault = !secretOverwriteWrap.hidden && secretOverwriteCheck.checked;
    const restoreClosedTabs = closedWrap.hidden ? true : closedCheck.checked;
    if (!confirm(`확인한 PC 이전 패키지를 가져올까요? 기존 자료는 유지됩니다.${restoreSettings ? ' 패키지의 설정·시즌 테마도 함께 적용합니다.' : ' 현재 PC 설정은 유지합니다.'}${overwriteSecretVault ? '\n⚠ 현재 보안 폴더를 가져온 보안 폴더로 덮어씁니다.' : ''}`)) return;
    busy = true;
    file.disabled = settings.disabled = apply.disabled = true;
    try {
      const result = await rpc('transferImport', {
        raw: text,
        apply: true,
        restoreSettings,
        restoreSecretVault,
        overwriteSecretVault,
        restoreClosedTabs,
      });
      let closedMergedNote = '';
      if (result.extras?.closedUrls?.length) {
        const merged = await mergeClosedNoteUrlsIntoFolder(result.extras.closedUrls, { prompt: false }).catch(() => ({ merged: 0 }));
        if (merged.merged > 0) closedMergedNote = ` · 최근 닫은 탭.txt ${merged.merged}개 병합`;
      }
      raw = null;
      const notes = [
        `${result.added}개 추가`,
        `${result.skipped}개 이미 보관됨`,
        result.settingsApplied ? '설정·테마 적용' : '',
        result.extras?.secretVaultApplied ? '보안 폴더 복원' : '',
        result.extras?.customCategoriesAdded ? `커스텀 카테고리 +${result.extras.customCategoriesAdded}` : '',
        closedMergedNote ? closedMergedNote.slice(3) : '',
      ].filter(Boolean);
      status.textContent = `이전 완료 · ${notes.join(' · ')}`;
      await refreshInit();
      await onImported();
      toast(`PC 이전 완료 · ${result.added}개 추가`);
    } catch (error) {
      if (section.isConnected) {
        status.textContent = error.message;
        apply.disabled = !raw;
      }
      toast(error.message, true);
    } finally {
      busy = false;
      if (section.isConnected) file.disabled = settings.disabled = false;
    }
  };
}
