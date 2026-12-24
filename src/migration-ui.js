import {$,rpc,toast,download,fileName,sizeText} from './ui.js';
import {LIMITS} from './core.js';

export function mountMigrationTools(root,{refreshInit,onImported,saveToDisk}){
  const section=document.createElement('section');section.className='migration-tools';
  section.innerHTML=`<h2>다른 컴퓨터로 옮기기</h2><p class="small muted">확장 폴더만 복사하면 저장 자료는 옮겨지지 않습니다. 이전 파일을 따로 저장해 함께 가져가세요.</p><ol class="small"><li>이 컴퓨터에서 <strong>이전 파일 저장</strong>을 누릅니다.</li><li>새 컴퓨터에 확장을 설치하고 이 JSON 파일도 복사합니다.</li><li>이 화면에서 <strong>이전 파일 선택</strong> 후 내용을 확인하고 가져옵니다.</li></ol><p class="small muted">링크·즐겨찾기·메모·폴더·탭 묶음·휴지통·복구본과 설정을 담습니다. 이미지·동영상·페이지 파일까지 옮기려면 아카이브의 이동 준비 · 전체 자료 저장을 사용하세요. 로그인·쿠키·방문 기록·현재 열린 탭·실행 중인 작업·폴더 접근 권한은 포함하지 않습니다. 현재 탭도 옮기려면 먼저 탭 묶음으로 저장하세요.</p><div class="toolbar"><button id="transfer-export" class="primary">이전 파일 저장</button></div><label>이전 파일 선택<input id="transfer-file" type="file" accept="application/json,.json"></label><div id="transfer-preview" class="small" role="status"></div><label class="check"><input id="transfer-settings" type="checkbox">파일의 자동 저장·시작 복구·탭 열기·우클릭 메뉴 설정도 적용</label><p class="small muted">설정을 선택하면 다음 브라우저 시작 시 자동 복원이 켜질 수 있습니다. 선택하지 않으면 현재 설정을 유지합니다. 가져오기만으로 탭을 열지는 않습니다.</p><button id="transfer-apply" disabled>확인한 자료 가져오기</button><p class="small muted">기존 자료를 덮어쓰거나 삭제하지 않습니다. 같은 URL도 메모·폴더·저장 항목이 다르면 보존합니다. 용량이 부족하면 전체 가져오기를 취소하고 기존 자료는 그대로 둡니다. 비밀번호 필드는 이전 파일에 넣지 않습니다. 보관본 비밀번호는 아카이브 폴더의 암호화 파일에만 있으며, 그 폴더는 새 컴퓨터에서 다시 연결해야 합니다. 이전 파일은 암호화되지 않으므로 메모는 직접 확인하세요.</p><hr>`;
  root.prepend(section);
  const diskButton=document.createElement('button');diskButton.id='transfer-disk';diskButton.textContent='연결 폴더에 이전 파일 저장';$('#transfer-export',section).after(diskButton);
  diskButton.onclick=async event=>{
    event.stopPropagation();if(diskButton.disabled)return;diskButton.disabled=true;
    try{const saved=await saveToDisk();toast(`디스크 이전 파일 저장·검증 완료: ${saved.name}`);}
    catch(error){toast(error.message,true);}finally{if(diskButton.isConnected)diskButton.disabled=false;}
  };
  let raw=null,generation=0,busy=false;
  const status=$('#transfer-preview',section),file=$('#transfer-file',section),settings=$('#transfer-settings',section),apply=$('#transfer-apply',section);
  const showPreview=result=>{
    const {counts,settings}=result, toggle=value=>value?'켜짐':'꺼짐';
    status.textContent=`검증 완료 · 링크 ${counts.links}개 · 탭 묶음 ${counts.groups}개 · 폴더 ${counts.folders}개 · 복구본 ${counts.recovery}개 · 휴지통 ${counts.trash}개 포함 · 추가 ${result.added}개 · 이미 보관한 자료 ${result.skipped}개 · 가져온 뒤 ${sizeText(result.expected)} / ${sizeText(LIMITS.data)}. 설정 적용 시 서랍 여러 개 ${toggle(settings.multipleDrawerTabs)}, 자동 시작 ${toggle(settings.autoStart)}, 자동 저장 ${toggle(settings.automatic)}, 시작 안내 ${toggle(settings.startupPrompt)}, 시작 자동 복원 ${toggle(settings.autoRestore)}`;
  };
  file.onchange=async()=>{
    if(busy)return;const token=++generation;raw=null;apply.disabled=true;status.textContent='';settings.checked=false;
    const selected=file.files[0];if(!selected)return;status.textContent='이전 파일을 검증하고 있습니다…';
    try{
      if(selected.size>LIMITS.backup)throw new Error('이전 파일은 32MB 이하로 선택해주세요.');
      const text=await selected.text(),result=await rpc('transferImport',{raw:text,apply:false});
      if(!section.isConnected||token!==generation)return;
      raw=text;showPreview(result);apply.disabled=false;
    }catch(error){if(section.isConnected&&token===generation){status.textContent=error.message;toast(error.message,true);}}
  };
  $('#transfer-export',section).onclick=async event=>{
    event.stopPropagation();const button=event.currentTarget;if(button.disabled)return;button.disabled=true;
    try{download(JSON.stringify(await rpc('transferExport')),fileName('url-drawer-transfer'));toast('이전 파일 저장을 요청했습니다. 다운로드된 JSON도 확장 폴더와 함께 옮겨주세요.');}
    catch(error){toast(error.message,true);}finally{if(button.isConnected)button.disabled=false;}
  };
  apply.onclick=async event=>{
    event.stopPropagation();if(busy||!raw)return;
    const text=raw,restoreSettings=settings.checked;
    if(!confirm(`확인한 자료를 가져올까요? 기존 자료는 유지됩니다.${restoreSettings?' 파일의 자동 저장·시작 복구·탭 열기·우클릭 메뉴 설정도 적용합니다.':' 현재 설정은 유지합니다.'}`))return;
    busy=true;file.disabled=settings.disabled=apply.disabled=true;
    try{
      const result=await rpc('transferImport',{raw:text,apply:true,restoreSettings});
      raw=null;status.textContent=`이전 완료 · ${result.added}개 추가 · ${result.skipped}개 이미 보관됨${result.settingsApplied?' · 파일 설정 적용':''}. 탭 묶음이나 복구 화면에서 원하는 탭을 불러오세요.`;
      await refreshInit();await onImported();toast(`자료 이전 완료 · ${result.added}개 추가`);
    }catch(error){if(section.isConnected){status.textContent=error.message;apply.disabled=!raw;}toast(error.message,true);}
    finally{busy=false;if(section.isConnected)file.disabled=settings.disabled=false;}
  };
}
