const {chromium}=require(process.env.URL_DRAWER_PLAYWRIGHT || 'playwright');
const path=require('node:path'), os=require('node:os'), fs=require('node:fs/promises');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'), src=path.join(root,'src');
const {version}=require('../src/manifest.json');
const zip=path.join(root,'dist','url-drawer-'+version+'.zip');
(async()=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'drawer-check-'));
  const store=path.join(temp,'store');
  let browser;
  try {
    execFileSync('python',['-c',`"""Verify packaged ZIP allowlist and extract safely."""
import json
import sys
import zipfile
from pathlib import Path

with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    expected = json.loads(Path(sys.argv[3]).read_text('utf8')) + ['LICENSE']
    assert sorted(z.namelist()) == sorted(expected)
    assert all(
        '..' not in n and not n.startswith('/') and ':' not in n and chr(92) not in n
        for n in z.namelist()
    )
    z.extractall(sys.argv[2])`,zip,store,path.join(root,'scripts/files.json')]);
    const paths=src+','+store;
    browser=await chromium.launchPersistentContext(path.join(temp,'profile'),{
      executablePath:process.env.URL_DRAWER_CHROMIUM||undefined,channel:'chromium',headless:false,
      args:['--headless=new','--disable-extensions-except='+paths,'--load-extension='+paths]});
    browser.setDefaultTimeout(8000);
    const errors=[];
    for(let i=0;i<100 && browser.serviceWorkers().length<2;i++) await new Promise(r=>setTimeout(r,100));
    const installs={};
    for(const worker of browser.serviceWorkers()){
      const info=await worker.evaluate(async()=>({name:chrome.runtime.getManifest().name,id:chrome.runtime.id,badge:await chrome.action.getBadgeText({})}));
      const dev=info.name.endsWith(' [DEV]');
      assert.equal(info.badge,'');
      const page=await browser.newPage();
      page.on('pageerror',e=>errors.push(e.message));
      const base='chrome-extension://'+info.id+'/';
      await page.goto(base+'popup.html');
      await page.goto(base+'manager.html?view=groups');
      await page.locator('.group-workspace').waitFor();
      const call=(action,data={})=>page.evaluate(async({action,data})=>{
        const r=await chrome.runtime.sendMessage({action,data});
        if (!r?.ok) throw Error(r?.error || action);
        return r.value;
      },{action,data});
      const init=await call('init');
      assert.equal(init.folders.length,0);
      assert.equal(init.settings.automatic,false);
      assert.equal(init.settings.backupInterval,'off');
      assert.equal((await call('recovery')).rows.length,0);
      assert.equal((await call('export')).records.length,0);
      assert.equal((await call('closedNote',{command:'status'})).enabled,false);
      assert.equal(await page.evaluate(async()=>{
        const {diskConfig,localConfig}=await import('./local-backup.js');
        return Boolean(await diskConfig() || await localConfig('archive-library') || await localConfig('closed-tab-note-directory'));
      }),false);
      await page.locator('[data-view=sessions]').click();
      await page.locator('#closed-connect').waitFor();
      await page.evaluate(async()=>{
        window.showDirectoryPicker=async()=> (await navigator.storage.getDirectory()).getDirectoryHandle('notes',{create:true});
      });
      await page.locator('#closed-connect').click();
      await page.locator('#closed-toggle').filter({hasText:'기록 중지'}).waitFor();
      await page.locator('#closed-toggle').click();
      await page.locator('#closed-toggle').filter({hasText:'자동 기록 시작'}).waitFor();
      installs[dev?'dev':'store']={call,id:info.id};
      console.log('PASS',info.name,'clean install, manager, note folder');
    }
    assert.notEqual(installs.dev.id,installs.store.id);
    await installs.dev.call('save',{record:{type:'link',url:'https://example.org/demo',title:'Test'}});
    assert.equal((await installs.dev.call('export')).records.length,1);
    assert.equal((await installs.store.call('export')).records.length,0);
    assert.deepEqual(errors,[]);
    console.log('PASS dev/store isolation and ZIP allowlist');
  } finally {
    await browser?.close();
    if (path.dirname(temp)===os.tmpdir() && path.basename(temp).startsWith('drawer-check-')) await fs.rm(temp,{recursive:true,force:true,maxRetries:3});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
