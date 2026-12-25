import {openBackup,sealBackup} from './data-protect.js';
import {validateBackup,fingerprint} from './core.js';

const base='https://www.googleapis.com';
export const scope=base+'/auth/drive.file';
export const maxBytes=5_000_000;

const backupPattern=/^url-drawer-\d{4}-\d\d-\d\dT[\d-]+Z\.json$/;
const idPattern=/^[\w-]{1,200}$/;

export async function cloudSnapshot(records, { extras = null } = {}) {
  const active=records.filter(r=>!r.deletedAt);
  if(!active.length)throw Error('백업할 저장 항목이 없습니다.');
  // Rebuild only fields supported by the importer. Do not transmit internal metadata.
  const clean=validateBackup(JSON.stringify({app:'url-drawer',schemaVersion:1,records:active}));
  const snapshot=await sealBackup(clean, extras ? { extras } : undefined);
  const text=JSON.stringify(snapshot);
  const size=new TextEncoder().encode(text).length;
  if(size>maxBytes)throw Error('Drive 백업은 5 MB까지 지원합니다. 전체 JSON을 로컬에 저장하세요.');
  return {text,size,count:clean.length,hasExtras:Boolean(snapshot.extras)};
}

export async function verifyCloudText(text) {
  if(new TextEncoder().encode(text).length>maxBytes) throw Error('Drive 백업 크기 제한을 초과했습니다.');
  const result=await openBackup(text);
  if(result.legacy || result.kind!=='full' || !result.records.length || result.records.some(r=>r.deletedAt))
    throw Error('검증 가능한 전체 백업만 사용할 수 있습니다.');
  return text;
}

async function readLimited(response) {
  if(Number(response.headers.get('Content-Length'))>maxBytes)throw Error('Drive 파일이 너무 큽니다.');
  const reader=response.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
  let text='', bytes=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if(done)return text+decoder.decode();
      bytes+=value.length;
      if(bytes>maxBytes)throw Error('Drive 파일이 너무 큽니다.');
      text+=decoder.decode(value,{stream:true});
    }
  } finally {await reader.cancel().catch(()=>{});}
}

export function driveClient(identity,request=fetch,{sync=false,signal}={}) {
  const filePattern=sync?/^url-drawer-sync-\d{4}-\d\d-\d\dT[\d-]+Z\.json$/:backupPattern;
  const marker=sync?'url-drawer-add-v1':'url-drawer-v1';
  let token, permitted=new Set();
  async function disconnect(){
    const old=token;
    token=undefined;
    permitted.clear();
    if(old)await identity.removeCachedAuthToken({token:old});
  }
  async function api(path,options={},media=false){
    if(!token)throw Error('Google Drive를 먼저 연결하세요.');
    signal?.throwIfAborted();
    const response=await request(base+path,{...options,headers:{Authorization:'Bearer '+token},
      redirect:'error',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(25000)]) : AbortSignal.timeout(60000)});
    if(response.status===401){
      await disconnect();
      throw Error('인증이 만료됐습니다. 다시 연결하세요.');
    }
    if(!response.ok)throw Error('Google Drive 요청 실패 (HTTP '+response.status+'). 권한과 저장 공간을 확인하세요.');
    return media ? readLimited(response) : response.json();
  }
  return {
    get connected(){return Boolean(token);},
    async connect(interactive=true){
      const result=await identity.getAuthToken({interactive,scopes:[scope]});
      if(!result?.token || (result.grantedScopes && !result.grantedScopes.includes(scope)))
        throw Error('Drive 파일 권한을 허용해야 합니다.');
      permitted.clear();
      token=result.token;
    },
    disconnect,
    async account(){
      const {user}=await api('/drive/v3/about?fields=user(permissionId)');
      if(!user?.permissionId)throw Error('Drive 계정을 확인하지 못했습니다.');
      return fingerprint(user.permissionId);
    },
    async list(cursor=''){
      const params=new URLSearchParams({q:"trashed = false and mimeType = 'application/json' and appProperties has { key='drawer' and value='"+marker+"' }",
        spaces:'drive',fields:'nextPageToken,files(id,name,size,createdTime)',orderBy:sync?'createdTime':'createdTime desc',pageSize:'50'});
      if(cursor)params.set('pageToken',cursor);
      const data=await api('/drive/v3/files?'+params);
      const files=(data.files||[]).filter(f=>idPattern.test(f.id)&&filePattern.test(f.name));
      if(sync||!cursor)permitted.clear();
      for(const f of files)permitted.add(f.id);
      return {files,next:data.nextPageToken||''};
    },
    async upload(text){
      await verifyCloudText(text);
      const name=(sync?'url-drawer-sync-':'url-drawer-')+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
      const boundary='drawer_'+crypto.randomUUID();
      const meta={name,mimeType:'application/json',appProperties:{drawer:marker}};
      const part='--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n';
      const body=new Blob([part,JSON.stringify(meta),'\r\n',part,text,'\r\n--'+boundary+'--\r\n'],
        {type:'multipart/related; boundary='+boundary});
      const saved=await api('/upload/drive/v3/files?uploadType=multipart&fields=id,name,size',{method:'POST',body});
      if(!idPattern.test(saved.id)||saved.name!==name||Number(saved.size)!==new TextEncoder().encode(text).length)
        throw Error('저장 결과를 확인하지 못했습니다. 다시 업로드하기 전에 Drive 목록을 확인하세요.');
      return sync?saved.id:name;
    },
    async download(id){
      if(!permitted.has(id))throw Error('목록에서 백업을 선택하세요.');
      return verifyCloudText(await api('/drive/v3/files/'+id+'?alt=media',{},true));
    }
  };
}
