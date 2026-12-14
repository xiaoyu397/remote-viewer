import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {htmlPreviewURL} from '../html-view.js';

const project=fileURLToPath(new URL('..',import.meta.url));
const bundle=process.env.RV_TEST_BUNDLE?path.resolve(process.env.RV_TEST_BUNDLE):project;
const require=createRequire(path.join(bundle,'package.json'));
const express=require('express');
const {installHtmlPreview}=await import(pathToFileURL(path.join(bundle,'html-preview.mjs')));
const {createFileBrowser}=await import(pathToFileURL(path.join(bundle,'file-browser.mjs')));
const {chromium}=createRequire(import.meta.url)('playwright-core');

test('HTML preview renders local assets and isolates scripts, with source mode and root restrictions',{timeout:90000},async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'rv-html-'));
  const root=path.join(temp,'data');
  const report='报告 + # %2F';
  const dir=path.join(root,report);
  await fs.mkdir(dir,{recursive:true});
  const source='<!doctype html><link rel="stylesheet" href="style.css"><h1 id="heading">Metrics</h1><a href="plot.svg"><img id="plot" src="plot.png"></a><button id="action">Chart</button><p id="state">static</p><script src="chart.js"></script>';
  await fs.writeFile(path.join(dir,'index.html'),source);
  await fs.writeFile(path.join(dir,'style.css'),'#heading {color: rgb(12, 34, 56)}');
  // Use SVG for a deterministic local image.
  await fs.writeFile(path.join(dir,'plot.svg'),'<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24"/></svg>');
  const htmlSource=source.replace('plot.png','plot.svg');
  await fs.writeFile(path.join(dir,'index.html'),htmlSource);
  await fs.writeFile(path.join(dir,'chart.js'),"const state=document.querySelector('#state');state.textContent='interactive';document.querySelector('#action').onclick=()=>state.textContent='clicked';try{parent.document.body.dataset.escaped='yes'}catch{document.body.dataset.isolated='yes'}fetch('/api/list').then(()=>document.body.dataset.api='allowed').catch(()=>document.body.dataset.api='blocked');");
  await fs.writeFile(path.join(root,'outside.js'),'outside');
  await fs.writeFile(path.join(dir,'secret.txt'),'private');
  await fs.symlink('../outside.js',path.join(dir,'escape.js'));
  await fs.writeFile(path.join(root,'ordinary.txt'),'ordinary');
  const {resolve,list}=createFileBrowser(root);
  const app=express();
  app.get('/api/list',async(req,res)=>{try{res.json(await list(req.query.path||''));}catch{res.sendStatus(400);}});
  app.get('/model/*parts',async(req,res)=>{try{res.type('application/octet-stream').sendFile(await resolve(req.params.parts.join('/')));}catch{res.sendStatus(404);}});
  // Mimic a proxy that refuses authenticated assets from an opaque iframe.
  // Node HTTP assertions have no Sec-Fetch-Dest and are left unchanged.
  app.use('/api/html-preview',(req,res,next)=>{
    const dest=req.get('Sec-Fetch-Dest');
    if(dest && dest!=='empty')return res.status(401).type('text/plain').send('Remote Viewer 需要访问令牌。');
    next();
  });
  let requireLogin=false;
  app.use('/api/html-server',(req,res,next)=>{
    if(requireLogin&&req.get('Cookie')!=='auth=test')return res.sendStatus(401);
    next();
  });
  installHtmlPreview(app,resolve);
  app.use(express.static(path.join(bundle,'dist')));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{await new Promise(done=>{server.close(done);server.closeAllConnections();});await fs.rm(temp,{recursive:true,force:true});});
  const origin='http://127.0.0.1:'+server.address().port;
  const relative=report+'/index.html';
  const url=htmlPreviewURL({path:relative},origin);
  const doc=await fetch(origin+url);
  assert.equal(doc.status,200);
  assert.match(doc.headers.get('content-type'),/text\/html/);
  assert.match(doc.headers.get('content-security-policy'),/script-src 'none'/);
  assert.equal(await doc.text(),htmlSource);
  const scope=url.split('?')[0].split('/').slice(0,-1).join('/')+'/';
  for(const name of ['escape.js','secret.txt','index.html'])assert.ok(!(await fetch(origin+scope+name)).ok,name);
  assert.equal((await fetch(origin+scope+'style.css')).status,200);
  const active=await fetch(origin+htmlPreviewURL({path:relative},origin,true));
  const policy=active.headers.get('content-security-policy');
  assert.match(policy,/sandbox allow-scripts;/);
  assert.ok(!policy.includes('allow-same-origin'));
  assert.match(policy,/connect-src 'none'/);
  assert.ok(policy.includes(origin+scope));
  let executable=process.env.RV_TEST_CHROMIUM;
  for(const p of ['/usr/bin/google-chrome','/usr/bin/chromium'])if(!executable)try{await fs.access(p);executable=p;}catch{}
  assert.ok(executable,'Chromium is required');
  const browser=await chromium.launch({executablePath:executable,headless:true,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.context().addCookies([{name:'auth',value:'test',url:origin,sameSite:'Lax',httpOnly:true}]);
  const location=new URL('/',origin);location.searchParams.set('file',relative);
  await page.goto(location.href);
  const frame=page.frameLocator('#preview iframe');
  await frame.locator('#heading').waitFor();
  assert.equal(await frame.locator('#state').textContent(),'static');
  assert.equal(await frame.locator('#heading').evaluate(e=>getComputedStyle(e).color),'rgb(12, 34, 56)');
  await frame.locator('#plot').evaluate(e=>e.decode());
  assert.equal(await page.locator('#preview iframe').getAttribute('sandbox'),'allow-scripts');
  await frame.locator('#plot').click();
  await page.locator('.html-image-dialog').waitFor({state:'visible'});
  assert.match(await page.locator('.html-image-dialog img').getAttribute('src'),/^data:image\/svg\+xml;base64,/);
  await page.locator('.html-image-dialog button').click();
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#html-mode').selectOption('interactive');
  await frame.locator('body[data-isolated=yes][data-api=blocked]').waitFor();
  await frame.locator('#action').click();
  assert.equal(await frame.locator('#state').textContent(),'clicked');
  assert.equal(await page.locator('body').getAttribute('data-escaped'),null);
  await page.locator('#html-mode').selectOption('source');
  await page.locator('#preview pre').waitFor();
  assert.equal(await page.locator('#preview pre').textContent(),htmlSource);
  await page.locator('#files a[title="ordinary.txt"]').click();
  await page.locator('#preview pre').waitFor();
  assert.equal(await page.locator('#html-control').isHidden(),true);

  // Exercise the new-tab server against the same distribution with and without a login proxy.
  const name='指标 + # %2F.htm';
  const file=report+'/'+name;
  const dataDir=path.join(dir,'data');
  await fs.mkdir(dataDir);
  await fs.writeFile(path.join(dataDir,'metrics.json'),'{"score":42}');
  await fs.writeFile(path.join(dataDir,'index.html'),'<h1>Details</h1><img src="../plot.svg">');
  await fs.writeFile(path.join(dataDir,'value.js'),'export default 7;');
  await fs.writeFile(path.join(dir,'module.mjs'),"export {default} from './data/value.js';");
  await fs.writeFile(path.join(dir,'.hidden.json'),'hidden');
  await fs.writeFile(path.join(dir,'package.env'),'unsupported');
  await fs.writeFile(path.join(dir,name),`<!doctype html>
    <link rel="stylesheet" href="style.css"><h1 id="heading">Experiment</h1>
    <img id="plot" src="plot.svg"><a href="data/">Details</a><p id="score"></p>
    <script>
      fetch('data/metrics.json?v=1').then(r=>r.json()).then(data=>document.querySelector('#score').textContent=data.score);
      fetch('/api/list').then(()=>document.body.dataset.api='allowed').catch(()=>document.body.dataset.api='blocked');
      try{localStorage.getItem('key')}catch{document.body.dataset.isolated='yes'}
    </script>
    <script type="module">import value from './module.mjs';document.body.dataset.module=value;</script>`);
  const entry=new URL('/',origin);entry.searchParams.set('file',file);
  await page.goto(entry.href);
  const start=page.locator('#html-server'),stop=page.locator('#html-stop');
  page.once('dialog',dialog=>dialog.dismiss());
  await start.click();
  assert.equal(await stop.isHidden(),true);
  const api=origin+'/api/html-server';
  const post={method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({path:file})};
  assert.equal((await fetch(api,post)).status,403);
  post.headers['X-RV-HTML-Server']='1';
  for(const bad of ['../x.html',report+'/../index.html',report+'/style.css']){
    assert.ok(!(await fetch(api,{...post,body:JSON.stringify({path:bad})})).ok);
  }
  for(const proxy of [false,true])await t.test(proxy?'HTML Server behind a cookie proxy':'HTML Server over HTTP',async()=>{
    requireLogin=proxy;
    const opened=page.context().waitForEvent('page',{timeout:5000});
    page.once('dialog',dialog=>dialog.accept());
    await start.click();
    const tab=await opened;
    tab.setDefaultTimeout(5000);
    await tab.waitForURL(proxy?'**/html-server.html#**':'**/api/html-server/**');
    const view=proxy?tab.frameLocator('iframe'):tab;
    await view.locator('body[data-api=blocked][data-isolated=yes]').waitFor();
    assert.equal(await view.locator('#heading').evaluate(e=>getComputedStyle(e).color),'rgb(12, 34, 56)');
    await view.locator('#plot').evaluate(e=>e.decode());
    await view.locator('#score').getByText('42').waitFor();
    assert.equal(await tab.evaluate(()=>opener===null),true);
    await view.locator('body[data-module="7"]').waitFor();
    if(!proxy){
      const rootURL=new URL('.',tab.url());
      for(const bad of ['escape.js','.hidden.json','%2e%2e%2Foutside.js','data%2Fmetrics.json','package.env']){
        assert.equal((await fetch(new URL(bad,rootURL))).status,404);
      }
      const partial=await fetch(new URL('data/metrics.json',rootURL),{headers:{Range:'bytes=0-1'}});
      assert.equal(partial.status,206);
      assert.equal(await partial.text(),'{"');
    }
    const url=proxy?origin+new URL(tab.url()).hash.slice(1):tab.url();
    assert.equal(await start.textContent(),'进入 Server');
    await fs.writeFile(path.join(dataDir,'metrics.json'),'{"score":51}');
    await tab.reload();
    await view.locator('#score').getByText('51').waitFor();
    await fs.writeFile(path.join(dataDir,'metrics.json'),'{"score":42}');
    await view.locator('a').click();
    await view.getByRole('heading',{name:'Details'}).waitFor();
    await view.locator('img').evaluate(e=>e.decode());
    await page.reload();
    await stop.waitFor({state:'visible'});
    const again=page.context().waitForEvent('page',{timeout:5000});
    await start.click();
    const reopened=await again;
    await reopened.waitForURL(proxy?origin+'/html-server.html#'+url.slice(origin.length):url,{timeout:5000});
    await reopened.close();
    await stop.click();
    await stop.waitFor({state:'hidden'});
    assert.equal((await page.request.get(url)).status(),410);
    await tab.close();
  });
});
