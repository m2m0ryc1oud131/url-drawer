import {mountRepeats,mountSync} from './sync-ui.js';
import {rpc} from './ui.js';
import {driveClient,cloudSnapshot,scope} from './drive.js';
import {readArchiveLibrarySummary, readClosedNoteUrlsFromFolder} from './archive-sync.js';

export function mountDrive(root,preview){
  if(chrome.extension.inIncognitoContext)return;
  mountRepeats(root);
  // Keep the local-only store build free of inactive controls.
  const manifest=chrome.runtime.getManifest();
  if(!manifest.oauth2 && !manifest.name.endsWith('DEV]'))return;
  const section=document.createElement('section');
  section.id='drive-backup';
  section.innerHTML=`<h2>Google Drive 백업 <span class="pill">선택 사항</span></h2>
  <p>연결하면 이 앱이 만든 백업 목록을 조회합니다. 백업을 요청하면 저장 링크·탭 묶음·폴더·복구본·설정·카테고리·닫은 탭 기록과 이중 암호화된 보안 폴더를 Google Drive에 JSON으로 저장합니다. 일반 항목 JSON 자체는 평문이므로 민감한 자료는 왼쪽 <strong>클라우드 폴더 암호화 동기화</strong>를 권장합니다.</p>
  <p class="small muted">파일당 최대 5 MB (대용량 오프라인 보관 페이지 실물 파일은 왼쪽 클라우드 폴더 암호화 동기화 이용) · 자동 동기화 기본 OFF · <a href="privacy.html#drive" target="_blank" rel="noopener">데이터 처리 안내</a></p>
  <div class="toolbar"><button data-connect>Google Drive 연결</button><button data-upload class="primary">새 백업 저장</button><button data-disconnect>연결 종료</button></div>
  <div data-files hidden><label>내 백업<select aria-label="Drive 백업 파일"></select></label>
  <div class="toolbar"><button data-preview>불러와서 검토</button><button data-refresh>새로고침</button><button data-more>더 보기</button></div></div>
  <p role="status" aria-live="polite"></p>`;
  root.prepend(section);
  const get=key=>section.querySelector('[data-'+key+']');
  const status=section.querySelector('[role=status]'), select=section.querySelector('select');
  const oauth=manifest.oauth2;
  const client=driveClient(chrome.identity);
  const refreshSync=mountSync(section,client);
  let cursor='', busy=false;
  function paint(){
    const ready=client.connected;
    get('connect').hidden=ready;
    get('files').hidden=get('upload').hidden=get('disconnect').hidden=!ready;
    get('more').hidden=!cursor;
    for(const el of section.querySelectorAll('select,button'))if(!el.closest('.drive-add-sync'))el.disabled=busy;
    get('preview').disabled=busy||!select.value;
    if(!ready)select.replaceChildren();
    if(!oauth?.client_id||!oauth.scopes.includes(scope)||!chrome.identity?.getAuthToken){
      get('connect').disabled=true;
      status.textContent='이 빌드에서는 Google 로그인이 설정되지 않았습니다. 로컬 백업은 사용할 수 있습니다.';
    }
  }
  async function list(more=false){
    const {files,next}=await client.list(more?cursor:'');
    if(!more)select.replaceChildren();
    for(const f of files) select.add(new Option(f.name+' · '+Math.ceil(Number(f.size)/1024)+' KB',f.id));
    cursor=next;
    return select.length?'백업 '+select.length+'개 표시 중':'이 앱으로 저장한 백업이 없습니다.';
  }
  function bind(key,run){
    get(key).onclick=async()=>{
      if(busy)return;
      busy=true;paint();status.textContent='처리 중…';
      try{status.textContent=await run();}
      catch(error){
        status.textContent=error.name==='AbortError'?'취소했습니다.':error.message;
        if(key==='upload')status.textContent+=' 다시 저장하기 전에 Drive 목록을 확인하세요.';
      }finally{busy=false;paint();await refreshSync();}
    };
  }
  bind('connect',async()=>{
    if(!await chrome.permissions.request({origins:['https://www.googleapis.com/*']}))return 'Drive 접근을 허용하지 않았습니다.';
    await client.connect();
    return list();
  });
  bind('refresh',()=>list());
  bind('more',()=>list(true));
  bind('disconnect',async()=>{
    await rpc('driveSync',{command:'off'});
    await client.disconnect();
    return '연결을 종료했습니다. 기존 파일은 Drive에 남습니다. 권한 철회는 Google 계정의 연결 관리에서 가능합니다.';
  });
  bind('upload',async()=>{
    const [closedInfo, archiveInfo] = await Promise.all([
      readClosedNoteUrlsFromFolder({ prompt: false }).catch(() => ({ urls: [] })),
      readArchiveLibrarySummary({ prompt: false }).catch(() => ({ manifest: null })),
    ]);
    const exported=await rpc('export',{
      deferGeneration:true,
      closedNoteUrls: closedInfo.urls,
      archiveManifest: archiveInfo.manifest,
    });
    let data;
    try {
      data=await cloudSnapshot(exported.records, { extras: exported.extras || null });
    } catch (error) {
      if (exported.extras && error.message.includes('5 MB')) {
        data=await cloudSnapshot(exported.records);
      } else {
        throw error;
      }
    }
    const extraLabel = data.hasExtras ? ' (복구본·설정·보안 폴더 암호화본·닫은 탭 기록 포함)' : ' (용량 제한으로 기본 항목만 포함)';
    if(!section.isConnected||!confirm(`저장 항목 ${data.count}개${extraLabel}(${Math.ceil(data.size/1024)} KB)를 연결된 Google Drive에 새 JSON 파일로 저장할까요?\nURL과 메모가 포함됩니다. 기존 파일은 유지됩니다.`))return '업로드를 취소했습니다.';
    const name=await client.upload(data.text);
    try{await list();}catch{return name+' 저장 완료. 목록을 다시 조회하세요.';}
    return name+' 저장 완료';
  });
  bind('preview',async()=>{
    const uploadField=root.querySelector('#backup-file') || document.querySelector('#backup-file');
    const previous=uploadField?.files;
    const text=await client.download(select.value);
    if(uploadField && previous!==uploadField.files)return '로컬 파일 선택을 유지했습니다.';
    if(!section.isConnected)return '검토 화면을 다시 여세요.';
    await preview(text,select.selectedOptions[0].textContent);
    return '검토용으로 불러왔습니다. 아래에서 적용할 내용을 확인하세요.';
  });
  paint();
}
