import {installAuth} from './auth.mjs';
import http from 'node:http';
import https from 'node:https';
import {installCheckpoints} from './checkpoint.mjs';
import {installGpu} from './gpu-server.mjs';
import {installUpdates} from './update.mjs';
import {installVideo} from './transcode.mjs';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
const {values:o}=parseArgs({allowNegative:true,options:{'tls-cert':{type:'string'},'tls-key':{type:'string'},'server-gpu':{type:'boolean',default:true},root:{type:'string',default:'.'},port:{type:'string',default:'8080'},host:{type:'string',default:'127.0.0.1'}}});
const root=await fs.realpath(o.root), base=path.dirname(fileURLToPath(import.meta.url));
const allowed=p=>p===root||p.startsWith(root.endsWith(path.sep)?root:root+path.sep);
async function resolve(p){if(typeof p!=='string')throw Error('Invalid path');const target=await fs.realpath(path.resolve(root,p));if(!allowed(target))throw Error('Outside model directory');return target;}
const app=express();app.disable('x-powered-by');
const cert = o['tls-cert'], key = o['tls-key'];
if ((cert === undefined) !== (key === undefined)) throw Error('请同时设置 --tls-cert 和 --tls-key。');
const tls = cert !== undefined;
installAuth(app, {token:process.env.RV_ACCESS_TOKEN, host:o.host, tls});
delete process.env.RV_ACCESS_TOKEN;
let server;
if (tls) {
  const privateKey = await fs.realpath(key);
  if (allowed(privateKey)) throw Error('TLS 私钥必须位于文件浏览根目录之外。');
  server = https.createServer({cert:await fs.readFile(cert), key:await fs.readFile(privateKey)}, app);
} else {
  server = http.createServer(app);
}
app.get('/api/list',async(req,res)=>{
  try {
    const dir = await resolve(req.query.path ?? '');
    const relative = path.relative(root,dir);
    if (relative.split(path.sep).some(x => x.startsWith('.'))) throw Error('Hidden directory');
    const entries = await fs.readdir(dir,{withFileTypes:true});
    const items = entries.filter(e => (e.isDirectory() || e.isFile()) && !e.name.startsWith('.'))
      .map(e => ({name:e.name, path:path.join(relative,e.name), directory:e.isDirectory()}));
    if (req.query.sizes !== '0') {
      await Promise.all(items.map(async item => {
        item.size = item.directory ? 0 : (await fs.stat(path.join(root,item.path))).size;
      }));
    }
    items.sort((a,b) => Number(b.directory)-Number(a.directory) || a.name.localeCompare(b.name));
    res.json({path:relative,items});
  } catch(e) { res.status(400).json({error:e.message}); }
});
const models=express.Router();
models.get('/model/*parts',async(req,res)=>{try{const p=await resolve(req.params.parts.join('/'));if(path.relative(root,p).split(path.sep).some(x=>x.startsWith('.')))return res.sendStatus(403);const file=await fs.stat(p);if(!file.isFile())return res.sendStatus(403);res.set('X-Content-Type-Options','nosniff');res.set('Content-Security-Policy',"sandbox; default-src 'none'");if(!/\.(jpg|jpeg|jfif|png|webp|bmp|gif|avif|ico|svg|mp4|webm|ogv|mov|m4v|mkv|avi|mp3|wav|ogg|flac)$/i.test(p))res.type('application/octet-stream');res.sendFile(p,{dotfiles:'deny',acceptRanges:file.size>0});}catch{res.sendStatus(404);}});
app.use(models);
installGpu(app,{enabled:o['server-gpu'],root,resolve,models,dist:path.join(base,'dist')});
installCheckpoints(app,resolve,root);
await installUpdates(app,{base,host:o.host});
await installVideo(app,resolve,root);
app.use(express.static(path.join(base,'dist')));
server.listen(Number(o.port),o.host,()=>{process.send?.({type:'ready'}); console.log(`GS Viewer: ${tls?'https':'http'}://${o.host.includes(':')?'['+o.host+']':o.host}:${server.address().port}\nModels: ${root}`);});
