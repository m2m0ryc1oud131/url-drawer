/**
 * @fileoverview Dedicated Permissions Management UI module (`view=permissions`).
 * Displays live browser optional permissions and connected local folder handles,
 * allowing users to inspect, grant, re-authorize, or revoke access in one place.
 */

import { esc, toast } from './ui.js';
import { localConfig, storeLocalConfig, diskConfig, chooseDiskFolder, diskPermission } from './local-backup.js';
import { cloudSyncConfig, chooseCloudSyncFolder, cloudSyncPermission } from './cloud-folder-sync.js';
import { connectLibrary } from './archive-library.js';
import { folderKey as closedFolderKey, validateNoteFolder } from './closed-tab-note.js';

const OPTIONAL_PERMISSIONS = [
  {
    key: 'bookmarks',
    title: '브라우저 북마크 읽기',
    perm: { permissions: ['bookmarks'] },
    detail: '현재 브라우저의 즐겨찾기·북마크를 가져올 때만 사용합니다.',
  },
  {
    key: 'sessions',
    title: '최근 닫은 탭 기록',
    perm: { permissions: ['sessions'] },
    detail: '최근에 닫은 탭·창 목록을 조회하고 복원할 때만 사용합니다.',
  },
  {
    key: 'pageCapture',
    title: '웹페이지 오프라인 캡처',
    perm: { permissions: ['pageCapture'] },
    detail: '열린 페이지를 MHTML 단일 파일로 로컬 보관할 때만 사용합니다.',
  },
  {
    key: 'hosts',
    title: '웹사이트 리소스 접근 (http/https)',
    perm: { origins: ['http://*/*', 'https://*/*'] },
    detail: '페이지 저장 시 이미지·음성·영상·스타일시트를 로컬에 보관할 때 사용합니다.',
  },
];

const CORE_PERMISSIONS = [
  ['tabs', '열린 탭의 제목·URL·순서 확인 및 탭 묶음·복구본 열기'],
  ['storage', '사용자 설정, 테마 모드, 작업 상태 로컬 저장'],
  ['alarms', '대량 탭 순차 열기 및 예약 자동 백업 스케줄 실행'],
  ['activeTab', '사용자가 클릭한 현재 탭의 페이지 저장·빠른 메모 실행'],
  ['contextMenus', '우클릭 메뉴에서 링크 저장·즐겨찾기·아카이빙 실행'],
  ['scripting', '사용자가 요청한 페이지 보관 시 DOM·미디어 리소스 분석'],
];

function extractHandle(config) {
  if (!config) return null;
  if (typeof config.queryPermission === 'function') return config;
  return typeof config.handle?.queryPermission === 'function' ? config.handle : null;
}

async function folderHandleState(config) {
  const handle = extractHandle(config);
  if (!handle) return { status: 'disconnected', label: '연결 안 됨', name: '—', hasHandle: false };
  try {
    const state = await handle.queryPermission({ mode: 'readwrite' });
    return {
      status: state === 'granted' ? 'granted' : 'prompt',
      label: state === 'granted' ? '접근 허용됨' : '재확인 필요',
      name: config?.name || handle.name || '연결된 폴더',
      hasHandle: true,
    };
  } catch {
    return { status: 'prompt', label: '재연결 필요', name: config?.name || handle.name || '연결된 폴더', hasHandle: true };
  }
}

/**
 * Renders the dedicated Permissions Management view.
 *
 * @param {HTMLElement} container
 */
export async function renderPermissionsView(container) {
  const permStates = await Promise.all(
    OPTIONAL_PERMISSIONS.map(async item => ({
      ...item,
      granted: await chrome.permissions.contains(item.perm).catch(() => false),
    })),
  );

  const [disk, cloudSync, archiveLib, closedNote] = await Promise.all([
    diskConfig().catch(() => null),
    cloudSyncConfig().catch(() => null),
    localConfig('archive-library').catch(() => null),
    localConfig(closedFolderKey).catch(() => null),
  ]);

  const folderEntries = [
    { id: 'disk', title: '로컬 백업 폴더', detail: '예약 백업·암호화 백업 파일 저장 위치', config: disk, state: await folderHandleState(disk) },
    { id: 'cloud-sync', title: '클라우드 동기화 폴더', detail: 'OneDrive·Google Drive 앱 등 암호화 동기화 폴더', config: cloudSync, state: await folderHandleState(cloudSync) },
    { id: 'archive-library', title: '오프라인 페이지 보관 폴더', detail: '저장한 HTML·이미지·영상·마크다운 메모 위치', config: archiveLib, state: await folderHandleState(archiveLib) },
    { id: closedFolderKey, title: '닫은 탭 기록 폴더', detail: '최근 닫은 탭.txt 자동 기록 폴더', config: closedNote, state: await folderHandleState(closedNote) },
  ];

  if (!container.isConnected) return;

  container.innerHTML = `<div class="settings-grid permissions-workspace">
    <div class="settings-col">
      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">OPTIONAL BROWSER PERMISSIONS</span>
            <h2>브라우저 선택 권한</h2>
          </div>
          <span class="pill">최소 권한 원칙</span>
        </div>
        <p class="small muted">꼭 필요한 기능을 쓸 때만 요청하는 선택 권한입니다. 언제든지 여기에서 허용하거나 즉시 철회할 수 있습니다.</p>
        <div class="about-legal-list">
          ${permStates.map(item => `<div class="about-legal-row">
            <div>
              <strong>${esc(item.title)} <span class="pill${item.granted ? '' : ' pill-muted'}">${item.granted ? '허용됨' : '미허용'}</span></strong>
              <p class="small muted">${esc(item.detail)}</p>
            </div>
            <button type="button" data-perm-toggle="${esc(item.key)}" class="${item.granted ? '' : 'primary'}">
              ${item.granted ? '권한 해제' : '권한 허용'}
            </button>
          </div>`).join('')}
        </div>
      </section>

      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">CORE PERMISSIONS</span>
            <h2>기본 필수 권한 투명 공개</h2>
          </div>
        </div>
        <p class="small muted">URL 서랍이 정상 동작하기 위해 사용하는 기본 권한입니다. 개발자 서버로 어떤 데이터도 전송하지 않습니다.</p>
        <div class="about-legal-list">
          ${CORE_PERMISSIONS.map(([name, desc]) => `<div class="about-legal-row">
            <div>
              <strong><code>${esc(name)}</code></strong>
              <p class="small muted">${esc(desc)}</p>
            </div>
            <span class="pill">필수</span>
          </div>`).join('')}
        </div>
      </section>
    </div>

    <div class="settings-col">
      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">LOCAL FILE SYSTEM HANDLES</span>
            <h2>연결된 로컬 폴더 접근 권한</h2>
          </div>
        </div>
        <p class="small muted">브라우저 File System Access API를 통해 사용자가 직접 선택한 폴더만 접근합니다. 브라우저를 재시작하면 보안상 접근 재확인이 필요할 수 있습니다.</p>
        <div class="about-legal-list">
          ${folderEntries.map(entry => `<div class="about-legal-row">
            <div>
              <strong>${esc(entry.title)} <span class="pill${entry.state.status === 'granted' ? '' : ' pill-muted'}">${esc(entry.state.label)}</span></strong>
              <p class="small muted">${esc(entry.detail)} · 폴더: <strong>${esc(entry.state.name)}</strong></p>
            </div>
            <div class="about-legal-actions">
              ${entry.state.hasHandle ? `<button type="button" data-folder-allow="${esc(entry.id)}">접근 허용</button><button type="button" data-folder-unlink="${esc(entry.id)}">연결 해제</button>` : `<button type="button" data-folder-connect="${esc(entry.id)}" class="primary">폴더 연결</button>`}
            </div>
          </div>`).join('')}
        </div>
      </section>
    </div>
  </div>`;

  const workspace = container.querySelector('.permissions-workspace');
  workspace?.addEventListener('click', async event => {
    const permBtn = event.target.closest('[data-perm-toggle]');
    if (permBtn) {
      const target = OPTIONAL_PERMISSIONS.find(p => p.key === permBtn.dataset.permToggle);
      if (!target) return;
      permBtn.disabled = true;
      try {
        const currentlyGranted = await chrome.permissions.contains(target.perm);
        if (currentlyGranted) {
          const removed = await chrome.permissions.remove(target.perm);
          toast(removed ? `${target.title} 권한을 해제했습니다.` : '권한을 해제할 수 없습니다.');
        } else {
          const granted = await chrome.permissions.request(target.perm);
          toast(granted ? `${target.title} 권한을 허용했습니다.` : '권한 요청을 취소했습니다.');
        }
        await renderPermissionsView(container);
      } catch (error) {
        toast(error.message, true);
        permBtn.disabled = false;
      }
      return;
    }

    const allowBtn = event.target.closest('[data-folder-allow]');
    if (allowBtn) {
      const id = allowBtn.dataset.folderAllow;
      allowBtn.disabled = true;
      try {
        const entry = folderEntries.find(e => e.id === id);
        const handle = extractHandle(entry?.config);
        if (id === 'disk') await diskPermission(entry.config, true);
        else if (id === 'cloud-sync') await cloudSyncPermission(entry.config, true);
        else if (handle) {
          const status = await handle.requestPermission({ mode: 'readwrite' });
          if (status !== 'granted') throw new Error('폴더 접근 권한이 허용되지 않았습니다.');
        }
        toast(`${entry.title} 접근을 허용했습니다.`);
        await renderPermissionsView(container);
      } catch (error) {
        if (error.name !== 'AbortError') toast(error.message, true);
        allowBtn.disabled = false;
      }
      return;
    }

    const connectBtn = event.target.closest('[data-folder-connect]');
    if (connectBtn) {
      const id = connectBtn.dataset.folderConnect;
      connectBtn.disabled = true;
      try {
        if (id === 'disk') await chooseDiskFolder();
        else if (id === 'cloud-sync') await chooseCloudSyncFolder();
        else if (id === 'archive-library') await connectLibrary();
        else if (id === closedFolderKey) {
          if (!window.showDirectoryPicker) throw new Error('이 브라우저는 로컬 폴더 연결을 지원하지 않습니다.');
          const handle = await window.showDirectoryPicker({ id: 'drawer-note', mode: 'readwrite' });
          await validateNoteFolder(handle);
          await storeLocalConfig(closedFolderKey, handle);
        } else {
          if (!window.showDirectoryPicker) throw new Error('이 브라우저는 로컬 폴더 연결을 지원하지 않습니다.');
          const handle = await window.showDirectoryPicker({ id: `url-drawer-${id}`, mode: 'readwrite' });
          await storeLocalConfig(id, { handle, name: handle.name });
        }
        toast('폴더를 연결했습니다.');
        await renderPermissionsView(container);
      } catch (error) {
        if (error.name !== 'AbortError') toast(error.message, true);
        connectBtn.disabled = false;
      }
      return;
    }

    const unlinkBtn = event.target.closest('[data-folder-unlink]');
    if (unlinkBtn) {
      const id = unlinkBtn.dataset.folderUnlink;
      if (!confirm('이 폴더와의 연결 정보만 해제할까요? PC에 저장된 실제 파일은 삭제되지 않습니다.')) return;
      unlinkBtn.disabled = true;
      try {
        await storeLocalConfig(id, null);
        toast('폴더 연결을 해제했습니다. (PC 파일은 그대로 유지됩니다.)');
        await renderPermissionsView(container);
      } catch (error) {
        toast(error.message, true);
        unlinkBtn.disabled = false;
      }
    }
  });
}
