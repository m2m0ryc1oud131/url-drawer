import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {zipStore} from './zip-store.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const src = path.join(root,'src');
const names = JSON.parse(fs.readFileSync(path.join(root,'scripts/files.json'),'utf8'));
const fail = message => { throw new Error(message); };
const allowed = new Set(names);
const client = process.argv.includes('--local') ? 'off' : process.env.DRAWER_STORE_CLIENT_ID;
if (allowed.size !== names.length) fail('중복된 배포 파일명');
for (const folder of [src,path.join(src,'icons')]) {
  if (!fs.lstatSync(folder).isDirectory()) fail('소스 경로에 링크를 사용할 수 없습니다.');
  for (const file of fs.readdirSync(folder)) {
    const name = folder === src ? file : 'icons/'+file;
    if (!allowed.has(name) && !['icons','dev-badge.js'].includes(name)) fail('미등록 파일 또는 폴더를 src 밖으로 옮기세요. '+name);
  }
}
const files=names.map(name=>{
  if (!/^(?:manifest\.json|[a-z0-9-]+\.(?:html|js|css)|icons\/icon-(?:16|32|48|128)\.png)$/.test(name) || name.startsWith('dev-')) fail('허용되지 않는 파일 '+name);
  const location=path.join(src,name);
  if (!fs.lstatSync(location).isFile()) fail('일반 파일만 배포할 수 있습니다. '+name);
  const data=fs.readFileSync(location);
  if (name.endsWith('.png')) return {name,data};
  let text=data.toString('utf8');
  if (name==='manifest.json') {
    const manifest=JSON.parse(text);
    // Never ship the development OAuth registration.
    delete manifest.oauth2;
    manifest.permissions=manifest.permissions.filter(p=>p!=='identity');
    if(client!=='off'){
      if(!client)fail('스토어용 OAuth ID가 필요합니다. GOOGLE-DRIVE.md를 확인하세요.');
      if(!/^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(client))fail('Chrome 확장용 공개 클라이언트 ID를 확인하세요.');
      if(client===JSON.parse(text).oauth2?.client_id)fail('개발판과 별도인 스토어 ID를 지정하세요.');
      manifest.permissions.push('identity');
      manifest.oauth2={client_id:client,scopes:['https://www.googleapis.com/auth/drive.file']};
    }
    if (manifest.manifest_version!==3 || manifest.key || manifest.update_url || manifest.host_permissions?.length) fail('배포 설정을 확인하세요.');
    if (!/^\d+(?:\.\d+){0,3}$/.test(manifest.version)) fail('버전 형식 오류');
    for (const item of [manifest,manifest.action]) {
      const field=item===manifest?'name':'default_title';
      if (!item[field].endsWith(' [DEV]')) fail('개발판 표시가 없습니다.');
      item[field]=item[field].slice(0,-6);
    }
    text=JSON.stringify(manifest,null,2)+'\n';
  }
  if(name==='privacy.html' && client==='off'){
    text=text.replace(/<h2 id="drive">[\s\S]*?(?=<h2>닫은 탭 URL 메모)/,'')
      .replace('선택 기능인 Google Drive 백업을 연결하면 Google과 통신합니다.','');
  }
  if (name==='background.js') text=text.replace("import './dev-badge.js';",'');
  if (/dev-badge|dev-reload|\[DEV\]|127\.0\.0\.1:35731|chatgpt\.com\/c\/|[a-z]:[\\/]Users[\\/]|(?:chrome|whale)-extension:\/\/[a-p]{32}|-----BEGIN .*PRIVATE KEY/i.test(text)) fail('개발 또는 개인 정보 확인 필요 '+name);
  for (const [,file] of text.matchAll(/(?:from\s*|import\s*\(?|(?:src|href)=)['"](?:\.\/)?([\w-]+\.(?:js|css|html))['"]/g)) {
    if (!allowed.has(file)) fail(name+' 참조 파일 누락 '+file);
  }
  return {name,data:Buffer.from(text)};
});
const license = fs.readFileSync(path.join(root,'LICENSE'));
files.push({name:'LICENSE',data:license});
const {version}=JSON.parse(files.find(f=>f.name==='manifest.json').data);
const dist=path.join(root,'dist');
fs.mkdirSync(dist,{recursive:true});
if (!fs.lstatSync(dist).isDirectory()) fail('출력 폴더 링크 사용 불가');
const output=path.join(dist,'url-drawer-'+version+'.zip');
const zip=zipStore(files);
if (fs.existsSync(output)) {
  if (!fs.lstatSync(output).isFile() || !fs.readFileSync(output).equals(zip)) fail('같은 버전의 파일이 있습니다. src/manifest.json 버전을 올린 후 다시 시도하세요.');
} else fs.writeFileSync(output,zip,{flag:'wx'});
console.log(output,files.length+' files');
