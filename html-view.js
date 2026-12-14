import {bundleReport} from './html-bundle.js';

export const isHtml=name=>/\.(?:html|htm)$/i.test(name);

export function htmlPreviewURL(file,origin,interactive=false) {
  const parts=file.path.split('/'), name=parts.pop();
  const bytes=new TextEncoder().encode(parts.join('/'));
  let binary='';
  for(const byte of bytes)binary+=String.fromCharCode(byte);
  const dir='b'+btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const query=new URLSearchParams({document:'1',origin,scripts:interactive?'1':'0'});
  return '/api/html-preview/'+dir+'/'+encodeURIComponent(name)+'?'+query;
}

export function createHtmlView({file,preview,mode,startServer,stopServer,fullscreen,sourceURL,notify,signal}) {
  setupServer(file,startServer,stopServer,notify,signal);
  let revision=0, previous='preview', controller=null, closeImages=null;
  function stop(){revision++;controller?.abort();controller=null;closeImages?.();closeImages=null;}
  signal.addEventListener('abort',stop,{once:true});
  async function draw(value) {
    stop();
    const id=revision;
    preview.replaceChildren();
    fullscreen.hidden=value==='source';
    if(value==='source') {
      controller=new AbortController();
      try {
        const response=await fetch(sourceURL,{headers:{Range:'bytes=0-2097151'},signal:controller.signal});
        if(!response.ok)throw Error('HTTP '+response.status);
        const data=await response.text();
        if(id!==revision||signal.aborted)return;
        const total=Number(response.headers.get('Content-Range')?.split('/').at(-1)||response.headers.get('Content-Length'));
        const pre=document.createElement('pre');
        pre.textContent=data+(total>2097152?'\n\n[仅预览前 2 MiB，请下载查看完整文件]':'');
        preview.replaceChildren(pre);
        notify(file.name+' · HTML 源代码');
      }catch(error){if(id===revision&&!signal.aborted)preview.textContent='读取源码失败：'+error.message;}
      return;
    }
    const interactive=value==='interactive';
    controller=new AbortController();
    preview.textContent='正在加载报告及图片资源…';
    try {
      const bundle=await bundleReport(htmlPreviewURL(file,location.origin,interactive),{interactive,signal:controller.signal});
      if(id!==revision||signal.aborted)return;
      const frame=document.createElement('iframe');
      frame.title='HTML 网页预览';
      frame.className='html-preview-frame';
      // Static mode runs only the nonce-authorized image zoom bridge.
      // Report scripts run only in explicitly confirmed interactive mode.
      frame.setAttribute('sandbox','allow-scripts');
      frame.referrerPolicy='no-referrer';
      frame.srcdoc=bundle.html;
      const dialog=document.createElement('dialog');dialog.className='html-image-dialog';
      const bar=document.createElement('div'),label=document.createElement('span'),close=document.createElement('button');
      close.type='button';close.textContent='关闭';close.onclick=()=>dialog.close();
      const image=document.createElement('img');image.alt='报告图片';
      bar.append(label,close);dialog.append(bar,image);
      dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
      const receive=event=>{
        if(event.source!==frame.contentWindow||event.origin!=='null'||event.data?.type!=='rv-html-image')return;
        const asset=bundle.images.get(event.data.id);if(!asset)return;
        image.src=asset.data;label.textContent=asset.label;
        if(!dialog.open)dialog.showModal();
      };
      window.addEventListener('message',receive);
      closeImages=()=>{window.removeEventListener('message',receive);dialog.remove();};
      preview.replaceChildren(frame,dialog);
      const details=bundle.failures.length?' · '+bundle.failures.length+' 个资源未加载（可查看控制台）':'';
      if(bundle.failures.length)console.warn('HTML report resources:',bundle.failures);
      notify(file.name+(interactive?' · 交互预览（仅可信报告）':' · 网页预览（报告脚本关闭）')+details);
    }catch(error){
      if(id===revision&&!signal.aborted){preview.textContent='HTML 预览失败：'+error.message;notify('HTML 预览失败');}
    }
  }
  mode.value='preview';
  mode.onchange=()=>{
    if(mode.value==='interactive'&&!window.confirm('仅对你信任的 HTML 报告启用 JavaScript。脚本在隔离框架中运行，但仍可能消耗资源或尝试导航。继续？')){
      mode.value=previous;return;
    }
    previous=mode.value;
    void draw(previous);
  };
  fullscreen.onclick=()=>{preview.requestFullscreen?.().catch(error=>notify('全屏失败：'+error.message));};
  void draw('preview');
}

// Keep only the mount id across Viewer reloads, scoped to this browser tab.
const servers=new Map();
const headers={'X-RV-HTML-Server':'1','Content-Type':'application/json'};
function setupServer(file,start,stop,notify,signal) {
  const key='rv-html-server:'+file.path;
  function remember(id){
    if(!/^[a-f0-9]{48}$/.test(id))throw Error('服务地址无效');
    const session={id,url:'/api/html-server/'+id+'/'+encodeURIComponent(file.name)};
    servers.set(key,session);
    try{sessionStorage.setItem(key,id);}catch{}
    return session;
  }
  function forget(){
    servers.delete(key);
    try{sessionStorage.removeItem(key);}catch{}
  }
  try{
    const id=sessionStorage.getItem(key);
    if(id)remember(id);
  }catch{}
  function update(){
    if(signal.aborted)return;
    start.disabled=stop.disabled=false;
    start.textContent=servers.has(key)?'进入 Server':'启动 Server';
    stop.hidden=!servers.has(key);
  }
  update();
  start.onclick=async()=>{
    let session=servers.get(key);
    if(!session&&!confirm('仅为可信报告启动 Server。页面可运行 JavaScript，读取所在目录及子目录中的静态资源和数据。30 分钟无访问会自动停止。继续？'))return;
    const tab=window.open('about:blank','_blank');
    if(!tab){notify('请允许新标签页，再次点击启动 Server。');return;}
    tab.opener=null;
    tab.document.body.textContent='正在启动 HTML Server…';
    start.disabled=stop.disabled=true;
    try {
      if(session){
        const response=await fetch(session.url,{method:'HEAD',redirect:'error'});
        if(!response.ok){
          forget();
          throw Error('服务已停止或过期，请重新启动。');
        }
      }else{
        const response=await fetch('/api/html-server',{method:'POST',headers,body:JSON.stringify({path:file.path}),redirect:'error'});
        if(!response.ok)throw Error((await response.json().catch(()=>null))?.error||'HTTP '+response.status);
        session=remember((await response.json()).id);
      }
      // Opaque documents cannot send a proxy's same-site login cookie.
      // Probe without credentials before navigating to the native HTTP page.
      const probe=await fetch(session.url,{method:'HEAD',credentials:'omit',redirect:'error'}).catch(()=>null);
      const direct=probe?.ok&&probe.headers.get('Access-Control-Allow-Origin')==='null';
      tab.location.replace(direct?session.url:'/html-server.html#'+session.url);
      if(!signal.aborted)notify(file.name+' · Server 已启动'+(direct?'':'（认证代理兼容模式）'));
    }catch(error){
      tab.close();
      if(!signal.aborted)notify('启动 Server 失败：'+error.message);
    }finally{update();}
  };
  stop.onclick=async()=>{
    const session=servers.get(key);
    if(!session)return update();
    start.disabled=stop.disabled=true;
    try {
      const response=await fetch('/api/html-server/'+session.id,{method:'DELETE',headers,redirect:'error'});
      if(response.status!==204)throw Error('HTTP '+response.status);
      forget();
      if(!signal.aborted)notify(file.name+' · Server 已停止');
    }catch(error){if(!signal.aborted)notify('停止 Server 失败：'+error.message);}
    finally{update();}
  };
}
