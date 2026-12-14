// Compatibility page for authentication proxies. Only the parent uses cookies.
// Restrict both page navigation and read-only requests to one live mount.
import {parse} from 'es-module-lexer/js';
import {bundleReport,reportAssetURL} from './html-bundle.js';

// Resolve literal module imports before entering the sandbox. An import map
// keeps shared dependencies and cycles intact without granting network access.
async function prepareModules({content,url,scope,load,failures,dataURL}) {
  const imports={},names=new Map();
  const reference=(raw,base)=>{
    const href=reportAssetURL(raw,base,scope);
    if(!href)throw Error('模块必须位于报告目录内');
    if(!names.has(href)){
      if(names.size>=512)throw Error('模块数量超过限制');
      names.set(href,'rv-module-'+names.size);
    }
    return names.get(href);
  };
  function rewrite(source,base){
    let result='',offset=0;
    for(const {n,s,e,d} of parse(source)[0]){
      if(!n||!n.startsWith('.'))continue;
      const name=reference(n,base);
      result+=source.slice(offset,s)+(d===-1?name:JSON.stringify(name));
      offset=e;
    }
    return result+source.slice(offset);
  }
  const encode=source=>dataURL(new TextEncoder().encode(source),'text/javascript');
  for(const el of content.querySelectorAll('script[type="module"]')){
    try {
      const src=el.getAttribute('src');
      const code=src?'import "'+reference(src,url)+'"':rewrite(el.textContent,url);
      for(const k of ['integrity','crossorigin','referrerpolicy'])el.removeAttribute(k);
      el.textContent='';
      el.src=encode(code);
    }catch(error){failures.push(error.message);el.remove();}
  }
  // Map iterators also visit new dependencies discovered during traversal.
  for(const [href,name] of names){
    try {
      const module=await load(href.slice(scope.href.length),scope,'script');
      imports[name]=encode(rewrite(module.text,href))+'#'+name;
    }catch(error){failures.push(error.message);}
  }
  if(names.size){
    const map=document.createElement('script');
    map.type='importmap';map.textContent=JSON.stringify({imports});
    content.prepend(map);
  }
}

function scopedURL(value,base,scope) {
  if(typeof value!=='string')throw Error('无效地址');
  const url=new URL(value,base);
  if(url.origin!==scope.origin||!url.pathname.startsWith(scope.pathname)||url.username||url.password)
    throw Error('仅允许读取当前报告目录。');
  return url;
}

// Serialized into the opaque iframe, with no access to parent state.
function connectReport(){
  window.fetch=async(input,options={})=>{
    const method=options.method||input?.method||'GET';
    if(method.toUpperCase()!=='GET')throw TypeError('仅支持 GET');
    const {port1,port2}=new MessageChannel();
    const result=new Promise((resolve,reject)=>{
      port1.onmessage=({data})=>{
        port1.close();
        if(data.error)reject(new TypeError(data.error));
        else resolve(new Response(data.bytes,{status:data.status,headers:{'Content-Type':data.type}}));
      };
    });
    parent.postMessage({action:'read',path:String(input?.url??input)},'*',[port2]);
    return result;
  };
  document.addEventListener('click',event=>{
    const a=event.target.closest?.('a[href],area[href]');
    if(a){
      event.preventDefault();
      parent.postMessage({action:'open',path:a.getAttribute('href')},'*');
    }else if(event.target.dataset?.rvAnchor){
      document.getElementById(event.target.dataset.rvAnchor)?.scrollIntoView();
    }else if(event.target.matches?.('img[data-rv-image]')){
      parent.postMessage({action:'image',id:event.target.dataset.rvImage},'*');
    }
  });
}

async function load(){
  const path=location.hash.slice(1);
  const prefix=path.match(/^\/api\/html-server\/[a-f0-9]{48}\//)?.[0];
  if(!prefix)throw Error('无效的预览地址。');
  const scope=new URL(prefix,location.origin);
  const url=scopedURL(path,scope,scope);
  const server={scope,prepareModules,bridge:'('+connectReport.toString()+')()'};
  const bundle=await bundleReport(url,{interactive:true,server});
  const frame=document.createElement('iframe');
  frame.title='HTML Server';
  frame.setAttribute('sandbox','allow-scripts');
  frame.referrerPolicy='no-referrer';
  window.addEventListener('message',async event=>{
    if(event.source!==frame.contentWindow||event.origin!=='null')return;
    const {action,path,id}=event.data||{},port=event.ports[0];
    try {
      if(action==='image'){
        const image=bundle.images.get(id);
        if(!image)return;
        const dialog=document.createElement('dialog'),img=document.createElement('img');
        img.src=image.data;img.style.cssText='max-width:88vw;max-height:88vh';
        dialog.append(img);dialog.onclick=()=>dialog.close();dialog.onclose=()=>dialog.remove();
        document.body.append(dialog);dialog.showModal();return;
      }
      const target=scopedURL(path,url,scope);
      if(action==='open'){
        if(/(?:\.html?|\/)$/i.test(target.pathname))location.hash=target.pathname+target.search+target.hash;
        else location.assign(target.href);
      }else if(action==='read'&&port){
        const r=await fetch(target,{redirect:'error',credentials:'same-origin'});
        if(r.headers.get('Access-Control-Allow-Origin')!=='null')throw Error('资源不可用或 Server 已停止。');
        const bytes=await r.arrayBuffer();
        port.postMessage({bytes,status:r.status,type:r.headers.get('content-type')},[bytes]);
      }
    }catch(error){port?.postMessage({error:error.message});}
  });
  document.title=decodeURIComponent(url.pathname.split('/').pop()||'index.html')+' · HTML Server';
  frame.srcdoc=bundle.html;
  if(bundle.failures.length)console.warn('HTML Server:',bundle.failures);
  document.body.replaceChildren(frame);
}

window.addEventListener('hashchange',()=>location.reload());
load().catch(error=>document.body.textContent='无法打开报告：'+error.message+' 请从 Remote Viewer 重新启动 Server。');
