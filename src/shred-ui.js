/**
 * @fileoverview Dedicated Data Shredding & Permanent Destruction UI module (`view=shred`).
 * Isolates all irreversible deletion actions away from Backup and Settings,
 * performing 2-pass logical overwrite (CSPRNG random + 0x00) before removing local files.
 */

import { $, esc, rpc, toast, sizeText } from './ui.js';
import { confirmDeletion } from './confirm-delete.js';
import { diskConfig, diskPermission, localDeletePlan, deleteLocalBackups } from './local-backup.js';

/**
 * Mounts the dedicated Data Shredding workspace into `container`.
 *
 * @param {HTMLElement} container
 * @param {{ refreshInit: () => Promise<void>, onBrowserCleared: () => Promise<void> }} options
 */
export async function renderShredView(container, { refreshInit, onBrowserCleared }) {
  let busy = false;
  const [config, extras, trashData] = await Promise.all([
    diskConfig().catch(() => null),
    rpc('trashExtras').catch(() => ({ folders: [], recoveries: [] })),
    rpc('list', { view: 'trash', page: 0, q: '' }).catch(() => ({ count: 0 })),
  ]);

  if (!container.isConnected) return;

  const trashTotal = (trashData.count || 0) + (extras.folders?.length || 0) + (extras.recoveries?.length || 0);

  container.innerHTML = `<section class="panel settings-card danger-zone" style="margin-bottom:22px">
    <div class="card-head">
      <div>
        <span class="card-kicker danger-kicker">IRREVERSIBLE DATA SHREDDING</span>
        <h2>영구 파쇄 안내 및 보안 기준</h2>
      </div>
      <span class="pill pill-holiday">복구 불가</span>
    </div>
    <p class="small muted">이 화면의 작업은 휴지통으로 옮기지 않고 <strong>즉시 영구 파쇄</strong>합니다. 모든 작업은 대상 확인 → 체크 동의 2개 → <strong>“삭제합니다”</strong> 직접 입력을 통과해야만 실행됩니다.</p>
    <p class="small muted">로컬 백업 파일 파쇄 시 삭제 전 <strong>암호학적 난수(CSPRNG) 1회 덮어쓰기 → 0x00 1회 덮어쓰기</strong>(NIST SP 800-88 논리적 소거 방식) 후 파일을 제거합니다. 참고: 현대 SSD의 웨어레벨링 및 브라우저 저장소 구조상 물리적 디스크 완전 소거가 필요할 때는 OS 디스크 암호화(BitLocker/FileVault)와 함께 사용하세요.</p>
  </section>

  <div class="backup-grid">
    <div class="settings-col">
      <section class="panel settings-card danger-zone">
        <div class="card-head">
          <div>
            <span class="card-kicker danger-kicker">SHRED TRASH</span>
            <h2>URL 서랍 휴지통 영구 파쇄</h2>
          </div>
          <span class="pill">${trashTotal}개 대기</span>
        </div>
        <p class="small muted">휴지통에 보관된 링크·탭 묶음(${trashData.count || 0}개), 삭제된 폴더(${extras.folders?.length || 0}개), 삭제된 복구본(${extras.recoveries?.length || 0}개)을 모두 영구 삭제합니다.</p>
        <div class="toolbar">
          <button type="button" data-action="go-trash">휴지통 먼저 확인</button>
          <button type="button" id="shred-trash" class="danger" ${trashTotal ? '' : 'disabled'}>휴지통 전체 영구 파쇄</button>
        </div>
      </section>

      <section class="panel settings-card danger-zone">
        <div class="card-head">
          <div>
            <span class="card-kicker danger-kicker">SHRED LOCAL FILES</span>
            <h2>로컬 백업 파일 난수 덮어쓰기 파쇄</h2>
          </div>
        </div>
        <p class="small muted">연결된 백업 폴더(<strong>${esc(config ? config.name : '연결 안 됨')}</strong>) 안에서 URL 서랍 백업·암호화 볼트 JSON 파일만 정밀 검증한 뒤, 난수 + 0x00 덮어쓰기 후 파쇄합니다. 다른 파일·하위 폴더·오프라인 보관본은 절대 건드리지 않습니다.</p>
        <div class="toolbar">
          <button type="button" id="shred-local" class="danger" ${config?.handle ? '' : 'disabled'}>로컬 백업 파일 파쇄</button>
        </div>
      </section>
    </div>

    <div class="settings-col">
      <section class="panel settings-card danger-zone">
        <div class="card-head">
          <div>
            <span class="card-kicker danger-kicker">SHRED BROWSER DB</span>
            <h2>브라우저 내부 데이터 전체 파쇄</h2>
          </div>
        </div>
        <p class="small muted">URL 서랍의 IndexedDB에 저장된 링크·즐겨찾기·북마크·폴더·탭 묶음·복구본·휴지통·동기화 이력을 모두 초기화합니다. 연결 폴더의 PC 파일과 브라우저 기본 북마크·방문 기록은 유지됩니다.</p>
        <div class="toolbar">
          <button type="button" id="shred-browser" class="danger">브라우저 데이터 영구 파쇄</button>
        </div>
      </section>

      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">SUPPORT DIAGNOSTICS</span>
            <h2>안전 진단 리포트 (개인정보 제외)</h2>
          </div>
        </div>
        <p class="small muted">오류 문의를 위해 버전·항목 개수·저장 용량·설정·일반 오류 코드만 JSON으로 저장합니다. URL·제목·메모·비밀번호는 단 1글자도 포함하지 않습니다.</p>
        <div class="toolbar">
          <button type="button" data-action="support-export">진단 리포트 저장</button>
          <a class="button-link" href="privacy.html" target="_blank" rel="noopener noreferrer">데이터 보관·삭제 안내</a>
        </div>
      </section>
    </div>
  </div>`;

  const runTask = fn => async event => {
    event.stopPropagation();
    if (busy) return;
    busy = true;
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await fn();
    } catch (error) {
      if (error.name !== 'AbortError') toast(error.message, true);
    } finally {
      busy = false;
      if (btn.isConnected) btn.disabled = false;
    }
  };

  $('#shred-trash', container).onclick = runTask(async () => {
    const consent = await confirmDeletion({
      title: 'URL 서랍 휴지통 영구 파쇄',
      description: `휴지통에 있는 총 ${trashTotal}개 항목(링크·탭 묶음·삭제된 폴더·복구본)을 영구 파쇄합니다.\n파쇄 후에는 되돌릴 수 없습니다.`,
      items: [
        `링크 · 탭 묶음 ${trashData.count || 0}개`,
        `삭제된 폴더 ${extras.folders?.length || 0}개`,
        `삭제된 복구본 ${extras.recoveries?.length || 0}개`,
      ],
      targetAgree: '휴지통 항목 전체를 영구 파쇄하는 것을 확인했습니다.',
    });
    if (!consent) return;
    await rpc('emptyTrash', { includeAll: true });
    await refreshInit();
    await renderShredView(container, { refreshInit, onBrowserCleared });
    toast('휴지통 항목을 모두 영구 파쇄했습니다.');
  });

  $('#shred-local', container).onclick = runTask(async () => {
    const latest = await diskConfig();
    await diskPermission(latest, true);
    const plan = await localDeletePlan(latest);
    if (!plan.files.length) throw new Error('연결 폴더에 파쇄할 URL 서랍 백업 파일이 없습니다.');
    const consent = await confirmDeletion({
      title: '로컬 백업 파일 난수 파쇄',
      description: `연결 폴더(${latest.name})의 URL 서랍 백업 JSON ${plan.files.length}개를 난수 + 0x00 덮어쓰기 후 파쇄합니다.\n그 외 파일·하위 폴더 ${plan.ignored}개는 제외합니다.`,
      items: plan.files.map(file => `${file.name} · ${sizeText(file.size)}`),
      targetAgree: '선택한 로컬 백업 파일만 난수 덮어쓰기 후 파쇄하는 것을 확인했습니다.',
    });
    if (!consent) return;
    const result = await deleteLocalBackups(plan, consent, { shred: true });
    await refreshInit();
    toast(`로컬 백업 ${result.deleted}개(${sizeText(result.shreddedBytes)}) 난수 파쇄 완료`);
  });

  $('#shred-browser', container).onclick = runTask(async () => {
    const plan = await rpc('prepareClearBrowser');
    if (!plan.total) throw new Error('파쇄할 브라우저 저장 데이터가 없습니다.');
    const consent = await confirmDeletion({
      title: '브라우저 내부 데이터 영구 파쇄',
      description: '브라우저에 저장된 URL 서랍 데이터를 모두 영구 파쇄하고 자동 복구를 끕니다.\nPC 디스크 파일과 브라우저 기본 북마크·방문 기록은 유지됩니다.',
      items: [
        `링크 ${plan.counts.links}개`,
        `탭 묶음 ${plan.counts.groups}개`,
        `폴더 ${plan.counts.folders}개`,
        `복구본 ${plan.counts.recovery}개`,
        `휴지통 포함 ${plan.counts.trash}개`,
      ],
      targetAgree: '브라우저 내부 서랍 데이터만 파쇄하고 PC 파일은 유지됨을 확인했습니다.',
    });
    if (!consent) return;
    await rpc('clearBrowser', { token: plan.token, ...consent });
    await onBrowserCleared();
    await refreshInit();
    await renderShredView(container, { refreshInit, onBrowserCleared });
    toast('브라우저 내부 데이터를 영구 파쇄했습니다.');
  });
}
