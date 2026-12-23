import {installCheckpoints} from './checkpoint.mjs';
import {installArchives} from './archive.mjs';
import {installDownloads} from './download.mjs';
import {installMarkdownEditing} from './markdown-edit.mjs';
import {installGpu} from './gpu-server.mjs';
import {installUpdates} from './update.mjs';
import {installVideo} from './transcode.mjs';
import {createFileBrowser} from './file-browser.mjs';
import {installHtmlPreview} from './html-preview.mjs';
import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
const {values:o}=parseArgs({allowNegative:true,options:{'server-gpu':{type:'boolean',default:true},'allow-hidden':{type:'boolean',default:false},root:{type:'string',default:'.'},port:{type:'string',default:'8080'},host:{type:'string',default:'127.0.0.1'}}});
const root=await fs.realpath(o.root), base=path.dirname(fileURLToPath(import.meta.url));
const allowHidden=o['allow-hidden'];
const {resolve,list}=createFileBrowser(root,{allowHidden});
const app=express();app.disable('x-powered-by');
app.get('/api/list',async(req,res)=>{
  try {
    res.json(await list(req.query.path ?? '',{
      showHidden:req.query.hidden==='1',showLinks:req.query.links==='1',sizes:req.query.sizes!=='0'
    }));
  } catch(e) { res.status(400).json({error:e.message}); }
});
const models=express.Router();
models.get('/model/*parts',async(req,res)=>{try{const p=await resolve(req.params.parts.join('/'));const file=await fs.stat(p);if(!file.isFile())return res.sendStatus(403);res.set('X-Content-Type-Options','nosniff');res.set('Content-Security-Policy',"sandbox; default-src 'none'");if(!/\.(jpg|jpeg|jfif|png|webp|bmp|gif|avif|ico|svg|mp4|webm|ogv|mov|m4v|mkv|avi|mp3|wav|ogg|flac)$/i.test(p))res.type('application/octet-stream');res.sendFile(p,{dotfiles:allowHidden?'allow':'deny',acceptRanges:file.size>0});}catch{res.sendStatus(404);}});
app.use(models);
installHtmlPreview(app,resolve);
installGpu(app,{enabled:o['server-gpu'],root,resolve,models,allowHidden,dist:path.join(base,'dist')});
installCheckpoints(app,resolve,root,{allowHidden});
installArchives(app,resolve,root,{allowHidden});
installDownloads(app,resolve,root,{allowHidden});
installMarkdownEditing(app,resolve,root);
await installUpdates(app,{base,host:o.host});
await installVideo(app,resolve,root,{allowHidden});
app.use(express.static(path.join(base,'dist')));
app.listen(Number(o.port),o.host,()=>{process.send?.({type:'ready'}); console.log(`GS Viewer: http://${o.host}:${o.port}\nModels: ${root}`);});

