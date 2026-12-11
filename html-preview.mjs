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
