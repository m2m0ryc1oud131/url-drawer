import {transaction} from './database.js';
import {bytes,canonical,fingerprint,folderHierarchy,validateBackup} from './core.js';
import {openBackup,sealBackup} from './data-protect.js';
import {driveClient,maxBytes} from './drive.js';

const autoKey='drawerDriveSync';
const lastKey='drawerDriveLast';
const periodic='drive-sync-periodic', soon='drive-sync-soon';
const current=(record)=>!record.deletedAt && ['link','folder','group'].includes(record.type);
const sanitize=records=>validateBackup(JSON.stringify({app:'url-drawer',schemaVersion:1,records}));
function comparable({rev,createdAt,updatedAt,deletedAt,...data}){return canonical(data);}
const digest=record=>fingerprint(comparable(record));
function ordered(records){
  const folders=records.filter(r=>r.type==='folder');
  return [...folderHierarchy(folders).map(item=>item.folder),...records.filter(r=>r.type!=='folder')];
}

// File receipt, revision receipts and library writes commit together. Network and
// WebCrypto work stay outside IndexedDB transactions.
export async function syncLibrary(client,account,signal,changed=()=>{}){
  const prefix='drive:'+account+':';
  const check=()=>signal?.throwIfAborted();
  const totals={received:0,sent:0,copies:0};
  check();
  await transaction('readwrite',db=>db.setMeta('drive:active',true));
  let cursor='';
  const pages=new Set();
  do {
    check();
    if(pages.has(cursor))throw Error('Drive 목록을 다시 확인하세요.');
    pages.add(cursor);
    const page=await client.list(cursor);
    cursor=page.next;
    const unseen=await transaction('readonly',db=>Promise.all(page.files.map(f=>db.meta(prefix+'file:'+f.id))));
    for(const [index,file] of page.files.entries()){
      if(unseen[index])continue;
      check();
      const opened=await openBackup(await client.download(file.id));
      if(opened.legacy||opened.kind!=='full'||opened.records.some(r=>r.deletedAt))throw Error('잘못된 동기화 파일입니다.');
      const records=ordered(opened.records);
      const hashes=await Promise.all(records.map(digest));
      const copiesByHash=await Promise.all(records.map((r,i)=>digest({...r,id:'copy-'+hashes[i]})));
      check();
      const result=await transaction('readwrite',async db=>{
        check();
        const incoming=[];
        let copies=0;
        for(const [i,record] of records.entries()){
          const hash=hashes[i], seen=prefix+'version:'+hash;
          if(await db.meta(seen))continue;
          await db.setMeta(seen,true);
          const local=await db.get(record.id);
          if(local?.deletedAt||await db.meta('drive:removed:'+record.id))continue;
          if(local){
            const a=sanitize([local])[0];
            if(comparable(a)===comparable(record))continue;
            // Same identity with different content: retain the local row and
            // materialize a stable copy. Never alias an intentional repeated URL.
            record.id='copy-'+hash;
            if(await db.get(record.id)||await db.meta('drive:removed:'+record.id))continue;
            copies++;
            await db.setMeta(prefix+'version:'+copiesByHash[i],true);
          }
          incoming.push(record);
        }
        check();
        await db.addAll(incoming);
        await db.setMeta(prefix+'file:'+file.id,true);
        return {added:incoming.length,copies};
      });
      totals.received+=result.added;
      totals.copies+=result.copies;
      if(result.added)changed();
    }
  }while(cursor);

  check();
  const snapshot=await transaction('readonly',async db=>{
    const tick=await db.meta('syncTick','initial');
    if(tick===await db.meta(prefix+'sentTick'))return null;
    const all=await Promise.all(['folder','link','group'].map(type=>db.all(type)));
    return {tick,records:all.flat().filter(current)};
  });
  if(!snapshot)return totals;
  const rows=ordered(sanitize(snapshot.records));
  let batch=[], keys=[], size=0;
  async function flush(){
    if(!batch.length)return;
    check();
    const file=await client.upload(JSON.stringify(await sealBackup(batch)));
    check();
    await transaction('readwrite',async db=>{
      check();
      await Promise.all(keys.map(key=>db.setMeta(key,true)));
      await db.setMeta(prefix+'file:'+file,true);
    });
    totals.sent+=batch.length;
    batch=[];keys=[];size=0;
  }
  for(let start=0;start<rows.length;start+=200){
    check();
    const slice=rows.slice(start,start+200);
    const hashes=await Promise.all(slice.map(digest));
    const seen=await transaction('readonly',db=>Promise.all(slice.map((record,i)=>db.meta(prefix+'version:'+hashes[i]))));
    for(const [i,record] of slice.entries()){
      if(seen[i])continue;
      const length=bytes(record)+1;
      if(length>maxBytes-1024)throw Error('한 항목이 5 MB를 넘습니다. 탭 묶음을 나누거나 로컬 백업을 사용하세요.');
      if(size+length>maxBytes-1024||batch.length>=500)await flush();
      batch.push(record);
      keys.push(prefix+'version:'+hashes[i]);
      size+=length;
    }
  }
  await flush();
  check();
  await transaction('readwrite',db=>{check();return db.setMeta(prefix+'sentTick',snapshot.tick);});
  return totals;
}

export function installDriveSync(notify) {
  let running,controller,enabled=false;
  const storage=chrome.storage.local;
  const config=async()=> (await storage.get(autoKey))[autoKey];
  async function status(){
    const data=await storage.get([autoKey,lastKey]);
    return {enabled:Boolean(data[autoKey]),busy:Boolean(running),last:data[lastKey]};
  }
  function start(account){
    if(running)throw Error('이미 동기화 중입니다.');
    if(!/^[0-9a-f]{64}$/.test(account))throw Error('Drive 계정을 먼저 연결하세요.');
    controller=new AbortController();
    const signal=controller.signal;
    running=(async()=>{
      let last;
      try{
        const client=driveClient(chrome.identity,fetch,{sync:true,signal});
        await client.connect(false);
        if(await client.account()!==account)throw Error('Drive 계정이 변경되었습니다. 자동 동기화를 끄고 다시 연결하세요.');
        const totals=await syncLibrary(client,account,signal,()=>notify('sync-data'));
        last={at:Date.now(),...totals};
      }catch(error){
        if(signal.aborted)return;
        const known=/^(Drive |Google Drive |인증이|한 항목|잘못된 동기화|저장 공간|손상된 백업)/;
        last={at:Date.now(),error:known.test(error.message)?error.message:'동기화 실패 · 인터넷 연결, Drive 로그인, 저장 공간을 확인하세요.'};
      }finally{
        if(last&&!signal.aborted)await storage.set({[lastKey]:last});
      }
    })().finally(()=>{running=null;controller=null;notify('sync-state');});
    notify('sync-state');
    return running;
  }
  async function scheduled(){
    await ready;
    const account=await config();
    if(account&&enabled&&!running)await start(account);
  }
  async function init(){
    enabled=!!await config();
    if(enabled&&!await chrome.alarms.get(periodic))await chrome.alarms.create(periodic,{periodInMinutes:15});
  }
  const ready=init();
  self.addEventListener('online',()=>void ready.then(scheduled).catch(()=>{}));
  chrome.runtime.onStartup.addListener(()=>void ready.then(scheduled).catch(()=>{}));
  chrome.alarms.onAlarm.addListener(({name})=>{
    if(name===periodic||name===soon)void ready.then(scheduled).catch(()=>{});
  });
  async function stop(){
    enabled=false;
    controller?.abort();
    await storage.remove(autoKey);
    await Promise.all([chrome.alarms.clear(periodic),chrome.alarms.clear(soon),running]);
    notify('sync-state');
  }
  return {
    changed(){
      void ready.then(()=>enabled&&chrome.alarms.create(soon,{delayInMinutes:0.5})).catch(()=>{});
    },
    async clear(){
      await ready;
      await stop();
      await storage.remove(lastKey);
    },
    async command({command,account}){
      await ready;
      if(command==='status')return status();
      if(command==='off'){await stop();return status();}
      if(!['once','on'].includes(command)||!/^[0-9a-f]{64}$/.test(account))throw Error('Drive 계정을 먼저 연결하세요.');
      if(running)throw Error('이미 동기화 중입니다.');
      const bound=await config();
      if(bound&&account!==bound)throw Error('이전 계정의 자동 동기화를 먼저 꺼주세요.');
      if(command==='on'){
        await storage.set({[autoKey]:account});
        enabled=true;
        await chrome.alarms.create(periodic,{periodInMinutes:15});
      }
      await start(account);
      return status();
    }
  };
}
