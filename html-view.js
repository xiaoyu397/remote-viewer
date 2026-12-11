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

export function createHtmlView({file,preview,mode,fullscreen,sourceURL,notify,signal}) {
  let revision=0, previous='preview', controller=null;
  function stop(){revision++;controller?.abort();controller=null;}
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
    const frame=document.createElement('iframe');
    frame.title='HTML 网页预览';
    frame.className='html-preview-frame';
    frame.setAttribute('sandbox',interactive?'allow-scripts':'');
    frame.referrerPolicy='no-referrer';
    frame.src=htmlPreviewURL(file,location.origin,interactive);
    preview.append(frame);
    notify(file.name+(interactive?' · 交互预览（仅可信报告）':' · 网页预览（脚本关闭）'));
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
