import test from 'node:test';
import assert from 'node:assert/strict';
import {installFakeIndexedDB} from './fake-indexeddb.js';
import {transaction} from '../src/database.js';
import {syncLibrary} from '../src/drive-sync.js';
import {findRepeats} from '../src/sync-ui.js';
import {openBackup,sealBackup} from '../src/data-protect.js';
import {validateBackup} from '../src/core.js';

installFakeIndexedDB();
globalThis.__URL_DRAWER_TEST_DB='url-drawer-test-drive-sync';
const link=(n)=>({id:'l'+n,type:'link',title:'테스트'+n,url:'https://example.org/'+n,createdAt:1,updatedAt:1,rev:1});
const clean=records=>validateBackup(JSON.stringify({app:'url-drawer',schemaVersion:1,records}));

test('중복 검사는 기본값으로 폴더, 쿼리, 해시, 끝 슬래시를 구별하고 원본을 보존한다',()=>{
  const rows=[{url:'https://example.org/x/?utm_source=abc#x',folderId:'A'},
    {url:'https://example.org/x#x',folderId:'B'},
    {url:'https://example.org/x#y',folderId:'B'},
    {url:'https://example.org/x?id=3#x',folderId:'B'}];
  const copy=structuredClone(rows);
  assert.equal(findRepeats(rows,{}).length,0);
  assert.deepEqual(findRepeats(rows,{cross:true,tracking:true,slash:true}),[rows.slice(0,2)]);
  assert.deepEqual(rows,copy);
});

test('분할 전송이 중단되어도 완료된 묶음은 다시 전송하지 않고 빠진 부분만 보낸다',async()=>{
  const links=Array.from({length:503},(_,n)=>link(n));
  await transaction('readwrite',db=>db.addAll(clean(links)));
  const files=[];
  let fail=true;
  const client={
    list:async()=>({files:files.map((_,i)=>({id:'file'+i}))}),
    async upload(text){
      if(fail&&files.length===1)throw Error('offline');
      const id='file'+files.length;
      files.push((await openBackup(text)).records);
      return id;
    },
    download(){throw Error('이미 받은 파일');}
  };
  await assert.rejects(syncLibrary(client,'test'),/offline/);
  fail=false;
  assert.equal((await syncLibrary(client,'test')).sent,3);
  assert.equal((await syncLibrary(client,'test')).sent,0);
  assert.equal(new Set(files.flat().map(r=>r.id)).size,503);
  assert.equal(files.flat().length,503);
});

test('폴더·탭 순서와 메모 유지, 페이지 단위 수신 및 손상된 파일 거부',async()=>{
  const records=clean([
    {type:'folder',id:'f1',title:'상위'},
    {type:'folder',id:'f2',title:'하위',parentId:'f1'},
    {type:'group',id:'g',title:'강의',folderId:'f2',note:'중요',tabs:[link(2),link(1)]}
  ]);
  const files=[await sealBackup(records.slice(0,2)),await sealBackup(records.slice(2))];
  const client={
    async list(cursor){return cursor?{files:[{id:'item'}]}:{files:[{id:'folders'}],next:'second'};},
    async download(id){return JSON.stringify(files[id==='folders'?0:1]);},
    async upload(){throw Error('다운로드 항목 재업로드');}
  };
  const result=await syncLibrary(client,'test');
  assert.equal(result.received,3);
  const group=await transaction('readonly',db=>db.get('g'));
  assert.deepEqual(group.tabs.map(t=>t.url),records[2].tabs.map(t=>t.url));
  assert.equal(group.note,'중요');
  assert.equal(group.folderId,'f2');
  assert.equal((await syncLibrary(client,'test')).received,0);
  files[0].records[0].title='tampered';
  await assert.rejects(syncLibrary(client,'other'),/무결성/);
});
