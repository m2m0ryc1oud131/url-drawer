const {chromium}=require(process.env.URL_DRAWER_PLAYWRIGHT||'playwright');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs/promises'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
(async()=>{
  const root=path.resolve(__dirname,'..');
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'drawer-drive-'));
  let browser;
  try{
    for (const folder of ['src','scripts']) await fs.cp(path.join(root,folder),path.join(temp,folder),{recursive:true});
    for (const file of ['package.json', 'LICENSE']) await fs.copyFile(path.join(root,file),path.join(temp,file));
    const dev='111-test.apps.googleusercontent.com', prod='222-test.apps.googleusercontent.com';
    const run=(file,args=[],client='')=>execFileSync(process.execPath,['scripts/'+file+'.mjs',...args],{cwd:temp,env:{...process.env,DRAWER_STORE_CLIENT_ID:client},stdio:'pipe'});
    run('build',[],'off');
    const oldVersion=JSON.parse(await fs.readFile(path.join(temp,'src/manifest.json'))).version;
    const oldPath=path.join(temp,'dist','url-drawer-'+oldVersion+'.zip');
    const localZip=await fs.readFile(oldPath);
    assert.ok(!localZip.includes('oauth2":') && !localZip.includes('id="drive"'));
    await fs.rename(oldPath,path.join(temp,'local.zip'));
    run('dev-oauth',[dev]);
    assert.throws(()=>run('build'));
    assert.throws(()=>run('build',[],dev));
    run('build',[],prod);
    const version=JSON.parse(await fs.readFile(path.join(temp,'src/manifest.json'))).version;
    const zip=await fs.readFile(path.join(temp,'dist','url-drawer-'+version+'.zip'));
    assert.ok(zip.includes(prod)&&!zip.includes(dev));
    const src=path.join(temp,'src');
    browser=await chromium.launchPersistentContext(path.join(temp,'profile'),{channel:'chromium',
      executablePath:process.env.URL_DRAWER_CHROMIUM||undefined,headless:false,args:['--headless=new','--disable-extensions-except='+src,'--load-extension='+src]});
    browser.setDefaultTimeout(6500);
    const worker=browser.serviceWorkers()[0]||await browser.waitForEvent('serviceworker');
    const page=await browser.newPage(),errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
      const origin='https://www.googleapis.com';
      chrome.permissions.request=async()=>true;
      chrome.identity.getAuthToken=async()=>({token:'mock'});
      chrome.identity.removeCachedAuthToken=async()=>{};
      window.driveFiles=[];
      const local=window.fetch;
      window.fetch=async(url,options)=>{
        if(!String(url).startsWith(origin))return local(url,options);
        if(url.includes('/about?'))return Response.json({user:{permissionId:'qa-1'}});
        if(options.method==='POST'){
          const parts=(await options.body.text()).split('\r\n');
          const name=JSON.parse(parts[3]).name;
          const text=parts[7];
          const data={id:'unit',name,size:String(new TextEncoder().encode(text).length)};
          window.driveFiles.push({text,data});
          return Response.json(data);
        }
        if(url.endsWith('alt=media'))return new Response(window.driveFiles[0].text);
        return Response.json({files:window.driveFiles.map(f=>f.data)});
      };
    });
    const supportUrl='https://buymeacoffee.com/m2m0ryc1oud';
    const visits=[];
    await browser.route('https://buymeacoffee.com/**',route=>{
      visits.push(route.request().url());
      return route.fulfill({contentType:'text/html',body:'<title>Mock</title>'});
    });
    const base='chrome-extension://'+new URL(worker.url()).hostname;
    await page.goto(base+'/popup.html');
    assert.equal(await page.locator('a[href*="buymeacoffee"]').count(),0);
    await page.goto('chrome-extension://'+new URL(worker.url()).hostname+'/manager.html?view=settings');
    const button=key=>page.locator('#drive-backup [data-'+key+']');
    await button('connect').waitFor();
    const about=page.locator('details.drawer-about');
    const coffee=about.locator('a[href*="buymeacoffee"]');
    assert.equal(await coffee.count(),1);
    assert.equal(await coffee.isVisible(),false);
    await about.locator('summary').press('Enter');
    assert.equal(await coffee.isVisible(),true);
    assert.ok((await about.innerText()).includes(version));
    assert.deepEqual(visits,[]);
    const [supportPage]=await Promise.all([browser.waitForEvent('page'),coffee.click()]);
    await supportPage.waitForURL(supportUrl);
    assert.deepEqual(visits,[supportUrl]);
    assert.ok(await supportPage.evaluate(()=>!window.opener && !document.referrer));
    await supportPage.close();
    await about.locator('summary').click();
    assert.equal(await coffee.isVisible(),false);
    console.log('PASS hidden support link, keyboard toggle, isolated new tab, no referrer');
    await page.evaluate(async()=>{
      const r=await chrome.runtime.sendMessage({action:'save',data:{record:{type:'link',url:'https://example.org/test',title:'검증'}}});
      if(!r.ok)throw Error(r.error);
    });
    await button('connect').click();
    await button('upload').waitFor();
    assert.equal(await page.evaluate(()=>driveFiles.length),0);
    page.once('dialog',dialog=>dialog.dismiss());
    await button('upload').click();
    await page.getByText('업로드를 취소했습니다.',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>driveFiles.length),0);
    page.once('dialog',dialog=>dialog.accept());
    await button('upload').click();
    await page.locator('#drive-backup [role=status]').filter({hasText:'저장 완료'}).waitFor();
    await page.evaluate(()=>{window.backupText=driveFiles[0].text;driveFiles[0].text=window.backupText.replace('검증','변조');});
    await button('preview').click();
    await page.locator('#drive-backup [role=status]').filter({hasText:'무결성'}).waitFor();
    assert.ok(await page.locator('#backup-merge').isDisabled());
    await page.evaluate(()=>{driveFiles[0].text=window.backupText;});
    await button('preview').click();
    await page.locator('#backup-preview').filter({hasText:'Google Drive'}).waitFor();
    assert.equal(await page.evaluate(()=>driveFiles.length),1);
    // The extension worker uses a separate, in-memory Drive in these two disposable profiles.
    async function mockCloud(sw){
      await sw.evaluate(()=>{
        self.mockFiles=[];
        self.account='qa-1';
        chrome.identity.getAuthToken=async()=>({token:'mock'});
        self.fetch=async(url,options)=>{
          if(url.includes('/about?'))return Response.json({user:{permissionId:self.account}});
          if(options.method==='POST'){
            const parts=(await options.body.text()).split('\r\n');
            const meta=JSON.parse(parts[3]);
            if(meta.appProperties.drawer!=='url-drawer-add-v1')throw Error('wrong namespace');
            const text=parts[7];
            const data={id:crypto.randomUUID(),name:meta.name,size:String(new TextEncoder().encode(text).length)};
            self.mockFiles.push({text,data});
            return Response.json(data);
          }
          if(url.endsWith('alt=media')){
            const entry=self.mockFiles.find(f=>url.includes('/'+f.data.id+'?'));
            return new Response(entry.text);
          }
          return Response.json({files:self.mockFiles.map(f=>f.data)});
        };
      });
    }
    await mockCloud(worker);
    const getFiles=sw=>sw.evaluate(()=>self.mockFiles);
    const setFiles=(sw,files)=>sw.evaluate(files=>{self.mockFiles=files;},files);
    const call=(p,action,data={})=>p.evaluate(async({action,data})=>{
      const result=await chrome.runtime.sendMessage({action,data});
      if(!result.ok)throw Error(result.error);
      return result.value;
    },{action,data});
    const account=await page.evaluate(async()=> (await import('./core.js')).fingerprint('qa-1'));
    const sync=async p=>{
      const result=await call(p,'driveSync',{command:'once',account});
      assert.ok(!result.last.error,result.last.error);
      return result.last;
    };
    const add=(p,title,url)=>call(p,'save',{forceDuplicate:true,record:{type:'link',title,url}});
    assert.equal((await call(page,'driveSync',{command:'status'})).enabled,false);
    page.once('dialog',d=>d.accept());
    await button('now').click();
    await page.locator('.drive-add-sync [role=status]').filter({hasText:'보냄 1개'}).waitFor();
    assert.equal((await sync(page)).sent,0);
    assert.equal((await getFiles(worker)).length,1);
    await add(page,'같은 주소 다른 항목','https://example.org/test');
    assert.equal((await sync(page)).sent,1);
    const launch=await chromium.launchPersistentContext(path.join(temp,'profile-b'),{channel:'chromium',
      executablePath:process.env.URL_DRAWER_CHROMIUM||undefined,headless:false,args:['--headless=new','--disable-extensions-except='+src,'--load-extension='+src]});
    try{
      const sw=launch.serviceWorkers()[0]||await launch.waitForEvent('serviceworker');
      await mockCloud(sw);
      const second=await launch.newPage();
      await second.goto('chrome-extension://'+new URL(sw.url()).hostname+'/privacy.html');
      await setFiles(sw,await getFiles(worker));
      await add(second,'노트북','https://example.org/laptop');
      const b=await sync(second);
      assert.deepEqual([b.received,b.sent],[2,1]);
      assert.equal((await call(second,'syncLinks')).length,3);
      await setFiles(worker,await getFiles(sw));
      const a=await sync(page);
      assert.deepEqual([a.received,a.sent],[1,0]);
      const original=(await call(second,'syncLinks')).find(r=>r.title==='검증');
      const update=async(p,title)=>{
        const record=await call(p,'get',{id:original.id});
        return call(p,'save',{record:{...record,title}});
      };
      await update(page,'집 수정본');
      await update(second,'노트북 수정본');
      await sync(second);
      await setFiles(worker,await getFiles(sw));
      const conflicts=await sync(page);
      assert.deepEqual([conflicts.copies,conflicts.sent],[1,1]);
      await setFiles(sw,await getFiles(worker));
      assert.equal((await sync(second)).copies,1);
      for(const p of [page,second]){
        const result=await sync(p);
        assert.deepEqual([result.received,result.sent],[0,0]);
        const titles=(await call(p,'syncLinks')).map(r=>r.title);
        assert.ok(titles.includes('집 수정본')&&titles.includes('노트북 수정본'));
      }
      console.log('PASS 2 profiles, append-only, no echo, intentional duplicates and edit conflicts');
      const repeat=page.locator('.sync-repeats');
      await repeat.locator('summary').click();
      await repeat.locator('[data-scan]').click();
      await repeat.locator('.repeat-line').first().waitFor();
      assert.equal(await repeat.locator('.repeat-line').count(),3);
      assert.equal(await repeat.locator('[data-index]:checked').count(),0);
      await repeat.locator('.repeat-line').filter({hasText:'집 수정본'}).locator('input').check();
      page.once('dialog',d=>d.accept());
      await repeat.locator('[data-trash]').click();
      await repeat.locator('[role=status]').filter({hasText:'휴지통으로 옮겼습니다'}).waitFor();
      const trashed=await call(page,'get',{id:original.id});
      await call(page,'change',{id:original.id,rev:trashed.rev,action:'purge'});
      await update(second,'삭제 뒤 수정본');
      await sync(second);
      await setFiles(worker,await getFiles(sw));
      const after=await sync(page);
      assert.deepEqual([after.sent,after.received],[0,0]);
      assert.equal((await call(page,'syncLinks')).length,3);
      assert.equal((await call(second,'syncLinks')).length,4);
      console.log('PASS manual duplicate review, selective trash, purge, local deletion retained');
      await worker.evaluate(()=>self.account='other');
      assert.match((await call(page,'driveSync',{command:'once',account})).last.error,/계정/);
      await worker.evaluate(()=>self.account='qa-1');
      page.once('dialog',d=>d.accept());
      await button('auto').click();
      await page.locator('.drive-add-sync [role=status]').filter({hasText:'자동 ON'}).waitFor();
      await page.locator('.drive-add-sync [role=status]').filter({hasText:'보냄 0개'}).waitFor();
      await add(page,'예약 전송','https://example.org/auto');
      const count=(await getFiles(worker)).length;
      await worker.evaluate(()=>chrome.alarms.create('drive-sync-soon',{when:Date.now()+100}));
      const deadline=Date.now()+6000;
      while(Date.now()<deadline && (await getFiles(worker)).length===count)await new Promise(resolve=>setTimeout(resolve,100));
      assert.equal((await getFiles(worker)).length,count+1);
      console.log('PASS changed account blocked, opt-in and scheduled upload');
      const plan=await call(second,'prepareClearBrowser');
      await call(second,'clearBrowser',{token:plan.token,phrase:'삭제합니다',agreeTarget:true,agreePermanent:true});
      assert.equal((await call(second,'syncLinks')).length,0);
      assert.equal((await call(second,'driveSync',{command:'status'})).enabled,false);
      assert.ok((await getFiles(sw)).length>0);
      console.log('PASS clear browser resets local sync history and preserves Drive');
    } finally {await launch.close();}
    await button('disconnect').click();
    await button('connect').waitFor();
    assert.equal((await call(page,'driveSync',{command:'status'})).enabled,false);
    assert.deepEqual(errors,[]);
    console.log('PASS OAuth build isolation, mocked connection, consent cancellation, upload, preview and disconnect');
  } finally {
    await browser?.close();
    if(path.dirname(temp)===os.tmpdir()&&path.basename(temp).startsWith('drawer-drive-'))await fs.rm(temp,{recursive:true,force:true,maxRetries:3});
  }
})().catch(e=>{console.error(e);process.exitCode=1});
