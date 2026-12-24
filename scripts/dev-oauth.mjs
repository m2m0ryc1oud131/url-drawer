import fs from 'node:fs';
const file=new URL('../src/manifest.json',import.meta.url);
const manifest=JSON.parse(fs.readFileSync(file,'utf8'));
const client=process.argv[2];
if(client!=='off'&&!/^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(client))throw Error('공개 클라이언트 ID 또는 off를 입력하세요.');
manifest.permissions=manifest.permissions.filter(p=>p!=='identity');
delete manifest.oauth2;
if(client!=='off'){
  manifest.permissions.push('identity');
  manifest.oauth2={client_id:client,scopes:['https://www.googleapis.com/auth/drive.file']};
}
fs.writeFileSync(file,JSON.stringify(manifest,null,2)+'\n');
