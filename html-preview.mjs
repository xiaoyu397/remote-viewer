import express from 'express';
import {randomBytes} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const html=/\.(?:html|htm)$/i;
const asset=/\.(?:css|js|mjs|png|jpe?g|jfif|webp|gif|avif|bmp|ico|svg|woff2?|ttf|otf|mp4|webm|ogv|mp3|wav|ogg|flac)$/i;
const prefix='/api/html-preview/';
const validPart=p=>typeof p==='string' && p!=='' && p!=='.' && p!=='..' && !/[/\\\0]/.test(p);
const inside=(dir,file)=>file===dir || file.startsWith(dir.endsWith(path.sep)?dir:dir+path.sep);

function decodeDirectory(token) {
  if(!/^b[A-Za-z0-9_-]*$/.test(token) || token.length>8192)throw Error('Invalid directory');
  const bytes=Buffer.from(token.slice(1),'base64url');
  if('b'+bytes.toString('base64url')!==token)throw Error('Invalid directory');
  const dir=bytes.toString('utf8');
  if(!Buffer.from(dir).equals(bytes) || (dir && !dir.split('/').every(validPart)))throw Error('Invalid directory');
  return dir;
}

function publicOrigin(value) {
  if(typeof value!=='string')throw Error('Invalid origin');
  const u=new URL(value);
  if(!['http:','https:'].includes(u.protocol) || u.origin!==value ||
     !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])$/i.test(u.hostname))throw Error('Invalid origin');
  return u.origin;
}

// Both iframe and response sandbox the document. No same-origin permission,
// forms, popups, top navigation, fetch/XHR or external resources are granted.
export function previewPolicy(origin,token,interactive) {
  decodeDirectory(token);
  const scope=publicOrigin(origin)+prefix+token+'/';
  const sandbox=interactive?'sandbox allow-scripts':'sandbox';
  const scripts=interactive?"script-src 'unsafe-inline' "+scope:"script-src 'none'";
  return [sandbox,"default-src 'none'","base-uri 'none'","form-action 'none'","frame-ancestors 'self'",
    "object-src 'none'","frame-src 'none'","worker-src 'none'","connect-src 'none'",
    scripts,"style-src 'unsafe-inline' "+scope,"img-src data: blob: "+scope,
    "font-src data: "+scope,"media-src data: blob: "+scope].join('; ');
}

export function installHtmlPreview(app,resolve) {
  installHtmlServer(app,resolve);
  app.get('/api/html-preview/:directory/*parts',async(req,res)=>{
    res.set('Cache-Control','no-store');
    res.set('X-Content-Type-Options','nosniff');
    res.set('Referrer-Policy','no-referrer');
    // Error responses and raw assets must not become active documents.
    res.set('Content-Security-Policy',"sandbox; default-src 'none'");
    try {
      const token=req.params.directory, dir=decodeDirectory(token), parts=req.params.parts;
      if(!Array.isArray(parts)||!parts.length||!parts.every(validPart))throw Error('Invalid path');
      const document=req.query.document==='1';
      const name=parts.at(-1);
      if(!(document?html:asset).test(name))return res.sendStatus(415);
      // A symlink may not escape the report directory even when --root is /.
      const directory=await resolve(dir);
      if(!(await fs.stat(directory)).isDirectory())throw Error('Invalid directory');
      const file=await resolve([dir,...parts].filter(Boolean).join('/'));
      if(!inside(directory,file) || !(document?html:asset).test(file))throw Error('Outside report directory');
      const info=await fs.stat(file);
      if(!info.isFile())throw Error('Not a file');
      if(!document && info.size>32*1024*1024)return res.sendStatus(413);
      if(document) {
        if(parts.length!==1)return res.sendStatus(400);
        if(info.size>32*1024*1024)return res.status(413).type('text/plain').send('HTML 超过 32 MiB，请下载后查看。');
        res.set('Content-Security-Policy',previewPolicy(req.query.origin,token,req.query.scripts==='1'));
        res.type('text/html; charset=utf-8');
      }
      res.sendFile(file,{dotfiles:'allow',acceptRanges:!document},error=>{
        if(error && !res.headersSent)res.sendStatus(404);
        else if(error)res.destroy();
      });
    } catch {
      if(!res.headersSent)res.sendStatus(404);
    }
  });
}

// Mount each trusted report under an unguessable URL on the existing listener.
// Never grant the document the Viewer's origin, even when opened directly.
const serverPrefix='/api/html-server';
const dataFile=/\.(?:json|jsonl|csv|tsv|txt|bin|wasm|glb|gltf|ply|splat|ksplat|spz|sog|obj|mtl|hdr|exr|webmanifest)$/i;
const serverPart=part=>validPart(part)&&!part.startsWith('.');
const served=name=>html.test(name)||asset.test(name)||dataFile.test(name);
const idleMs=30*60*1000;

function installHtmlServer(app,resolve) {
  const sessions=new Map();
  function expire(){
    for(const [id,s] of sessions)if(s.until<=Date.now())sessions.delete(id);
  }
  setInterval(expire,60000).unref();

  app.use(serverPrefix,(req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Referrer-Policy':'no-referrer','Content-Security-Policy':"sandbox; default-src 'none'"});
    next();
  });
  // The custom request header requires a preflight for cross-origin callers.
  function viewerOnly(req,res,next) {
    if(req.get('X-RV-HTML-Server')!=='1'||req.get('Origin')==='null'||
       (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site')!=='same-origin'))return res.sendStatus(403);
    next();
  }
  app.post(serverPrefix,viewerOnly,express.json({limit:'16kb'}),async(req,res)=>{
    try {
      const origin=publicOrigin(req.get('Origin'));
      const parts=req.body?.path?.split('/'), name=parts?.pop();
      if(!serverPart(name)||!html.test(name)||!parts.every(validPart))return res.sendStatus(400);
      const dir=parts.join('/'), root=await resolve(dir);
      const entry=await resolve(req.body.path);
      if(!inside(root,entry)||!html.test(entry)||!(await fs.stat(entry)).isFile()||
         !path.relative(root,entry).split(path.sep).every(serverPart))return res.sendStatus(403);
      expire();
      if(sessions.size>=64)return res.status(429).json({error:'预览服务已满，请先停止闲置的服务。'});
      const id=randomBytes(24).toString('hex');
      sessions.set(id,{dir,root,origin,until:Date.now()+idleMs});
      res.status(201).json({id,url:serverPrefix+'/'+id+'/'+encodeURIComponent(name)});
    } catch {res.status(404).json({error:'无法打开报告，请检查文件和目录权限。'});}
  });
  app.delete(serverPrefix+'/:id',viewerOnly,(req,res)=>{
    sessions.delete(req.params.id);
    res.sendStatus(204);
  });
  app.get(serverPrefix+'/:id/{*parts}',async(req,res)=>{
    const {id}=req.params, session=sessions.get(id);
    if(!session||session.until<=Date.now())return res.status(410).type('text/plain').send('预览已停止或过期，请回到 Remote Viewer 重新启动。');
    if(req.get('Service-Worker')||req.get('Sec-Fetch-Dest')==='serviceworker')return res.sendStatus(403);
    const parts=req.params.parts||[];
    if(req.path.endsWith('/')){
      if(parts.at(-1)==='')parts.pop();
      parts.push('index.html');
    }
    if(!parts.every(serverPart)||!served(parts.at(-1)))return res.sendStatus(404);
    try {
      const {root,dir,origin}=session;
      const file=await resolve([dir,...parts].filter(Boolean).join('/'));
      const relative=path.relative(root,file);
      if(!inside(root,file)||!relative.split(path.sep).every(serverPart)||!served(file)||
         html.test(file)!==html.test(parts.at(-1))||!(await fs.stat(file)).isFile())return res.sendStatus(404);
      // Sandboxed documents have opaque origins. Only this random mount
      // supports anonymous CORS, never the file browser or other APIs.
      res.set('Access-Control-Allow-Origin','null');
      if(html.test(file)){
        const scope=origin+serverPrefix+'/'+id+'/';
        res.set('Content-Security-Policy',[
          "sandbox allow-scripts","default-src 'none'","base-uri 'none'","form-action 'none'",
          "frame-ancestors 'none'","script-src 'unsafe-inline' "+scope,
          "style-src 'unsafe-inline' "+scope,"connect-src "+scope,
          "img-src data: blob: "+scope,"font-src data: "+scope,"media-src data: blob: "+scope
        ].join('; '));
        res.type('text/html; charset=utf-8');
      }
      session.until=Date.now()+idleMs;
      res.sendFile(file,{dotfiles:'allow',acceptRanges:!html.test(file)},error=>{
        if(error&&!res.headersSent)res.sendStatus(error.statusCode===416?416:404);
        else if(error)res.destroy();
      });
    } catch {if(!res.headersSent)res.sendStatus(404);}
  });
}
