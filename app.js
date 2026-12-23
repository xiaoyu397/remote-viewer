import './update-ui.js';
import {isHtml,createHtmlView} from './html-view.js';
import {showModel, closeModel, setModelsVisible} from './models.js';
import { showCheckpoint } from './checkpoint-view.js';
import { isArchive, showArchive } from './archive-view.js';
import { createFileTree } from './file-tree.js';
import { setupSidebar } from './sidebar.js';
import { readFileLocation, filePreviewURL, copyPreviewLink } from './file-links.js';
setupSidebar();
const $=id=>document.getElementById(id), status=s=>$('status').textContent=s;
const gs=/\.(ply|splat|ksplat|spz|sog)$/i, img=/\.(jpg|jpeg|jfif|png|webp|bmp|gif|avif|ico|svg|tiff?|heic|heif)$/i, video=/\.(mp4|webm|ogv|mov|m4v|mkv|avi)$/i, audio=/\.(mp3|wav|ogg|flac|m4a)$/i, text=/\.(txt|json|jsonl|csv|tsv|log|py|js|ts|jsx|tsx|html|css|xml|yaml|yml|toml|ini|cfg|conf|sh|bash|cpp|c|h|hpp|rs|go|java|sql|obj|mtl|ipynb)$/i;
const markdown=/\.(?:md|markdown)$/i;
const url=e=>'/model/'+e.path.split('/').map(encodeURIComponent).join('/');
const pageTitle=document.title;
let tabs=[], active=null, activePano=false, generation=0, routeEpoch=0;
let previewRequest, routeRequest, markdownSession;
let historyPosition=Number.isSafeInteger(history.state?.rvPosition)?history.state.rvPosition:0;
let currentLocation=location.href, restoringHistory=false;
history.replaceState({...history.state,rvPosition:historyPosition},'',location.href);
const fileTree = createFileTree({
  root: $('files'), search: $('search'), refresh: $('refresh'), collapse: $('collapse'),
  openFolder: $('open-folder'), folderLocation: $('folder-location'), showHidden:$('show-hidden'), showLinks:$('show-links'), notify: status,
  openFile: open, fileIcon: name => gs.test(name) ? 'model' : isArchive(name) ? 'archive' : img.test(name) ? 'image' : video.test(name) ? 'video' : 'file',
  fileHref: (entry, folder) => filePreviewURL(location.href, {file:entry.path, folder}),
  copyLink: (entry, folder) => copyPreviewLink(filePreviewURL(location.href, {file:entry.path, folder}), status),
  onWorkspaceChange: () => {cancelRoute(); syncLocation(); updateFolderDownload();}
});

function updateFolderDownload() {
  const folder=active ? active.path.split('/').slice(0,-1).join('/') : fileTree.getWorkspace();
  const button=$('download-folder');
  button.hidden=!folder;
  button.title='下载整个文件夹（ZIP） · '+folder;
  button.onclick=()=>fileTree.download({path:folder,directory:true});
}

function cancelRoute() {
  routeEpoch++;
  routeRequest?.abort();
  routeRequest=null;
  fileTree.cancelPending();
}

function syncLocation(navigation='push') {
  if(navigation==='none')return;
  const href=filePreviewURL(location.href, {file:active?.path, folder:fileTree.getWorkspace(), pano:activePano});
  if(href!==location.href) {
    if(navigation!=='replace')historyPosition++;
    history[navigation==='replace'?'replaceState':'pushState']({...history.state,rvPosition:historyPosition},'',href);
  }
  currentLocation=href;
}

function disposeMarkdown() {
  const previous=markdownSession;
  markdownSession=null;
  void previous?.destroy();
  $('preview').classList.remove('is-editing-markdown');
}

function leaveMarkdown() {
  if(markdownSession && !markdownSession.canLeave())return false;
  disposeMarkdown();
  return true;
}

function drawTabs() {
  $('tabs').replaceChildren();
  for(const e of tabs) {
    const b=document.createElement('button');
    b.className=active?.path===e.path?'active':'';
    const dirty=markdownSession?.path===e.path && markdownSession.isDirty();
    b.textContent=e.name+(dirty?' •':'')+'  ';
    b.title=e.path+(dirty?' · 未保存':'');
    b.onclick=()=>open(e);
    const x=document.createElement('span');
    x.textContent='×'; x.title='关闭'; x.style.padding='4px';
    x.onclick=ev=>{
      ev.stopPropagation();
      if(active?.path===e.path && !leaveMarkdown())return;
      closeModel(e.path);
      tabs=tabs.filter(t=>t.path!==e.path);
      if(active?.path===e.path) {
        if(tabs.length)open((gs.test(e.name) && tabs.findLast(t=>gs.test(t.name))) || tabs.at(-1));
        else reset();
      }
      drawTabs();
    };
    b.append(x);
    $('tabs').append(b);
  }
}

function reset({navigation='push'}={}) {
  if(!leaveMarkdown())return false;
  if(navigation!=='none')cancelRoute();
  previewRequest?.abort();
  generation++;
  active=null; activePano=false;
  updateFolderDownload();
  hideMarkdownControl();
  hideHtmlControl();
  setModelsVisible(false);
  $('view').hidden=true;
  $('preview').hidden=false;
  $('preview').textContent='从左侧目录选择文件';
  $('filename').textContent='文件预览';
  $('pano').hidden=$('download').hidden=$('copy-link').hidden=true;
  document.title=pageTitle;
  status('就绪');
  fileTree.select(null);
  drawTabs();
  syncLocation(navigation);
  return true;
}

async function open(e,pano=false,{navigation='push'}={}) {
  if(markdownSession?.path===e.path && navigation!=='none') {
    markdownSession.focus();
    return;
  }
  if(!leaveMarkdown())return false;
  if(navigation!=='none')cancelRoute();
  previewRequest?.abort();
  const id=++generation;
  hideMarkdownControl();
  hideHtmlControl();
  active=e;
  updateFolderDownload();
  pano=activePano=Boolean(pano && img.test(e.name));
  if(!tabs.some(t=>t.path===e.path))tabs.push(e);
  drawTabs();
  fileTree.select(e.path);
  if(!gs.test(e.name))setModelsVisible(false);
  document.title=e.name+' · Remote Viewer';
  $('filename').textContent=e.path;
  $('download').hidden=$('copy-link').hidden=false;
  $('pano').hidden=!img.test(e.name);
  $('pano').textContent=pano?'普通图片':'360° 全景';
  $('pano').onclick=()=>open(e,!pano);
  $('copy-link').onclick=()=>copyPreviewLink(filePreviewURL(location.href, {
    file:e.path, folder:fileTree.getWorkspace(), pano
  }), status);
  $('download').onclick=()=>fileTree.download(e);
  syncLocation(navigation);
  const isGS=gs.test(e.name);
  $('view').hidden=!isGS;
  const p=$('preview');
  p.hidden=isGS; p.replaceChildren();
  status(e.name);
try{
  if (isHtml(e.name)) {
    previewRequest=new AbortController();
    $('html-control').hidden=false;
    createHtmlView({file:e,preview:p,mode:$('html-mode'),fullscreen:$('html-fullscreen'),
      startServer:$('html-server'),stopServer:$('html-stop'),
      sourceURL:url(e),notify:status,signal:previewRequest.signal});
    return;
  }
  if (/\.(torch|pt|pth)$/i.test(e.name)) {
    previewRequest = new AbortController();
    await showCheckpoint(e, p, previewRequest.signal);
    return;
  }
  if (isArchive(e.name)) {
    previewRequest = new AbortController();
    await showArchive(e, p, previewRequest.signal);
    return;
  }
  const isText = markdown.test(e.name) || text.test(e.name) || !e.name.includes('.') || (e.name.startsWith('.') && !e.name.slice(1).includes('.'));
  const showSize = () => status(e.name+' · '+(e.size/1048576).toFixed(2)+' MB');
  if (e.size != null) showSize();
  else if (!isText && !isGS) {
    // Media previews can start while their size is being fetched.
    fetch(url(e), {method:'HEAD'}).then(info => {
      const length = info.headers.get('Content-Length');
      if (info.ok && length !== null) {
        e.size = Number(length);
        if (id === generation && $('status').textContent === e.name) showSize();
      }
    }).catch(() => {});
  }
if(isGS){showModel(e,open);return;}if(pano){const f=document.createElement('iframe');f.allowFullscreen=true;f.onload=()=>f.contentWindow.postMessage({type:'pano',url:url(e),name:e.name},location.origin);f.src='/pano.html';p.append(f);return;}if(video.test(e.name)){showVideo(e,p,id);return;}if(img.test(e.name)||audio.test(e.name)){const el=document.createElement(img.test(e.name)?'img':video.test(e.name)?'video':'audio');el.controls=true;el.preload='metadata';el.onerror=()=>{if(id===generation)status('浏览器无法解码该格式或文件已损坏，可下载后转换格式');};el.src=url(e);p.append(el);if(img.test(e.name))el.onload=()=>{if(id===generation){status(`${e.name} · ${el.naturalWidth} × ${el.naturalHeight}`);if(Math.abs(el.naturalWidth/el.naturalHeight-2)<.04)$('pano').textContent='360° 全景（推荐）';}};return;}if(isText){
  const r=await fetch(url(e),{headers:{Range:'bytes=0-2097151'}});
  if(!r.ok)throw Error('HTTP '+r.status);
  const data=await r.text();
  if(id!==generation)return;
  const range = r.headers.get('Content-Range');
  const size = r.status === 206 ? range?.split('/')[1] : r.headers.get('Content-Length');
  if (size != null && /^\d+$/.test(size)) {
    e.size = Number(size);
    showSize();
  }
  showText(e,p,data);
  return;
}p.textContent='该格式暂不支持在线预览，可点击下载。';}catch(err){if(id===generation)status('打开失败：'+err.message);}}
function hideHtmlControl() {
  $('html-control').hidden=true;
  $('html-mode').onchange=null;
  $('html-fullscreen').onclick=null;
  $('html-server').onclick=$('html-stop').onclick=null;
}

function hideMarkdownControl() {
  $('markdown-control').hidden = true;
  $('markdown-render').onchange = null;
  $('markdown-edit').hidden = true;
  $('markdown-edit').disabled = false;
  $('markdown-edit').onclick = null;
}

function showText(file, preview, source) {
  const canRender = markdown.test(file.name);
  const toggle = $('markdown-render');
  const notice = file.size > 2097152 ? '[仅预览前 2 MiB，请下载查看完整文件]' : '';

  const id = generation;
  async function drawText() {
    if(markdownSession)return;
    if (canRender && toggle.checked) {
      try {
        const { renderMarkdown } = await import('./markdown.js');
        if (id !== generation || !toggle.checked || markdownSession) return;
        const article = renderMarkdown(source, url(file));
        if (notice) {
          const footer = document.createElement('p');
          footer.textContent = notice;
          article.append(footer);
        }
        preview.replaceChildren(article);
      } catch (error) {
        if (id !== generation || !toggle.checked || markdownSession) return;
        toggle.checked = false;
        drawText();
        status('Markdown 渲染失败：' + error.message);
      }
    } else {
      const pre = document.createElement('pre');
      pre.textContent = source + (notice ? '\n\n' + notice : '');
      preview.replaceChildren(pre);
    }
    preview.scrollTop = 0;
  }

  if (canRender) {
    $('markdown-control').hidden = false;
    toggle.onchange = drawText;
    const edit=$('markdown-edit');
    edit.hidden=Boolean(file.readOnly);
    edit.onclick=async()=>{
      if(markdownSession || edit.disabled)return;
      edit.disabled=true;
      try {
        const {createMarkdownSession}=await import('./markdown-session.js');
        if(id!==generation)return;
        $('markdown-control').hidden=true;
        edit.hidden=true;
        markdownSession=createMarkdownSession({
          host:preview, file, fileUrl:url(file), notify:status,
          onChange:()=>drawTabs(),
          onSaved:(_content,data)=>{file.size=data.size;},
          onExit:()=>{
            if(!leaveMarkdown())return;
            toggle.checked=true;
            void open(file);
          }
        });
      } catch(error) {
        if(id===generation) {
          $('markdown-control').hidden=false;
          edit.hidden=false;
          edit.disabled=false;
          status('无法打开 Markdown 编辑器：'+error.message);
        }
      }
    };
  }
  drawText();
}

function showVideo(e,p,id){
 const wrap=document.createElement('div');wrap.style.cssText='width:100%;height:100%;display:flex;flex-direction:column;align-items:center;gap:8px;padding:10px';
 const bar=document.createElement('div'), original=document.createElement('button'), compat=document.createElement('button'), info=document.createElement('span'), v=document.createElement('video');
 original.textContent='原始播放';compat.textContent='兼容播放 (FFmpeg)';info.style.marginLeft='10px';bar.append(original,compat,info);v.controls=true;v.preload='metadata';v.style.cssText='min-height:0;flex:1;max-width:100%;width:100%';wrap.append(bar,v);p.append(wrap);
 let epoch=0, mode='native';const query='?path='+encodeURIComponent(e.path);const current=t=>id===generation&&t===epoch;
 async function request(endpoint,method='GET'){const r=await fetch('/api/video/'+endpoint+query,{method});const d=await r.json().catch(()=>({error:'HTTP '+r.status}));if(!r.ok)throw Error(d.error);return d;}
 async function convert(){const t=++epoch;mode='pending';v.pause();v.removeAttribute('src');v.load();compat.disabled=true;info.textContent='正在请求转码…';try{let d=await request('convert','POST');while(current(t)){if(d.state==='ready'){mode='compat';info.textContent='兼容模式 · 已缓存';v.src='/api/video/play'+query;return;}if(d.state==='error')throw Error(d.error);info.textContent='正在 CPU 转码 '+(d.time||'');await new Promise(r=>setTimeout(r,1500));if(!current(t))return;d=await request('status');}}catch(err){if(current(t)){mode='failed';info.textContent=err.message;status('兼容播放失败：'+err.message);}}finally{if(current(t))compat.disabled=false;}}
 function native(){epoch++;mode='native';compat.disabled=false;info.textContent='原始视频';v.src=url(e);}
 v.onerror=()=>{if(id!==generation)return;if(mode==='native')convert();else if(mode==='compat'){info.textContent='转码后仍无法播放';status('请检查浏览器或网络');}};
 original.onclick=native;compat.onclick=convert;native();
}

async function restoreLocation() {
  cancelRoute();
  const epoch=routeEpoch;
  const request=new AbortController();
  routeRequest=request;
  reset({navigation:'none'});
  try {
    const state=readFileLocation(location.href,{allowHidden:true});
    // Shared links must work even when this browser has never shown symlinks.
    if(state.file || state.folder)fileTree.enableLinksForPreview();
    if(state.file)status('正在打开文件链接…');
    const folder=await fileTree.changeFolder(state.folder, {notifyChange:false});
    if(epoch!==routeEpoch || folder===null)return;
    updateFolderDownload();
    if(!state.file) {
      syncLocation('replace');
      return;
    }
    const parent=state.file.split('/').slice(0,-1).join('/');
    const listing=await fileTree.fetchListing(parent,request.signal);
    if(epoch!==routeEpoch)return;
    const file=listing.items.find(entry=>!entry.directory && !entry.unavailable && entry.path===state.file);
    if(!file)throw Error('文件不存在或不可访问：'+state.file);
    // Start the preview and reveal its row without leaving the main layout.
    const opening=open(file,state.pano,{navigation:'none'});
    await Promise.all([opening,fileTree.reveal(file.path)]);
    if(epoch===routeEpoch)syncLocation('replace');
  } catch(error) {
    if(epoch!==routeEpoch || request.signal.aborted)return;
    fileTree.cancelPending();
    reset({navigation:'none'});
    $('preview').textContent='无法打开此文件链接，请从左侧目录重新选择文件。';
    status('打开链接失败：'+error.message);
  } finally {
    if(routeRequest===request)routeRequest=null;
  }
}

window.addEventListener('popstate',event=>{
  if(restoringHistory) {restoringHistory=false;return;}
  if(!leaveMarkdown()) {
    const target=event.state?.rvPosition;
    if(Number.isSafeInteger(target) && target!==historyPosition) {
      restoringHistory=true;
      history.go(historyPosition-target);
    } else {
      history.replaceState({...history.state,rvPosition:historyPosition},'',currentLocation);
    }
    return;
  }
  historyPosition=Number.isSafeInteger(event.state?.rvPosition)?event.state.rvPosition:0;
  currentLocation=location.href;
  void restoreLocation();
});
window.addEventListener('beforeunload',event=>{
  if(!markdownSession || (!markdownSession.isDirty() && !markdownSession.isSaving()))return;
  event.preventDefault();
  event.returnValue='';
});
const initialQuery=new URLSearchParams(location.search);
if(['file','folder','pano'].some(key=>initialQuery.has(key)))void restoreLocation();

