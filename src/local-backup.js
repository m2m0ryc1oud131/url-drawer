import {LIMITS,validateBackup,bytes} from './core.js';
import {validateMigration} from './migration.js';
import {appendVersionList, versionEntry} from './data-protect.js';
import {isEncryptedVault, validateVaultEnvelope} from './crypto-vault.js';
async function validateDiskFile(content){
  let data;try{data=JSON.parse(content);}catch{throw new Error('올바른 JSON 파일이 아닙니다.');}
  if(isEncryptedVault(data))validateVaultEnvelope(data);
  else if(data?.schemaVersion===2)await validateMigration(content);
  else validateBackup(content);
}
let connection;
const request=req=>new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
async function vault(mode,operation){
  if(!connection)connection=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('url-drawer-disk',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('config');
    req.onsuccess=()=>{req.result.onversionchange=()=>{req.result.close();connection=null;};resolve(req.result);};req.onerror=()=>reject(req.error);
  });
  const tx=connection.transaction('config',mode),done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);tx.onerror=()=>reject(tx.error);});
  try{const result=await operation(tx.objectStore('config'));await done;return result;}catch(error){try{tx.abort();}catch{ /* 이미 종료된 트랜잭션은 무시합니다. */ }await done.catch(()=>{});throw error;}
}
export const localConfig = key => vault('readonly', store => request(store.get(key)));
export const storeLocalConfig = (key, value) => vault('readwrite', store => request(store.put(value, key)));
export async function diskConfig(){return await vault('readonly',store=>request(store.get('disk'))) || null;}
export async function chooseDiskFolder(){
  if(!window.showDirectoryPicker)throw new Error('이 브라우저는 폴더 연결을 지원하지 않습니다. 전체 JSON 백업 다운로드를 이용해주세요.');
  const handle=await window.showDirectoryPicker({id:'url-drawer-backups',mode:'readwrite'});
  const config={handle,name:handle.name,lastSaved:null};
  await vault('readwrite',store=>request(store.put(config,'disk')));return config;
}
export async function diskPermission(config,prompt=false){
  if(!config?.handle)throw new Error('백업 폴더를 먼저 연결해주세요.');
  const descriptor={mode:'readwrite'};
  const granted=prompt?await config.handle.requestPermission(descriptor):await config.handle.queryPermission(descriptor);
  if(granted!=='granted')throw new Error('연결 폴더 접근 권한이 필요합니다. 폴더 접근 허용을 눌러주세요.');
  return config;
}
export async function saveDiskBackup(config,data,{prefix='url-drawer-backup'}={}){
  await diskPermission(config);
  const content=JSON.stringify(data);await validateDiskFile(content);
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  const safePrefix=/^url-drawer-(?:backup|vault|transfer)$/.test(prefix)?prefix:'url-drawer-backup';
  const name=`${safePrefix}-${stamp}-${crypto.randomUUID().slice(0,8)}.json`;
  try{await config.handle.getFileHandle(name);throw new Error('같은 이름의 파일이 있습니다. 다시 저장해주세요.');}catch(error){if(error.name!=='NotFoundError')throw error;}
  const file=await config.handle.getFileHandle(name,{create:true});let stream;
  try{
    stream=await file.createWritable();await stream.write(content);await stream.close();
    const read=await file.getFile();if(await read.text()!==content)throw new Error('저장한 파일 검증에 실패했습니다.');
  }catch(error){await stream?.abort().catch(()=>{});throw error;}
  const next={...config,lastSaved:Date.now(),lastFile:name};
  await vault('readwrite',store=>request(store.put(next,'disk')));
  const saved={name,size:bytes(content),at:next.lastSaved,warning:''};
  const indexName='url-drawer-backup-versions.json';
  try{
    let current=[];
    try{
      const existing=await config.handle.getFileHandle(indexName);
      const parsed=JSON.parse(await (await existing.getFile()).text());
      if(!Array.isArray(parsed)) throw new Error('손상');
      current=parsed;
    }catch(error){
      if(error.name!=='NotFoundError'){saved.warning='버전 목록 파일이 손상되어 갱신하지 않았습니다. 백업 파일은 저장되었습니다.';return saved;}
    }
    const kind=isEncryptedVault(data)?`encrypted-${data.purpose}`:(data.kind||'full');
    const list=appendVersionList(current, versionEntry({name,bytes:saved.size,at:saved.at,kind,integrity:data.integrity||data.iv||''}));
    const handle=await config.handle.getFileHandle(indexName,{create:true});
    const indexStream=await handle.createWritable();
    await indexStream.write(JSON.stringify(list));
    await indexStream.close();
  }catch{saved.warning='버전 목록을 갱신하지 못했습니다. 백업 파일은 저장되었습니다.';}
  return saved;
}
const managedName=name=>name!=='url-drawer-backup-versions.json' && /^url-drawer-(?:backup|recovery|transfer|vault|sync-vault)-[a-z\d_.() -]+\.json$/i.test(name);
async function overwriteFileBeforeDelete(fileHandle, byteSize){
  if(typeof fileHandle?.createWritable!=='function'||byteSize<=0)return 0;
  const chunkMax=65536;
  for(const pass of ['random','zero']){
    const stream=await fileHandle.createWritable();
    try{
      let remaining=byteSize;
      while(remaining>0){
        const len=Math.min(chunkMax,remaining);
        const buf=new Uint8Array(len);
        if(pass==='random')crypto.getRandomValues(buf);
        await stream.write(buf);
        remaining-=len;
      }
      await stream.close();
    }catch(error){
      await stream.abort().catch(()=>{});
      throw error;
    }
  }
  return byteSize;
}
async function digest(value){const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('');}
export async function localDeletePlan(config){
  await diskPermission(config);const files=[];let ignored=0,scanned=0;
  for await(const [name,handle] of config.handle.entries()){
    if(++scanned>2000)throw new Error('폴더에 항목이 너무 많습니다. URL 서랍 전용 백업 폴더를 선택해주세요.');
    if(handle.kind!=='file'||!managedName(name)){ignored++;continue;}
    const file=await handle.getFile();
    if(file.size>LIMITS.backup){ignored++;continue;}
    const content=await file.text();
    try{await validateDiskFile(content);}catch{ignored++;continue;}
    files.push({name,size:file.size,modified:file.lastModified,hash:await digest(content)});
    if(files.length>500)throw new Error('한 번에 500개 백업 파일까지만 삭제할 수 있습니다. 별도 폴더로 나눠주세요.');
  }
  return {config,files:files.sort((a,b)=>a.name.localeCompare(b.name)),ignored,expires:Date.now()+300000};
}
export async function deleteLocalBackups(plan,consent,{shred=true}={}){
  if(consent.phrase!=='삭제합니다'||consent.agreeTarget!==true||consent.agreePermanent!==true||plan.expires<Date.now())throw new Error('삭제 확인을 다시 진행해주세요.');
  await diskPermission(plan.config);
  // Check the full list again before the first deletion. Never retarget a different folder.
  const now=await localDeletePlan(plan.config);
  if(JSON.stringify(now.files)!==JSON.stringify(plan.files))throw new Error('확인 후 로컬 파일이 바뀌었습니다. 삭제 대상을 다시 확인해주세요.');
  let deleted=0, shreddedBytes=0;
  for(const item of plan.files){
    try{
      const fileHandle=await plan.config.handle.getFileHandle(item.name);
      const file=await fileHandle.getFile();
      if(file.size!==item.size||file.lastModified!==item.modified||await digest(await file.text())!==item.hash)throw new Error('확인 후 파일이 변경되었습니다.');
      if(shred)shreddedBytes+=await overwriteFileBeforeDelete(fileHandle,file.size);
      await plan.config.handle.removeEntry(item.name,{recursive:false});deleted++;
    }catch(error){throw new Error(`${deleted}개 파쇄 후 중단했습니다. 남은 파일은 유지됩니다. ${error.message}`);}
  }
  const current=await diskConfig();
  if(current?.handle && await current.handle.isSameEntry(plan.config.handle) && plan.files.some(file=>file.name===current.lastFile))await vault('readwrite',store=>request(store.put({...current,lastSaved:null,lastFile:null},'disk')));
  return {deleted,shreddedBytes};
}
