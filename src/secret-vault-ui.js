/**
 * @fileoverview Samsung Secure Folder-inspired Secret Folder UI (`view=vault`).
 * Keeps decrypted entries strictly in transient memory, auto-locks on timeout or
 * pagehide, and supports incognito opening, categories, batch URL hiding, and
 * encrypted backup/restore.
 */

import { $, copyToClipboard, dateText, download, esc, fileName, rpc, toast } from './ui.js';
import { copyText, parseUrls } from './core.js';
import { allCategories, categoryIcon, readCustomCategories, suggestCategory } from './categories.js';
import { passwordStrength } from './crypto-vault.js';
import {
  addSecretItems,
  changeSecretVaultPassword,
  createSecretVault,
  destroySecretVault,
  exportSecretVaultEnvelope,
  hasSecretVault,
  importSecretVaultFile,
  readSecretAutoLockMinutes,
  saveSecretVault,
  unlockSecretVault,
  writeSecretAutoLockMinutes,
} from './secret-vault.js';

/** @type {{ passphrase: string, items: Array<any>, lastActive: number } | null} */
let session = null;
let lockTimer = null;
let pageHideBound = false;
let vaultEventsAbort = null;

/**
 * Clears decrypted Secret Folder data from memory immediately.
 */
export function lockSecretSession() {
  if (session) {
    session.passphrase = '';
    session.items = [];
    session = null;
  }
  clearTimeout(lockTimer);
  lockTimer = null;
}

/**
 * Returns whether the Secret Folder is currently unlocked in memory.
 */
export function isSecretVaultUnlocked() {
  return Boolean(session?.passphrase);
}

/**
 * Appends regular link records into the currently unlocked Secret Folder.
 *
 * @param {Array<{ url: string, title?: string, category?: string, note?: string }>} links
 */
export async function moveLinksToUnlockedVault(links) {
  if (!session?.passphrase) {
    throw new Error('먼저 보안 폴더 탭에서 비밀번호로 잠금을 해제하세요.');
  }
  const result = await addSecretItems(session.passphrase, session.items, links);
  session.items = result.items;
  session.lastActive = Date.now();
  return result;
}

async function openSecretUrls(items, incognitoPreferred = false) {
  const urls = items.map(item => item.url).filter(Boolean);
  if (!urls.length) return;
  if (incognitoPreferred && chrome.windows?.create) {
    try {
      const allowed = await chrome.extension?.isAllowedIncognitoAccess?.();
      if (allowed) {
        await chrome.windows.create({ url: urls.slice(0, 20), incognito: true });
        toast(`시크릿 창에서 ${Math.min(urls.length, 20)}개 URL을 열었습니다.`);
        return;
      }
      toast('확장 설정에서 "시크릿 모드에서 허용"을 켜면 시크릿 창으로 열 수 있습니다. 새 탭으로 대신 엽니다.');
    } catch {
      toast('시크릿 창을 열 수 없어 일반 새 탭으로 대신 엽니다.');
    }
  }
  for (const url of urls.slice(0, 20)) {
    await chrome.tabs.create({ url, active: urls.length === 1 });
  }
}

/**
 * Renders the Secret Folder view (Setup / Locked / Unlocked) inside `container`.
 *
 * @param {HTMLElement} container
 * @param {{ baseWindowId: number | null }} options
 */
export async function renderSecretVaultView(container, { baseWindowId = null } = {}) {
  if (!pageHideBound && typeof window !== 'undefined') {
    pageHideBound = true;
    window.addEventListener('pagehide', lockSecretSession);
  }

  let query = '';
  let activeCategory = '';
  let selectedIds = new Set();
  let lastAnchorId = null;
  let marqueeBase = new Set();

  vaultEventsAbort?.abort();
  vaultEventsAbort = new AbortController();
  const signal = vaultEventsAbort.signal;

  container.addEventListener('vault-marquee-start', e => {
    marqueeBase = e.detail?.additive ? new Set(selectedIds) : new Set();
  }, { signal });
  container.addEventListener('vault-marquee-update', e => {
    const hits = Array.isArray(e.detail?.hitIds) ? e.detail.hitIds : [];
    const next = new Set(marqueeBase);
    for (const id of hits) next.add(id);
    selectedIds = next;
    if (hits.length) lastAnchorId = hits[hits.length - 1];
    syncVaultSelectionUi();
  }, { signal });
  container.addEventListener('vault-select-all', () => {
    if (!session) return;
    const rows = [...container.querySelectorAll('[data-sv-id]')].map(el => el.dataset.svId);
    selectedIds = new Set(rows);
    syncVaultSelectionUi();
  }, { signal });
  container.addEventListener('vault-clear-selection', () => {
    if (!session || !selectedIds.size) return;
    selectedIds.clear();
    syncVaultSelectionUi();
  }, { signal });
  container.addEventListener('vault-delete-selected', () => {
    if (!session || !selectedIds.size) return;
    $('#sv-delete-sel', container)?.click();
  }, { signal });

  const syncVaultSelectionUi = () => {
    const count = selectedIds.size;
    const bar = container.querySelector('.catalog-selection-toolbar');
    if (bar) {
      bar.hidden = count === 0;
      bar.classList.toggle('has-selection', count > 0);
    }
    const countEl = $('#sv-sel-count', container);
    if (countEl) countEl.textContent = `${count}개 선택`;
    for (const id of ['sv-open-incognito', 'sv-open-normal', 'sv-copy-sel', 'sv-delete-sel']) {
      const btn = $(`#${id}`, container);
      if (btn) btn.disabled = count === 0;
    }
    for (const row of container.querySelectorAll('[data-sv-id]')) {
      const checked = selectedIds.has(row.dataset.svId);
      row.classList.toggle('catalog-checked', checked);
      const cb = row.querySelector('[data-sv-check]');
      if (cb) cb.checked = checked;
    }
  };

  const scheduleAutoLock = async () => {
    clearTimeout(lockTimer);
    lockTimer = null;
    if (!session) return;
    const mins = await readSecretAutoLockMinutes();
    if (!mins) return;
    lockTimer = setTimeout(() => {
      lockSecretSession();
      if (container.isConnected) {
        toast('일정 시간 동안 활동이 없어 보안 폴더가 자동으로 잠겼습니다.');
        paint().catch(() => {});
      }
    }, mins * 60 * 1000);
  };

  const paint = async () => {
    if (!container.isConnected) return;
    const exists = await hasSecretVault();
    if (!container.isConnected) return;

    // 1. First-time Setup Screen
    if (!exists) {
      lockSecretSession();
      container.innerHTML = `<div class="vault-gate-wrap">
        <section class="panel settings-card vault-gate-card">
          <div class="vault-emblem" aria-hidden="true">🔒</div>
          <span class="card-kicker">SAMSUNG SECURE FOLDER STYLE</span>
          <h2>나만의 보안 폴더 만들기</h2>
          <p class="small muted">보안 폴더에 저장한 URL과 메모는 <strong>AES-256-GCM + PBKDF2-SHA-256 (600,000회)</strong>으로 완전히 암호화되어 일반 링크 서랍·검색·휴지통·일반 백업에 절대 표시되지 않습니다.</p>
          <form id="vault-setup-form" autocomplete="off">
            <label>보안 폴더 비밀번호 (길이 제한 없음 · PIN 또는 자유 입력)
              <input id="sv-new-pass" type="password" minlength="1" maxlength="512" required autocomplete="new-password" placeholder="원하는 비밀번호 입력 (예: 4자리 숫자, 짧은 암호 등 자유)">
            </label>
            <label>비밀번호 확인
              <input id="sv-new-pass-confirm" type="password" minlength="1" maxlength="512" required autocomplete="new-password" placeholder="비밀번호 다시 입력">
            </label>
            <p id="sv-strength" class="small status-banner">길이 제한 없이 원하는 비밀번호를 자유롭게 설정할 수 있습니다.</p>
            <p class="small muted">비밀번호는 브라우저에 저장되지 않습니다. 분실하면 암호화된 보안 폴더를 복구할 수 없으니 꼭 기억해 두세요.</p>
            <div class="toolbar">
              <button type="submit" class="primary">보안 폴더 생성 및 열기</button>
              <button type="button" id="sv-import-initial">기존 보안 폴더 백업 복원</button>
              <input id="sv-import-file" type="file" accept="application/json,.json" hidden>
            </div>
          </form>
        </section>
      </div>`;

      const passEl = $('#sv-new-pass', container);
      const confirmEl = $('#sv-new-pass-confirm', container);
      const strengthEl = $('#sv-strength', container);
      passEl.addEventListener('input', () => {
        const info = passwordStrength(passEl.value, { minLength: 1 });
        strengthEl.textContent = `비밀번호 강도: ${info.label} · ${info.hint}`;
      });

      $('#vault-setup-form', container).onsubmit = async event => {
        event.preventDefault();
        const pass = passEl.value;
        if (!pass.length) return toast('비밀번호를 입력하세요.', true);
        if (pass !== confirmEl.value) return toast('두 비밀번호가 서로 일치하지 않습니다.', true);
        const btn = event.target.querySelector('button[type=submit]');
        btn.disabled = true;
        btn.textContent = 'AES-256 암호화 공간 생성 중…';
        try {
          const { items } = await createSecretVault(pass);
          session = { passphrase: pass, items, lastActive: Date.now() };
          await scheduleAutoLock();
          toast('보안 폴더를 생성했습니다.');
          await paint();
        } catch (error) {
          toast(error.message, true);
          btn.disabled = false;
          btn.textContent = '보안 폴더 생성 및 열기';
        }
      };

      const fileInput = $('#sv-import-file', container);
      $('#sv-import-initial', container).onclick = () => fileInput.click();
      fileInput.onchange = async () => {
        const file = fileInput.files[0];
        if (!file) return;
        const pass = prompt('가져올 보안 폴더 백업 파일의 비밀번호를 입력하세요.');
        if (!pass) { fileInput.value = ''; return; }
        try {
          const res = await importSecretVaultFile(await file.text(), pass);
          session = { passphrase: pass, items: res.items, lastActive: Date.now() };
          await scheduleAutoLock();
          toast(`보안 폴더 백업 ${res.added}개를 복원했습니다.`);
          await paint();
        } catch (error) {
          toast(error.message, true);
          fileInput.value = '';
        }
      };
      return;
    }

    // 2. Locked Screen (zero metadata leakage!)
    if (!session) {
      container.innerHTML = `<div class="vault-gate-wrap">
        <section class="panel settings-card vault-gate-card">
          <div class="vault-emblem" aria-hidden="true">🔒</div>
          <span class="card-kicker">LOCKED · AES-256-GCM</span>
          <h2>보안 폴더가 잠겨 있습니다</h2>
          <p class="small muted">비밀번호를 입력해야 숨겨둔 URL 목록을 복호화해 확인할 수 있습니다. 탭을 닫거나 잠그면 메모리에서 즉시 비워집니다.</p>
          <form id="vault-unlock-form" autocomplete="off">
            <label>보안 폴더 비밀번호
              <input id="sv-unlock-pass" type="password" maxlength="512" required autofocus autocomplete="off" placeholder="비밀번호 입력 후 Enter">
            </label>
            <div class="toolbar">
              <button type="submit" class="primary">잠금 해제</button>
              <button type="button" id="sv-reset-locked" class="danger">보안 폴더 초기화</button>
            </div>
            <p id="sv-unlock-error" class="small error-text" role="status" aria-live="polite"></p>
          </form>
        </section>
      </div>`;

      $('#vault-unlock-form', container).onsubmit = async event => {
        event.preventDefault();
        const passEl = $('#sv-unlock-pass', container);
        const errEl = $('#sv-unlock-error', container);
        const btn = event.target.querySelector('button[type=submit]');
        btn.disabled = true;
        btn.textContent = '복호화 확인 중…';
        errEl.textContent = '';
        try {
          const { items } = await unlockSecretVault(passEl.value);
          session = { passphrase: passEl.value, items, lastActive: Date.now() };
          await scheduleAutoLock();
          toast(`보안 폴더 잠금을 해제했습니다. (${items.length}개 보관 중)`);
          await paint();
        } catch (error) {
          errEl.textContent = error.message;
          passEl.select();
          btn.disabled = false;
          btn.textContent = '잠금 해제';
        }
      };

      $('#sv-reset-locked', container).onclick = async () => {
        if (!confirm('비밀번호를 잊으셨나요? 보안 폴더를 초기화하면 숨겨둔 모든 URL이 복구 불가능하게 삭제됩니다. 계속할까요?')) return;
        const phrase = prompt('초기화하려면 "보안폴더초기화"를 정확히 입력하세요.');
        const normalized = String(phrase || '').trim();
        if (normalized !== '보안폴더초기화' && normalized.toUpperCase() !== 'RESET VAULT') return toast('초기화를 취소했습니다.');
        await destroySecretVault();
        lockSecretSession();
        toast('보안 폴더를 초기화했습니다.');
        await paint();
      };
      return;
    }

    // 3. Unlocked Workspace
    await scheduleAutoLock();
    const customCats = await readCustomCategories();
    const categories = allCategories(customCats);
    const lockMins = await readSecretAutoLockMinutes();

    const q = query.trim().toLocaleLowerCase();
    const filtered = session.items.filter(item => {
      if (activeCategory === '__none__' && item.category) return false;
      if (activeCategory && activeCategory !== '__none__' && item.category !== activeCategory) return false;
      if (q && !`${item.title}\n${item.url}\n${item.note}\n${item.category}`.toLocaleLowerCase().includes(q)) return false;
      return true;
    });

    const visibleIds = new Set(filtered.map(i => i.id));
    selectedIds = new Set([...selectedIds].filter(id => visibleIds.has(id)));

    const catOptions = `<option value="">카테고리 선택 (선택 사항)</option>${categories.map(c => `<option value="${esc(c.name)}">${esc(c.icon)} ${esc(c.name)}</option>`).join('')}`;

    container.innerHTML = `<div class="backup-summary-bar panel vault-banner">
      <div class="backup-summary-item">
        <span class="card-kicker">UNLOCKED VAULT</span>
        <strong>🔓 ${session.items.length.toLocaleString()}개 숨김 보관 중</strong>
      </div>
      <div class="backup-summary-item">
        <span class="card-kicker">AUTO LOCK</span>
        <select id="sv-autolock" aria-label="자동 잠금 시간" style="min-height:30px;padding:4px 8px;margin-top:2px;font-size:12px">
          <option value="5" ${lockMins === 5 ? 'selected' : ''}>5분 미활동 시 자동 잠금</option>
          <option value="15" ${lockMins === 15 ? 'selected' : ''}>15분 미활동 시 자동 잠금</option>
          <option value="30" ${lockMins === 30 ? 'selected' : ''}>30분 미활동 시 자동 잠금</option>
          <option value="0" ${lockMins === 0 ? 'selected' : ''}>수동 잠금만 사용</option>
        </select>
      </div>
      <div class="toolbar">
        <button type="button" id="sv-grab-tabs">열린 탭 가져오기</button>
        <button type="button" id="sv-export">암호화 백업</button>
        <button type="button" id="sv-import-merge">백업 병합</button>
        <input id="sv-merge-file" type="file" accept="application/json,.json" hidden>
        <button type="button" id="sv-change-pass">비밀번호 변경</button>
        <button type="button" id="sv-lock-now" class="primary">🔒 지금 잠그기</button>
      </div>
    </div>

    <div class="backup-grid">
      <div class="settings-col">
        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">HIDE URLS</span>
              <h2>보안 폴더에 URL 숨기기</h2>
            </div>
            <span class="pill">AES-256 실시간 암호화</span>
          </div>
          <form id="sv-add-form">
            <label>숨길 URL (1개 또는 여러 줄 붙여넣기)
              <textarea id="sv-add-urls" rows="3" required placeholder="https://example.com/private&#10;여러 줄을 한 번에 붙여넣어도 모두 암호화 보관됩니다."></textarea>
            </label>
            <div class="form-row">
              <label>제목 (단일 URL일 때 선택)
                <input id="sv-add-title" maxlength="200" placeholder="비우면 자동 설정">
              </label>
              <label>카테고리
                <select id="sv-add-category">${catOptions}</select>
              </label>
            </div>
            <label>비밀 메모 (선택)
              <input id="sv-add-note" maxlength="1000" placeholder="메모도 함께 AES-256으로 암호화됩니다">
            </label>
            <div class="toolbar">
              <button type="submit" class="primary">🔒 보안 폴더에 저장</button>
            </div>
          </form>
        </section>
      </div>

      <div class="settings-col">
        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">SECRET ITEMS</span>
              <h2>숨겨둔 URL 목록</h2>
            </div>
            <span class="pill">${filtered.length}개 표시</span>
          </div>
          <div class="category-filter-bar" role="group" aria-label="보안 폴더 카테고리 필터">
            <button type="button" class="cat-chip${activeCategory === '' ? ' active' : ''}" data-sv-cat="">전체 (${session.items.length})</button>
            ${categories.map(c => {
              const cnt = session.items.filter(i => i.category === c.name).length;
              return cnt ? `<button type="button" class="cat-chip${activeCategory === c.name ? ' active' : ''}" data-sv-cat="${esc(c.name)}">${esc(c.icon)} ${esc(c.name)} (${cnt})</button>` : '';
            }).join('')}
            <button type="button" class="cat-chip${activeCategory === '__none__' ? ' active' : ''}" data-sv-cat="__none__">미분류</button>
          </div>
          <div class="list-toolbar" style="margin-top:10px">
            <input type="search" id="sv-search" placeholder="숨김 제목·URL·메모 검색" value="${esc(query)}">
            <button type="button" id="sv-select-all">전체 선택</button>
          </div>
          <div class="catalog-selection-toolbar${selectedIds.size ? ' has-selection' : ''}"${selectedIds.size ? '' : ' hidden'}>
            <span id="sv-sel-count" class="small muted">${selectedIds.size}개 선택</span>
            <button type="button" id="sv-open-incognito" ${selectedIds.size ? '' : 'disabled'}>🕵 시크릿 창으로 열기</button>
            <button type="button" id="sv-open-normal" ${selectedIds.size ? '' : 'disabled'}>새 탭으로 열기 ↗</button>
            <button type="button" id="sv-copy-sel" ${selectedIds.size ? '' : 'disabled'}>URL 복사</button>
            <button type="button" id="sv-delete-sel" class="danger" ${selectedIds.size ? '' : 'disabled'}>선택 삭제</button>
          </div>
          ${filtered.length ? `<div class="list">${filtered.map(item => `<div class="record-row${selectedIds.has(item.id) ? ' catalog-checked' : ''}" data-sv-id="${esc(item.id)}">
            <input type="checkbox" class="catalog-checkbox" data-sv-check="${esc(item.id)}" ${selectedIds.has(item.id) ? 'checked' : ''} aria-label="${esc(item.title)} 선택">
            <div class="record-text">
              <span class="record-title">${esc(item.title)}${item.category ? `<span class="category-badge">${esc(categoryIcon(item.category))} ${esc(item.category)}</span>` : ''}</span>
              <div class="record-sub">${esc(item.url)}${item.note ? ` · ${esc(item.note)}` : ''}</div>
            </div>
            <span class="record-meta">${dateText(item.updatedAt)}</span>
            <div class="row-quick-actions">
              <button type="button" data-sv-open="${esc(item.id)}" title="시크릿 창(또는 새 탭)으로 열기">↗</button>
              <button type="button" data-sv-del="${esc(item.id)}" title="보안 폴더에서 삭제">×</button>
            </div>
          </div>`).join('')}</div>` : '<div class="empty"><h2>숨겨둔 URL이 없습니다</h2><p>왼쪽 입력창에서 URL을 숨기거나 링크 서랍에서 우클릭 → 보안 폴더로 이동을 사용해 보세요.</p></div>'}
        </section>
      </div>
    </div>`;

    const selectedItems = () => filtered.filter(i => selectedIds.has(i.id));

    $('#sv-autolock', container).onchange = async e => {
      await writeSecretAutoLockMinutes(Number(e.target.value));
      await scheduleAutoLock();
      toast('자동 잠금 시간을 변경했습니다.');
    };
    $('#sv-lock-now', container).onclick = async () => {
      lockSecretSession();
      toast('보안 폴더를 잠갔습니다.');
      await paint();
    };
    $('#sv-add-form', container).onsubmit = async event => {
      event.preventDefault();
      const rawText = $('#sv-add-urls', container).value;
      const parsed = parseUrls(rawText, true);
      if (!parsed.valid.length) return toast('유효한 http(s) URL을 입력하세요.', true);
      const customTitle = $('#sv-add-title', container).value.trim();
      const chosenCat = $('#sv-add-category', container).value;
      const note = $('#sv-add-note', container).value.trim();
      const entries = parsed.valid.map(entry => ({
        url: entry.url,
        title: parsed.valid.length === 1 && customTitle ? customTitle : entry.title,
        category: chosenCat || suggestCategory(entry.url, customTitle || entry.title),
        note,
      }));
      const res = await addSecretItems(session.passphrase, session.items, entries);
      session.items = res.items;
      toast(`보안 폴더에 ${res.added}개를 암호화 저장했습니다.${res.skipped ? ` (중복 ${res.skipped}개 제외)` : ''}`);
      await paint();
    };
    $('#sv-grab-tabs', container).onclick = async () => {
      const tabs = await rpc('tabs', { baseWindowId, all: false });
      if (!tabs.rows.length) return toast('현재 창에 가져올 웹 탭이 없습니다.');
      if (!confirm(`현재 창의 웹 탭 ${tabs.rows.length}개를 보안 폴더에 암호화 저장할까요?`)) return;
      const res = await addSecretItems(
        session.passphrase,
        session.items,
        tabs.rows.map(t => ({ url: t.url, title: t.title, category: suggestCategory(t.url, t.title) })),
      );
      session.items = res.items;
      toast(`현재 창 탭 ${res.added}개를 보안 폴더에 숨겼습니다.`);
      await paint();
    };
    $('#sv-export', container).onclick = async () => {
      const env = await exportSecretVaultEnvelope();
      download(JSON.stringify(env), fileName('url-drawer-secret-vault'));
      toast('암호화된 보안 폴더 백업을 다운로드했습니다. (평문 없음)');
    };
    const mergeInput = $('#sv-merge-file', container);
    $('#sv-import-merge', container).onclick = () => mergeInput.click();
    mergeInput.onchange = async () => {
      const file = mergeInput.files[0];
      if (!file) return;
      const pass = prompt('불러올 보안 폴더 백업 파일의 비밀번호를 입력하세요.');
      if (!pass) { mergeInput.value = ''; return; }
      try {
        const res = await importSecretVaultFile(await file.text(), pass, {
          currentPassphrase: session.passphrase,
          existingItems: session.items,
        });
        session.items = res.items;
        toast(`보안 폴더 백업에서 ${res.added}개를 병합했습니다.`);
        await paint();
      } catch (error) {
        toast(error.message, true);
        mergeInput.value = '';
      }
    };
    $('#sv-change-pass', container).onclick = async () => {
      const nextPass = prompt('새 보안 폴더 비밀번호를 입력하세요 (길이 제한 없음).');
      if (!nextPass) return;
      const confirmPass = prompt('새 비밀번호를 한 번 더 입력하세요.');
      if (nextPass !== confirmPass) return toast('새 비밀번호가 서로 일치하지 않습니다.', true);
      try {
        await changeSecretVaultPassword(session.passphrase, nextPass);
        session.passphrase = nextPass;
        toast('보안 폴더 비밀번호를 변경하고 전체 데이터를 재암호화했습니다.');
      } catch (error) {
        toast(error.message, true);
      }
    };
    $('#sv-search', container).oninput = e => {
      query = e.target.value;
      paint().then(() => {
        const input = $('#sv-search', container);
        if (input) { input.focus(); input.setSelectionRange(query.length, query.length); }
      });
    };
    for (const btn of container.querySelectorAll('[data-sv-cat]')) {
      btn.onclick = () => { activeCategory = btn.dataset.svCat; paint(); };
    }
    $('#sv-select-all', container).onclick = () => {
      if (selectedIds.size === filtered.length) selectedIds.clear();
      else selectedIds = new Set(filtered.map(i => i.id));
      paint();
    };
    for (const cb of container.querySelectorAll('[data-sv-check]')) {
      cb.onchange = () => {
        if (cb.checked) selectedIds.add(cb.dataset.svCheck);
        else selectedIds.delete(cb.dataset.svCheck);
        lastAnchorId = cb.dataset.svCheck;
        syncVaultSelectionUi();
      };
    }
    for (const row of container.querySelectorAll('[data-sv-id]')) {
      row.style.cursor = 'pointer';
      row.onclick = event => {
        if (event.target.closest('button, input, a')) return;
        const id = row.dataset.svId;
        if (event.shiftKey && lastAnchorId) {
          const order = filtered.map(i => i.id);
          const a = order.indexOf(lastAnchorId);
          const b = order.indexOf(id);
          if (a >= 0 && b >= 0) {
            for (const itemId of order.slice(Math.min(a, b), Math.max(a, b) + 1)) selectedIds.add(itemId);
          }
        } else {
          if (selectedIds.has(id)) selectedIds.delete(id);
          else selectedIds.add(id);
        }
        lastAnchorId = id;
        syncVaultSelectionUi();
      };
    }
    $('#sv-open-incognito', container).onclick = () => openSecretUrls(selectedItems(), true);
    $('#sv-open-normal', container).onclick = () => openSecretUrls(selectedItems(), false);
    $('#sv-copy-sel', container).onclick = () => {
      const items = selectedItems();
      if (items.length) copyToClipboard(copyText(items), `${items.length}개 URL 복사 완료`);
    };
    $('#sv-delete-sel', container).onclick = async () => {
      const ids = new Set(selectedIds);
      if (!ids.size || !confirm(`선택한 ${ids.size}개를 보안 폴더에서 영구 삭제할까요?`)) return;
      const kept = session.items.filter(i => !ids.has(i.id));
      session.items = await saveSecretVault(session.passphrase, kept);
      selectedIds.clear();
      toast(`${ids.size}개를 보안 폴더에서 삭제했습니다.`);
      await paint();
    };
    for (const btn of container.querySelectorAll('[data-sv-open]')) {
      btn.onclick = () => {
        const found = session.items.find(i => i.id === btn.dataset.svOpen);
        if (found) openSecretUrls([found], true);
      };
    }
    for (const btn of container.querySelectorAll('[data-sv-del]')) {
      btn.onclick = async () => {
        const targetId = btn.dataset.svDel;
        const kept = session.items.filter(i => i.id !== targetId);
        session.items = await saveSecretVault(session.passphrase, kept);
        selectedIds.delete(targetId);
        toast('보안 폴더에서 삭제했습니다.');
        await paint();
      };
    }
  };

  await paint();
}
