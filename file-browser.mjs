import fs from 'node:fs/promises';
import path from 'node:path';

export function createFileBrowser(root, {allowHidden=false}={}) {
  const inside = p => p===root || p.startsWith(root.endsWith(path.sep)?root:root+path.sep);
  const hidden = p => path.relative(root,p).split(path.sep).some(part=>part.startsWith('.'));
  function lexical(p) {
    if(typeof p!=='string' || p.includes('\0')) throw Error('Invalid path');
    const target=path.resolve(root,p);
    if(!inside(target)) throw Error('Outside model directory');
    if(!allowHidden && hidden(target)) throw Error('Hidden path');
    return target;
  }
  async function resolve(p) {
    const target=await fs.realpath(lexical(p));
    if(!inside(target)) throw Error('Outside model directory');
    if(!allowHidden && hidden(target)) throw Error('Hidden path');
    return target;
  }
  async function list(p, {showHidden=false, showLinks=false, sizes=true}={}) {
    const logical=lexical(p), dir=await resolve(p);
    const relative=path.relative(root,logical);
    showHidden=allowHidden && showHidden;
    const ancestors=new Set();
    if(showLinks) {
      let current=logical;
      while(inside(current)) {
        ancestors.add(await fs.realpath(current));
        if(current===root)break;
        current=path.dirname(current);
      }
    }
    const entries=await fs.readdir(dir,{withFileTypes:true});
    const items=(await Promise.all(entries.map(async e=>{
      if(!showHidden && e.name.startsWith('.'))return null;
      const symlink=e.isSymbolicLink();
      if(!e.isDirectory() && !e.isFile() && !(showLinks && symlink))return null;
      const entryPath=path.join(relative,e.name);
      const item={name:e.name,path:entryPath,directory:e.isDirectory()};
      if(symlink)item.symlink=true;
      try {
        const target=symlink?await resolve(entryPath):path.join(dir,e.name);
        if(symlink && !showHidden && hidden(target))return null;
        const info=symlink || (sizes && !item.directory)?await fs.stat(target):null;
        if(symlink) {
          item.directory=info.isDirectory();
          if(!item.directory && !info.isFile())throw Error('Unsupported target');
          if(item.directory && ancestors.has(target))throw Error('Circular link');
        }
        if(hidden(logical)||hidden(target)||logical!==dir||symlink||e.name.startsWith('.'))item.readOnly=true;
        if(sizes)item.size=item.directory?0:info.size;
      } catch {
        if(!symlink)return null;
        item.unavailable=true;
        item.readOnly=true;
      }
      return item;
    }))).filter(Boolean);
    items.sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name));
    return {path:relative,root,absolutePath:logical,allowHidden,items};
  }
  return {resolve,list};
}
