import test from 'node:test';
import assert from 'node:assert/strict';
import {cloudSnapshot,driveClient,verifyCloudText,scope,maxBytes} from '../src/drive.js';
const record={id:'abc',type:'link',title:'자료',url:'https://example.org/test',note:'확인',password:'private',extra:'internal'};
const identity={getAuthToken:async args=>{
  assert.deepEqual(args,{interactive:true,scopes:[scope]});
  return {token:'test',grantedScopes:[scope]};
},removeCachedAuthToken:async()=>{}};

test('Drive backup excludes deleted rows and unrecognized fields',async()=>{
  const {text,count}=await cloudSnapshot([record,{...record,id:'b',deletedAt:10}]);
  assert.equal(count,1);
  assert.doesNotMatch(text,/private|internal/);
  assert.equal(await verifyCloudText(text),text);
  await assert.rejects(verifyCloudText(text.replace('확인','변조')));
  await assert.rejects(verifyCloudText('a'.repeat(maxBytes+1)));
  await assert.rejects(cloudSnapshot([]));
});

test('Drive requests use scoped access, new files, pagination and verified restore',async()=>{
  const {text,size}=await cloudSnapshot([record]);
  let saved;
  const client=driveClient(identity,async(url,opts)=>{
    assert.equal(new URL(url).origin,'https://www.googleapis.com');
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers.Authorization,'Bearer test');
    if(opts.method==='POST'){
      const body=await opts.body.text();
      assert.ok(body.includes(text));
      const metadata=JSON.parse(body.split('\r\n')[3]);
      assert.equal(metadata.appProperties.drawer,'url-drawer-v1');
      saved={name:metadata.name,id:'test-id',size:String(size)};
      return Response.json(saved);
    }
    if(url.endsWith('/test-id?alt=media'))return new Response(text);
    const params=new URL(url).searchParams;
    assert.match(params.get('q'),/trashed = false/);
    return Response.json({files:[saved,{name:'else.json',id:'other'}],nextPageToken:'next'});
  });
  await assert.rejects(client.list());
  await client.connect();
  await client.upload(text);
  const result=await client.list();
  assert.equal(result.files.length,1);
  assert.equal(result.next,'next');
  await assert.rejects(client.download('other'));
  assert.equal(await client.download('test-id'),text);
  await client.disconnect();
  await assert.rejects(client.download('test-id'));
});

test('Drive rejects incomplete consent and drops expired access',async()=>{
  await assert.rejects(driveClient({getAuthToken:async()=>({token:'test',grantedScopes:[]})}).connect());
  const client=driveClient(identity,async()=>new Response('',{status:401}));
  await client.connect();
  await assert.rejects(client.list(),/만료/);
  assert.equal(client.connected,false);
});
