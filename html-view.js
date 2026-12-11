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

export function createHtmlView({file,preview,mode,fullscreen,sourceURL,notify,signal}) {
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
