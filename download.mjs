import {spawn} from 'node:child_process';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('./download_folder.py', import.meta.url));

export function installDownloads(app, resolve, root, {allowHidden=false}={}) {
  let running=0;
  app.get('/api/download',async (req,res)=>{
    const requested=req.query.path;
    const hidden=allowHidden && req.query.hidden==='1';
    const links=req.query.links!=='0';
    if(typeof requested!=='string' || path.isAbsolute(requested) ||
       requested.split('/').some(p=>!p || p==='.' || p==='..'))
      return res.status(400).send('请选择根目录下的文件或文件夹');
    let target, info;
    try {
      target=await resolve(requested);
      if(target===root || (!hidden && [requested,path.relative(root,target)]
        .some(p=>p.split(path.sep).some(part=>part.startsWith('.'))))) throw Error();
      info=await stat(target);
    } catch { return res.sendStatus(404); }
    if(res.destroyed)return;
    const name=path.basename(requested);
    res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
             'Content-Security-Policy':"sandbox; default-src 'none'"});
    if(info.isFile()) {
      return res.download(target,name,{dotfiles:hidden?'allow':'deny',cacheControl:false});
    }
    if(!info.isDirectory())return res.sendStatus(404);
    if(running>=2)return res.status(429).send('正在打包其他文件夹，请稍后重试');
    res.attachment(name+'.zip').type('application/zip').set('X-Accel-Buffering','no');
    if(req.method==='HEAD')return res.end();

    const child=spawn(process.env.ARCHIVE_PYTHON || 'python3',
      ['-I',script,root,path.relative(root,target),name,hidden?'1':'0',links?'1':'0'],
      {stdio:['ignore','pipe','ignore']});
    running++;
    res.once('close',()=>{if(child.exitCode===null)child.kill();});
    // A pipe EOF alone doesn't mean the archive was completed successfully.
    const fail=message=>{
      if(res.destroyed || res.writableEnded)return;
      if(res.headersSent)return res.destroy();
      res.removeHeader('Content-Disposition');
      res.status(500).type('text/plain').send(message);
    };
    child.once('error',()=>fail('无法启动打包进程，请检查 ARCHIVE_PYTHON 和 Python 3'));
    child.stdout.once('error',()=>fail('文件夹读取失败'));
    child.once('close',code=>{
      running--;
      if(code!==0)return fail('打包失败，请检查目录权限或文件是否发生变化');
      if(!res.destroyed)res.end();
    });
    child.stdout.pipe(res,{end:false});
  });
}
