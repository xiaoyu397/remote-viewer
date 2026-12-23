import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {createFileBrowser} from '../file-browser.mjs';
import {installDownloads} from '../download.mjs';

async function fixture(t,allowHidden=false) {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'rv-download-'));
  const root=path.join(tmp,'data'), folder=path.join(root,'loopmap');
  await fs.mkdir(path.join(folder,'空目录'),{recursive:true});
  await fs.writeFile(path.join(folder,'config.json'),'{}');
  await fs.writeFile(path.join(folder,'.secret'),'hidden');
  await fs.writeFile(path.join(folder,'中文 #&%2F.txt'),'hello');
  await fs.writeFile(path.join(root,'blob'),'weights');
  await fs.writeFile(path.join(tmp,'private'),'private');
  for(const [name,target] of Object.entries({'model.safetensors':'../blob',escape:'../../private',
    loop:'.',broken:'missing',hidden:'.secret'}))await fs.symlink(target,path.join(folder,name));
  const app=express();
  const browser=createFileBrowser(root,{allowHidden});
  installDownloads(app,browser.resolve,root,{allowHidden});
  app.get('/api/list',async(req,res)=>res.json(await browser.list(req.query.path,{showLinks:true})));
  app.use(express.static(process.env.RV_TEST_DIST || 'dist'));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.close();server.closeAllConnections();await fs.rm(tmp,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port;
  const request=(file,query={},options={})=>fetch(origin+'/api/download?'+new URLSearchParams({path:file,...query}),options);
  return {request,origin};
}

function unpack(buffer) {
  return JSON.parse(execFileSync('python3',['-c',`
import io,json,sys,zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
    assert z.testzip() is None
    print(json.dumps({p:z.read(p).decode() for p in z.namelist()}))
`],{input:buffer}));
}

test('individual attachments support ranges, encoded names and access checks',async t=>{
  const {request}=await fixture(t);
  const file=await request('loopmap/中文 #&%2F.txt',{},{headers:{Range:'bytes=1-3'}});
  assert.equal(file.status,206);
  assert.match(file.headers.get('content-disposition'),/^attachment;/);
  assert.equal(await file.text(),'ell');
  for(const name of ['','..','/','../private','loopmap/escape','loopmap/.secret','loopmap/hidden']){
    assert.ok([400,404].includes((await request(name,{hidden:1})).status),name);
  }
});

test('folder archive preserves the directory tree and only visible, safe file links',async t=>{
  const {request}=await fixture(t);
  const response=await request('loopmap',{hidden:1});
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-disposition'),/loopmap.zip/);
  assert.deepEqual(unpack(Buffer.from(await response.arrayBuffer())),{
    'loopmap/':'','loopmap/空目录/':'','loopmap/config.json':'{}',
    'loopmap/model.safetensors':'weights','loopmap/中文 #&%2F.txt':'hello'
  });
});

test('hidden entries require both server and UI opt-in, links can be omitted',async t=>{
  const {request}=await fixture(t,true);
  for(const hidden of [0,1]){
    const response=await request('loopmap',{hidden,links:0});
    const files=unpack(Buffer.from(await response.arrayBuffer()));
    assert.equal(files['loopmap/.secret'],hidden?'hidden':undefined);
    assert.ok(!('loopmap/model.safetensors' in files));
  }
});

test('tree and preview toolbar trigger native downloads without changing preview',
    {skip:!process.env.RV_TEST_DIST,timeout:30000},async t=>{
  const {origin}=await fixture(t);
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({executablePath:process.env.RV_TEST_CHROMIUM ||
    (await fs.access('/usr/bin/google-chrome').then(()=>'/usr/bin/google-chrome',()=>'/usr/bin/chromium')),
    args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  async function save(locator,filename){
    const [download]=await Promise.all([page.waitForEvent('download'),locator.click()]);
    assert.equal(download.suggestedFilename(),filename);
    const bytes=await fs.readFile(await download.path());
    if(filename.endsWith('.zip'))assert.equal(unpack(bytes)['loopmap/model.safetensors'],'weights');
    else assert.equal(bytes.toString(),'weights');
  }
  await page.goto(origin);
  await save(page.getByRole('button',{name:'下载文件夹（ZIP） · loopmap'}),'loopmap.zip');
  const folder=page.locator('#files button[title="loopmap"]');
  assert.equal(await folder.getAttribute('aria-expanded'),'false');
  await folder.click();
  await save(page.getByRole('button',{name:'下载文件 · model.safetensors'}),'model.safetensors');
  assert.equal(page.url(),origin+'/');
  await page.locator('#files a[title="loopmap/model.safetensors"]').click();
  const url=page.url();
  await save(page.locator('#download'),'model.safetensors');
  await save(page.locator('#download-folder'),'loopmap.zip');
  assert.equal(page.url(),url);
  await page.goto(origin+'/?folder=loopmap');
  await save(page.locator('#download-folder'),'loopmap.zip');
});
