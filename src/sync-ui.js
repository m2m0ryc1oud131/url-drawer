import {rpc,esc,dateText,toast} from './ui.js';

export function findRepeats(links,{cross,tracking,slash}){
  const groups=new Map();
  for(const item of links){
    const url=new URL(item.url);
    if(tracking){
      const params=url.search.slice(1).split('&').filter(pair=>! /^(?:utm_[^=]*|fbclid|gclid|msclkid)(?:=|$)/i.test(pair));
      url.search=params.join('&');
    }
    if(slash){let end=url.pathname.length;while(end>0&&url.pathname[end-1]==='/')end--;url.pathname=url.pathname.slice(0,end);}
    const key=JSON.stringify([cross?'':item.folderId||'',url.href]);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item);
  }
  return [...groups.values()].filter(group=>group.length>1);
}

export function mountRepeats(root){
  const section=document.createElement('details');
  section.className='sync-repeats';
  section.innerHTML=`<summary>저장 링크 중복 검사</summary>
  <p>일반 링크·즐겨찾기·가져온 북마크·보관 링크를 비교합니다. 묶음 안의 탭은 해당 묶음의 중복 검사에서 정리하세요.</p>
  <label class="check"><input type="checkbox" name="cross">다른 폴더까지 비교</label>
  <label class="check"><input type="checkbox" name="tracking">추적값 무시 (utm_*, gclid, fbclid, msclkid)</label>
  <label class="check"><input type="checkbox" name="slash">경로 끝의 / 무시</label>
  <button type="button" data-scan>중복 검사</button>
  <p role="status"></p><div data-rows></div>
  <div class="toolbar"><button data-back hidden>이전</button><button data-forward hidden>다음</button>
  <button class="danger" data-trash hidden>선택 링크 휴지통 이동</button></div>`;
  root.prepend(section);
  const get=key=>section.querySelector('[data-'+key+']');
  const status=section.querySelector('[role=status]');
  let rows=[],selected=new Set(),page=0,seq=0;
  const limit=40;
  function reset(){
    seq++;rows=[];selected.clear();page=0;
    status.textContent='';get('rows').replaceChildren();
    get('trash').hidden=get('back').hidden=get('forward').hidden=true;
  }
  function count(){
    get('trash').disabled=!selected.size;
    get('trash').textContent='선택 '+selected.size+'개 휴지통 이동';
  }
  function render(){
    get('rows').innerHTML=rows.slice(page*limit,page*limit+limit).map(({item,group},offset)=>{
      const i=page*limit+offset;
      return `<label class="repeat-line"><input type="checkbox" data-index="${i}" ${selected.has(i)?'checked':''}>
        <span><small>중복 ${group+1} · ${esc(item.folder)}${item.favorite?' · ★':''}${item.hasNote?' · 메모 있음':''}</small>
        <strong>${esc(item.title)}</strong>${esc(item.url)}</span></label>`;
    }).join('');
    get('back').hidden=!page;get('forward').hidden=(page+1)*limit>=rows.length;
    get('trash').hidden=!rows.length;count();
  }
  get('scan').onclick=async()=>{
    reset();const token=seq;
    try{
      const links=await rpc('syncLinks');
      if(token!==seq||!section.isConnected)return;
      const checks=[...section.querySelectorAll('input[name]')];
      const groups=findRepeats(links,Object.fromEntries(checks.map(el=>[el.name,el.checked])));
      rows=groups.flatMap((items,group)=>items.map(item=>({item,group})));
      status.textContent=`총 ${links.length}개 · 중복 ${groups.length}종 · 중복된 항목 ${rows.length}개. 옮길 링크만 체크하세요. 각 종류별로 하나 이상 남깁니다.`;
      render();
    }catch(e){status.textContent=e.message;}
  };
  section.onchange=event=>{
    if(event.target.name)return reset();
    const i=Number(event.target.dataset.index);
    if(event.target.checked)selected.add(i);else selected.delete(i);
    count();
  };
  section.ontoggle=()=>{if(!section.open)reset();};
  get('back').onclick=()=>{page--;render();};
  get('forward').onclick=()=>{page++;render();};
  get('trash').onclick=async()=>{
    const keep=new Set(rows.filter((_,i)=>!selected.has(i)).map(r=>r.group));
    if(rows.some(r=>!keep.has(r.group)))return toast('같은 주소마다 한 개 이상 남겨주세요.',true);
    if(selected.size>1000)return toast('한 번에 1,000개까지 옮길 수 있습니다.',true);
    if(!selected.size||!confirm(`선택한 링크 ${selected.size}개를 이 기기의 휴지통으로 옮길까요? 다른 기기와 Drive 파일은 유지합니다.`))return;
    get('trash').disabled=true;
    const items=[...selected].map(i=>rows[i].item).map(({id,rev})=>({id,rev}));
    try{
      const result=await rpc('trashMany',{items});
      reset();status.textContent=result.count+'개를 휴지통으로 옮겼습니다. 휴지통에서 복원할 수 있습니다.';
    }catch(e){reset();status.textContent=e.message;}
  };
}

export function mountSync(section,client){
  const box=document.createElement('div');
  box.className='drive-add-sync';
  box.innerHTML=`<strong>추가형 동기화</strong>
    <p>저장 링크·탭 묶음·폴더의 새 항목과 변경본을 기기 간에 추가합니다. 서로 다르게 수정된 항목은 사본으로 남습니다. 같은 URL도 따로 저장했으면 유지합니다. 동기화 파일은 Drive에 url-drawer-sync-로 시작하는 이름으로 남습니다.</p>
    <p>삭제는 이 기기에만 적용됩니다. 새 기기에서는 Drive에 남은 예전 항목도 내려받습니다.</p>
    <div class="toolbar"><button data-now>지금 동기화</button><button data-auto>자동 동기화 켜기</button></div>
    <p role="status"></p>`;
  section.querySelector('[data-files]').before(box);
  const now=box.querySelector('[data-now]'),auto=box.querySelector('[data-auto]'),status=box.querySelector('p[role=status]');
  let enabled=false,working=false,request=0;
  now.disabled=auto.disabled=true;
  function paint(state){
    if(!box.isConnected)return;
    enabled=state.enabled;
    auto.textContent=enabled?'자동 동기화 끄기':'자동 동기화 켜기';
    auto.disabled=!enabled&&(!client.connected||working||state.busy);
    now.disabled=!client.connected||working||state.busy;
    const last=state.last;
    status.textContent='자동 '+(enabled?'ON · 시작 시, 변경 약 30초 후, 15분마다':'OFF')+' · '+
      (state.busy?'동기화 중…':last?dateText(last.at)+' · '+(last.error||
        `보냄 ${last.sent}개 · 받음 ${last.received}개 · 사본 ${last.copies}개`):'아직 동기화하지 않았습니다.');
  }
  const refresh=async()=>{
    const id=++request;
    try{
      const state=await rpc('driveSync',{command:'status'});
      if(id===request)paint(state);
    }catch(e){if(id===request)status.textContent=e.message;}
  };
  async function run(command){
    if(command!=='off'){
      if(working)return;
      const prompt=command==='on'?'자동 동기화를 켜면 설정 화면을 닫아도 시작 시, 변경 후, 15분마다 변경 자료를 Google Drive로 전송합니다.':'지금 한 번 Google Drive와 양방향으로 추가합니다.';
      if(!confirm(prompt+'\nURL·제목·메모·태그와 폴더 정보가 암호화되지 않은 JSON으로 저장됩니다. 기존 파일과 다른 기기의 삭제 내역은 유지합니다. 진행할까요?'))return;
    }
    working=true;now.disabled=auto.disabled=true;
    try{
      const account=command==='off'?undefined:await client.account();
      await rpc('driveSync',{command,account});
    }catch(e){toast(e.message,true);}
    finally{working=false;await refresh();}
  }
  now.onclick=()=>run('once');
  auto.onclick=()=>run(enabled?'off':'on');
  box.addEventListener('sync-refresh',refresh);
  refresh();
  return refresh;
}
