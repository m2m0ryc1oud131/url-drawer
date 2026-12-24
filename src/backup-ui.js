import {mountDrive} from './drive-ui.js';
import {$,esc,rpc,toast,folderOptions,dateText} from './ui.js';
import {LIMITS,validateBackup} from './core.js';
import {diskConfig,chooseDiskFolder,diskPermission,saveDiskBackup,localDeletePlan,deleteLocalBackups} from './local-backup.js';
import {confirmDeletion} from './confirm-delete.js';
import {mountMigrationTools} from './migration-ui.js';

export async function saveAllTabsFolder({folders,baseWindowId}){
  if(document.querySelector('.folder-dialog'))return null;
  const dialog=document.createElement('dialog');dialog.className='folder-dialog';
  dialog.innerHTML=`<form><h2>전체 탭을 폴더 하나에 보관</h2><p>모든 일반 창의 HTTP(S) 탭을 저장합니다. 원래 탭은 닫지 않고, 같은 URL의 여러 탭도 각각 보관합니다.</p><label>저장할 폴더<select id="tabs-folder-choice"><option value="">새 폴더 만들기</option>${folderOptions(folders).replace('<option value="">미분류</option>','')}</select></label><label id="tabs-folder-title-label">새 폴더 이름<input id="tabs-folder-title" maxlength="100" required></label><div class="toolbar"><button type="button" id="tabs-folder-cancel">취소</button><button type="submit" class="primary">전체 탭 보관</button></div><p class="small" id="tabs-folder-error" role="status"></p></form>`;
  document.body.append(dialog);$('#tabs-folder-title',dialog).value=`전체 탭 · ${new Date().toLocaleString('ko-KR')}`;
  return new Promise(resolve=>{
    let result=null,busy=false;
    dialog.addEventListener('close',()=>{dialog.remove();resolve(result);},{once:true});
    $('#tabs-folder-cancel',dialog).onclick=()=>{if(!busy)dialog.close();};
    dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
    $('#tabs-folder-choice',dialog).onchange=()=>{const existing=!!$('#tabs-folder-choice',dialog).value;$('#tabs-folder-title-label',dialog).hidden=existing;$('#tabs-folder-title',dialog).required=!existing;};
    $('form',dialog).onsubmit=async event=>{
      event.preventDefault();if(busy)return;busy=true;
      const data={baseWindowId,folderId:$('#tabs-folder-choice',dialog).value,title:$('#tabs-folder-title',dialog).value};
      const controls=[...dialog.querySelectorAll('input,select,button')];controls.forEach(el=>{el.disabled=true;});
      try{result=await rpc('saveTabsToFolder',data);dialog.close();}
      catch(error){if(dialog.isConnected)$('#tabs-folder-error',dialog).textContent=error.message;}
      finally{busy=false;controls.forEach(el=>{el.disabled=false;});}
    };
    dialog.showModal();$('#tabs-folder-title',dialog).select();
  });
}

let pendingBackup;
export function fullDiskBackup(refreshInit, retry = false) {
  if (pendingBackup) return pendingBackup;
  pendingBackup = (async () => {
    try {
      const config = await diskConfig();
      if (config?.handle && await config.handle.queryPermission({mode:'readwrite'}) !== 'granted') {
        await diskPermission(config, true);
      } else if (!config?.handle) {
        if (!retry) throw new Error('백업 폴더를 먼저 연결해주세요.');
        await chooseDiskFolder();
      }
      const saved = await rpc('fullDiskBackup', {retry});
      if (saved) toast(`디스크 파일 저장·검증 완료: ${saved.name}${saved.warning ? ' · '+saved.warning : ''}`);
    } finally {
      await refreshInit();
    }
  })().finally(()=>{pendingBackup=null;});
  return pendingBackup;
}

export async function mountBackupTools(root,{beginOpen,refreshInit,onBrowserCleared,onImported=async()=>{},settings={},backupFailed:initialBackupFailed=false}){
  let raw=null,fileVersion=0,config=await diskConfig(),busy=false,hasBackupFailed=initialBackupFailed;
  if(!root.isConnected)return;
  root.innerHTML=`<h2>JSON 백업 불러오기 · 탭 복원</h2><p class="small muted">파일을 먼저 검사합니다. 선택만으로 기존 자료가 바뀌거나 탭이 열리지 않습니다. 비밀번호 필드는 백업에 넣지 않습니다.</p><label>JSON 파일 불러오기<input id="backup-file" type="file" accept="application/json,.json"></label><div id="backup-preview" aria-live="polite"></div><div id="backup-import-options" hidden><label>가져오기<select id="backup-mode"><option value="merge">병합 · 기존 항목 유지</option><option value="update">같은 항목만 더 최근 내용으로 갱신</option></select></label><label>같은 URL<select id="backup-duplicates"><option value="skip">건너뛰기</option><option value="keep">둘 다 보관</option><option value="newer">더 최근 내용으로 갱신</option></select></label><p class="small muted">갱신은 파일 쪽이 더 최근일 때만 적용합니다. 이 컴퓨터에서 더 최근에 고친 항목은 덮어쓰지 않습니다. 파일에 없는 기존 자료는 지우지 않습니다.</p></div><div id="backup-restore-options" hidden><label>복원 대상<select id="backup-scope"></select></label><label class="check"><input id="backup-dedupe" type="checkbox">백업 안의 중복 URL 합치기</label><label class="check"><input id="backup-skip-open" type="checkbox" checked>이미 열린 URL 건너뛰기</label><p class="small muted">휴지통은 복원 대상에서 제외합니다. 한 개씩 열며 첫 20개 후에는 계속 열기를 선택하세요.</p></div><div class="toolbar"><button id="backup-merge" disabled>검토한 대로 가져오기</button><button id="backup-restore" class="primary" disabled>백업의 탭 복원</button></div><hr><h2>디스크 폴더에도 백업</h2><p class="small muted">선택한 폴더에만 저장합니다. 권한이 없으면 다시 묻지 않고 실패로 알립니다. 이전 백업 파일은 자동으로 지우지 않습니다. JSON은 암호화되지 않으므로 메모에 적은 민감한 문장은 직접 확인하세요.</p><label>자동 백업<select id="backup-interval"><option value="off">끄기</option><option value="daily">하루마다</option><option value="weekly">일주일마다</option></select></label><p id="disk-status" class="small"></p><div class="toolbar"><button id="disk-connect">백업 폴더 선택</button><button id="disk-allow">폴더 접근 허용</button><button id="disk-save">연결 폴더에 전체 백업</button><button id="disk-incremental">마지막 전체 백업 이후 변경분</button><button data-action="export">전체 JSON 다운로드</button><button data-action="export-txt">보관함 URL을 TXT로</button></div><hr><h2>데이터 비우기</h2><p class="small muted">두 저장 위치는 따로 삭제합니다. 대상 확인 → 동의 2개 → “삭제합니다” 직접 입력을 모두 마쳐야 삭제합니다.</p><div class="clear-panels"><div><h3>브라우저 안의 데이터</h3><p>링크·폴더·탭 묶음·복구본·휴지통을 비웁니다. 디스크 파일과 브라우저 북마크·방문 기록은 유지됩니다.</p><button id="clear-browser" class="danger">브라우저 데이터 비우기</button></div><div><h3>연결 폴더의 백업 파일</h3><p>이 폴더의 URL 서랍 백업 JSON만 검사해 삭제합니다. 다른 파일·하위 폴더·페이지 아카이브는 제외합니다.</p><button id="clear-local" class="danger">로컬 백업 파일 비우기</button></div></div><hr><h2>개인정보 · 지원</h2><p class="small muted">URL·메모는 브라우저와 직접 저장한 파일에 보관합니다. 자동 복구 저장은 직접 켤 때만 동작합니다. 지원용 정보에는 URL과 메모가 포함되지 않습니다.</p><div class="toolbar"><a href="privacy.html" target="_blank" rel="noopener">개인정보·보관 범위 안내</a><button data-action="support-export">지원용 정보 저장</button></div>`;
  mountMigrationTools(root,{refreshInit,onImported,saveToDisk:async()=>{
    const saved=await saveDiskBackup(config,await rpc('transferExport'));config=await diskConfig();status();return saved;
  }});
  const status=()=>{$('#disk-status',root).textContent=config?`연결 폴더: ${config.name} · ${config.lastSaved?`마지막 백업 ${dateText(config.lastSaved)}`:'아직 이 폴더에 백업하지 않았습니다.'}`:'연결된 디스크 폴더가 없습니다.';};status();
  const interval=$('#backup-interval',root),duplicates=$('#backup-duplicates',root);
  interval.value=['daily','weekly'].includes(settings.backupInterval)?settings.backupInterval:'off';
  duplicates.value=['keep','newer'].includes(settings.duplicatePolicy)?settings.duplicatePolicy:'skip';
  const allow = $('#disk-allow',root);
  function paintBackup(failed) {
    hasBackupFailed = failed;
    allow.textContent = failed ? '폴더 접근 허용 후 백업 재시도' : '폴더 접근 허용';
  }
  paintBackup(hasBackupFailed);
  interval.addEventListener('backup-status', async event=>{
    paintBackup(event.detail.failed);
    if (!busy) interval.value=event.detail.interval || 'off';
    try { config=await diskConfig(); status(); } catch(error) { toast(error.message,true); }
  });
  const task=fn=>async event=>{event.stopPropagation();if(busy)return;busy=true;const button=event.currentTarget;button.disabled=true;try{await fn();}catch(error){if(error.name!=='AbortError')toast(error.message,true);}finally{busy=false;if(button.isConnected)button.disabled=false;}};
  $('#disk-connect',root).onclick=task(async()=>{config=await chooseDiskFolder();status();toast(`백업 폴더를 연결했습니다: ${config.name}. 백업 저장을 눌러 파일을 만드세요.`);});
  allow.onclick=task(async()=>{if(hasBackupFailed)return fullDiskBackup(refreshInit,true);await diskPermission(config,true);toast('폴더 접근을 허용했습니다.');});
  $('#disk-save',root).onclick=task(()=>fullDiskBackup(refreshInit));
  $('#disk-incremental',root).onclick=task(async()=>{const saved=await saveDiskBackup(config,await rpc('export',{incremental:true}));config=await diskConfig();status();toast(`변경분 저장·검증 완료: ${saved.name}${saved.warning?` · ${saved.warning}`:''}`);});
  let source='';
  const previewFile=async()=>{
    const version=fileVersion,text=raw;if(!text)return;
    const preview=await rpc('import',{raw:text,apply:false,mode:$('#backup-mode',root).value,duplicates:duplicates.value});
    if(!root.isConnected||version!==fileVersion)return;
    const records=validateBackup(JSON.stringify({app:'url-drawer',schemaVersion:1,records:JSON.parse(text).records}));
    const groups=records.filter(r=>r.type==='group'&&!r.deletedAt),links=records.filter(r=>r.type==='link'&&!r.deletedAt);
    const integrity=preview.legacy?'무결성 값 없는 이전 형식':'무결성 검사 통과';
    const incremental=preview.kind==='incremental'?` · 증분 백업 · 파일에만 있고 여기엔 없는 ${preview.removedIds}개는 지우지 않음`:'';
    $('#backup-preview',root).textContent=`${source}검토 완료 · ${integrity}${incremental} · 추가 ${preview.added}개 · 갱신 ${preview.updated}개 · 건너뜀 ${preview.skipped}개${preview.fits?'':' · 용량이 부족해 가져오면 거부됩니다'}`;
    const choices=[];
    if(groups.length)choices.push('<option value="groups">모든 탭 묶음 합쳐 복원</option>',...groups.map(r=>`<option value="${esc(`group:${r.id}`)}">${esc(r.title)} · ${r.tabs.length}개 탭</option>`));
    if(links.length)choices.push(`<option value="links">저장 링크 ${links.length}개 복원</option>`);
    if(groups.length&&links.length)choices.push('<option value="all">탭 묶음과 저장 링크 모두 복원</option>');
    $('#backup-scope',root).innerHTML=choices.join('');$('#backup-restore-options',root).hidden=!choices.length;$('#backup-import-options',root).hidden=false;
    $('#backup-merge',root).disabled=false;$('#backup-restore',root).disabled=!choices.length;
  };
  $('#backup-mode',root).onchange=()=>{if(raw)previewFile().catch(error=>toast(error.message,true));};
  interval.onchange=task(async()=>{settings={...await rpc('settings',{backupInterval:interval.value})};await refreshInit();toast(interval.value==='off'?'자동 백업을 껐습니다.':'권한이 있는 폴더에 예약한 시각에 백업합니다. 실패하면 이 화면에 알립니다.');});
  duplicates.onchange=task(async()=>{settings={...await rpc('settings',{duplicatePolicy:duplicates.value})};if(raw)await previewFile();toast('중복 URL 처리 방식을 저장했습니다.');});
  mountDrive(root,async(text,name)=>{
    ++fileVersion;
    $('#backup-file',root).value='';
    $('#backup-merge',root).disabled=$('#backup-restore',root).disabled=true;
    $('#backup-restore-options',root).hidden=$('#backup-import-options',root).hidden=true;
    $('#backup-preview',root).textContent='';
    raw=text;
    source='Google Drive · '+name+' · ';
    try{await previewFile();}catch(e){if(raw===text)raw=null;throw e;}
    $('#backup-preview',root).scrollIntoView({block:'center'});
  });
  $('#backup-file',root).onchange=async event=>{
    source='';
    const version=++fileVersion;raw=null;$('#backup-merge',root).disabled=$('#backup-restore',root).disabled=true;$('#backup-restore-options',root).hidden=$('#backup-import-options',root).hidden=true;$('#backup-preview',root).textContent='';
    const file=event.target.files[0];if(!file)return;
    try{
      if(file.size>LIMITS.backup)throw new Error('JSON 파일은 32MB 이하로 선택해주세요.');
      const text=await file.text();
      if(!root.isConnected||version!==fileVersion)return;
      raw=text;await previewFile();
    }catch(error){if(version===fileVersion)raw=null;if(root.isConnected&&version===fileVersion){$('#backup-preview',root).textContent=error.message;toast(error.message,true);}}
  };
  $('#backup-merge',root).onclick=task(async()=>{if(!raw)return;const mode=$('#backup-mode',root).value;if(!confirm(mode==='update'?'같은 항목 중 파일 쪽이 더 최근인 것만 갱신할까요? 더 최근인 로컬 항목과 파일에 없는 자료는 유지됩니다.':'기존 자료에 병합할까요? 같은 항목은 선택한 중복 정책대로 처리하고, 없는 자료는 지우지 않습니다.'))return;const result=await rpc('import',{raw,apply:true,mode,duplicates:duplicates.value});await refreshInit();toast(`추가 ${result.added}개 · 갱신 ${result.updated}개 · 건너뜀 ${result.skipped}개`);});
  $('#backup-restore',root).onclick=task(async()=>{if(!raw)return;const tabs=await rpc('backupTabs',{raw,scope:$('#backup-scope',root).value,dedupe:$('#backup-dedupe',root).checked});await beginOpen(tabs,{restore:true,skipExisting:$('#backup-skip-open',root).checked});});
  $('#clear-browser',root).onclick=task(async()=>{
    const plan=await rpc('prepareClearBrowser');
    const consent=await confirmDeletion({title:'브라우저 데이터 비우기',description:`URL 서랍 내부 ${plan.total}개 항목을 영구 삭제합니다. 디스크 백업 파일은 삭제하지 않습니다. 자동 복구 저장도 꺼집니다.`,items:[`링크 ${plan.counts.links}개`,`탭 묶음 ${plan.counts.groups}개`,`폴더 ${plan.counts.folders}개`,`복구본 ${plan.counts.recovery}개`,`위 항목 중 휴지통 ${plan.counts.trash}개 포함`]});
    if(!consent)return;await rpc('clearBrowser',{token:plan.token,...consent});await onBrowserCleared();toast('브라우저 데이터를 비웠습니다. 디스크 백업 파일은 유지됩니다.');
  });
  $('#clear-local',root).onclick=task(async()=>{
    const plan=await localDeletePlan(config);if(!plan.files.length){toast('삭제할 URL 서랍 백업 파일이 없습니다.');return;}
    const consent=await confirmDeletion({title:'로컬 백업 파일 비우기',description:`선택한 폴더 “${config.name}”의 URL 서랍 백업 ${plan.files.length}개를 영구 삭제합니다. 브라우저 내부 자료와 나머지 ${plan.ignored}개 항목은 유지됩니다.`,items:plan.files.map(file=>file.name)});
    if(!consent)return;const result=await deleteLocalBackups(plan,consent);config=await diskConfig();status();toast(`로컬 백업 ${result.deleted}개 삭제 완료. 브라우저 자료는 유지됩니다.`);
  });
}
