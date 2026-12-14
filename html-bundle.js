// Load only declared report assets through the already authenticated parent.
// Never pass proxy credentials or unrestricted fetch access to the frame.
const MAX_ASSET=32*1024*1024, MAX_TOTAL=128*1024*1024, MAX_FILES=512;
const imageType=/^image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon|vnd.microsoft.icon|svg\+xml)$/i;
const scriptType=/^(?:text|application)\/(?:javascript|ecmascript|x-javascript)$/i;
const fontType=/^(?:font\/[\w.+-]+|application\/(?:font-woff|vnd.ms-fontobject|x-font-ttf))$/i;
const mediaType=/^(?:video|audio)\/[\w.+-]+$/i;
const types={image:imageType,script:scriptType,style:/^text\/css$/i,font:fontType,media:mediaType};

export function reportAssetURL(raw,base,scope) {
  if(typeof raw!=='string'||!raw.trim()||raw.trim().startsWith('#'))return null;
  // Accept only relative resource references, not remote hosts or Viewer API URLs.
  if(/^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(raw.trim()))return null;
  let url;
  try {url=new URL(raw,base);}catch{return null;}
  if(url.origin!==scope.origin||!url.pathname.startsWith(scope.pathname))return null;
  url.search='';url.hash='';
  return url.href;
}

async function readLimited(response,limit,account) {
  if(!response.ok)throw Error('HTTP '+response.status);
  const length=Number(response.headers.get('Content-Length'));
  if(length>limit)throw Error('资源超过大小限制');
  if(!response.body) return new Uint8Array();
  const reader=response.body.getReader();
  let total=0;const chunks=[];
  try {
    while(true){
      const {value,done}=await reader.read();if(done)break;
      total+=value.byteLength;
      if(total>limit)throw Error('资源超过大小限制');
      account(value.byteLength);chunks.push(value);
    }
  }catch(error){await reader.cancel().catch(()=>{});throw error;}
  const bytes=new Uint8Array(total);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  return bytes;
}

function dataURL(bytes,mime) {
  let binary='';
  for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return 'data:'+mime+';base64,'+btoa(binary);
}

function randomNonce() {
  const a=new Uint8Array(18);crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a));
}

function allowedInlineData(raw,kind) {
  if(kind==='style'||!raw?.startsWith('data:'))return false;
  const mime=raw.slice(5).split(/[;,]/,1)[0];
  return Boolean(types[kind]?.test(mime));
}

// Trusted UI-only bridge. It cannot request files or invoke arbitrary parent actions.
const clickBridge=String.raw`document.addEventListener('click',function(e){
  var el=e.target.closest&&e.target.closest('[data-rv-image],[data-rv-anchor]');
  if(!el)return;
  e.preventDefault();
  if(el.dataset.rvImage){parent.postMessage({type:'rv-html-image',id:el.dataset.rvImage},'*');}
  else{var target=document.getElementById(el.dataset.rvAnchor);if(target)target.scrollIntoView();}
},true);`;

export async function bundleReport(documentURL,{interactive=false,signal,server}={}) {
  const url=new URL(documentURL,location.origin),scope=server?.scope??new URL('.',url);
  let total=0,active=0;const queue=[],cache=new Map(),failures=[],images=new Map();
  const account=n=>{total+=n;if(total>MAX_TOTAL)throw Error('报告资源总量超过 128 MiB');};
  async function slot(fn){
    if(active>=6)await new Promise(resolve=>queue.push(resolve));
    active++;
    try {if(signal?.aborted)throw signal.reason;return await fn();}
    finally{active--;queue.shift()?.();}
  }
  async function load(raw,base,kind) {
    if(allowedInlineData(raw,kind))return {data:raw};
    const href=reportAssetURL(raw,base,scope);
    if(!href)throw Error('非报告目录内的相对资源');
    const key=kind+':'+href;
    if(!cache.has(key)){
      if(cache.size>=MAX_FILES)throw Error('资源数量超过限制');
      cache.set(key,slot(async()=>{
        const r=await fetch(href,{credentials:'same-origin',redirect:'error',signal});
        const mime=(r.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
        if(!r.ok)throw Error('HTTP '+r.status);
        if(!types[kind]?.test(mime))throw Error('资源类型不匹配（可能是认证页面）');
        const bytes=await readLimited(r,MAX_ASSET,account);
        return {data:dataURL(bytes,mime),text:kind==='style'||(server&&kind==='script')?new TextDecoder().decode(bytes):null,href};
      }));
    }
    return cache.get(key);
  }
  const safeLoad=async(raw,base,kind)=>{
    if(!raw)return null;
    try{return await load(raw,base,kind);}
    catch(error){
      if(signal?.aborted)throw error;
      failures.push(String(raw).slice(0,150)+': '+error.message);return null;
    }
  };
  async function css(text,base){
    // Common CSS url() references. Unsupported escapes/imports remain disabled
    // by the frame policy, rather than giving CSS arbitrary network access.
    text=text.replace(/@import\s+[^;]+;/gi,'');
    const matches=[...text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi)];
    let last=0;const out=[];
    for(const match of matches){
      const raw=match[1]??match[2]??match[3];
      const kind=/\.(?:woff2?|ttf|otf)(?:[?#]|$)/i.test(raw)||raw.startsWith('data:font/')?'font':'image';
      const asset=await safeLoad(raw,base,kind);
      out.push(text.slice(last,match.index),asset?'url("'+asset.data+'")':'url("")');
      last=match.index+match[0].length;
    }
    out.push(text.slice(last));return out.join('');
  }
  const response=await fetch(url.href,{credentials:'same-origin',redirect:'error',signal});
  if(server&&response.status===410)throw Error('Server 已停止或过期。');
  if(server&&response.headers.get('Access-Control-Allow-Origin')!=='null')throw Error('无法确认报告来源，请检查登录状态。');
  if(!response.ok)throw Error('报告读取失败：HTTP '+response.status+'，请确认已登录 Remote Viewer');
  if(!/^text\/html\b/i.test(response.headers.get('Content-Type')||''))throw Error('报告返回类型不是 HTML，请检查认证或后端版本');
  const source=new TextDecoder().decode(await readLimited(response,MAX_ASSET,account));
  if(source.includes('Remote Viewer 需要访问令牌')&&!/<(?:table|img|canvas)\b/i.test(source))throw Error('认证已失效，请重新登录 Remote Viewer');
  // Template content is inert: scripts, frames and image URLs do not execute
  // or load during parsing. Never insert this fragment in the parent document.
  const template=document.createElement('template');
  template.innerHTML=source;
  const content=template.content;
  for(const el of content.querySelectorAll('base,meta,iframe,frame,object,embed,portal,template'))el.remove();
  for(const el of content.querySelectorAll('*')){
    el.removeAttribute('data-rv-image');el.removeAttribute('data-rv-anchor');
    el.removeAttribute('nonce');el.removeAttribute('srcset');el.removeAttribute('ping');
    el.removeAttribute('target');el.removeAttribute('download');el.removeAttribute('autofocus');
    el.removeAttribute('action');el.removeAttribute('formaction');
    if(!interactive)for(const attr of [...el.attributes])if(/^on/i.test(attr.name))el.removeAttribute(attr.name);
  }
  const tasks=[];
  for(const el of content.querySelectorAll('img,input[type=image],video[poster]')){
    const attr=el.hasAttribute('poster')?'poster':'src';
    const raw=el.getAttribute(attr);
    el.removeAttribute(attr);
    tasks.push((async()=>{
      const a=await safeLoad(raw,url.href,'image');if(!a)return;
      el.setAttribute(attr,a.data);
      if(el.tagName==='IMG'){
        const id=String(images.size+1);images.set(id,{data:a.data,label:el.alt||raw||'图片'});
        el.dataset.rvImage=id;el.style.cursor='zoom-in';el.removeAttribute('loading');
      }
    })());
  }
  for(const el of content.querySelectorAll('audio[src],video[src],video source[src],audio source[src]')){
    const raw=el.getAttribute('src');el.removeAttribute('src');
    tasks.push((async()=>{const a=await safeLoad(raw,url.href,'media');if(a)el.setAttribute('src',a.data);})());
  }
  const inlineStyles=[...content.querySelectorAll('style')];
  for(const el of content.querySelectorAll('link')){
    if(!el.relList.contains('stylesheet')){el.remove();continue;}
    const raw=el.getAttribute('href'),style=document.createElement('style');
    if(el.media)style.media=el.media;
    el.replaceWith(style);
    tasks.push((async()=>{const a=await safeLoad(raw,url.href,'style');if(a)style.textContent=(await css(a.text,a.href)).replace(/<\/style/gi,'<\\/style');})());
  }
  for(const el of inlineStyles){
    const original=el.textContent;
    tasks.push((async()=>{el.textContent=(await css(original,url.href)).replace(/<\/style/gi,'<\\/style');})());
  }
  for(const el of content.querySelectorAll('[style]')){
    const original=el.getAttribute('style');
    // Image-click styling is applied again after loading.
    tasks.push((async()=>{el.setAttribute('style',await css(original,url.href));})());
  }
  for(const el of content.querySelectorAll('script')){
    if(!interactive){el.remove();continue;}
    if(el.type==='module'){
      if(!server){failures.push('ES Module 脚本暂不支持');el.remove();}
      continue;
    }
    if(!el.hasAttribute('src'))continue;
    const raw=el.getAttribute('src');el.removeAttribute('src');
    // Remove integrity and CORS metadata, since the bytes are already fetched
    // from the same authenticated report directory and become a data URL.
    for(const attr of ['integrity','crossorigin','referrerpolicy','async','defer'])el.removeAttribute(attr);
    tasks.push((async()=>{const a=await safeLoad(raw,url.href,'script');if(a)el.src=a.data;else el.remove();})());
  }
  await Promise.all(tasks);
  if(server)await server.prepareModules({content,url,scope,load,failures,dataURL});
  // Embedded previews keep links inert. Only a live server session can
  // follow a relative link, which the parent checks again on click.
  for(const a of content.querySelectorAll('a,area')){
    const href=a.getAttribute('href');a.removeAttribute('href');
    a.removeAttribute('xlink:href');
    const img=a.querySelector('img[data-rv-image]');
    if(server&&href&&!href.startsWith('#')&&reportAssetURL(href,url,scope)){
      a.setAttribute('href',href);
    }else if(img&&!server){a.dataset.rvImage=img.dataset.rvImage;a.style.cursor='zoom-in';}
    else if(href?.startsWith('#')&&href.length>1){
      a.dataset.rvAnchor=href.slice(1);a.style.cursor='pointer';
    }else if(href&&/\.(?:png|jpe?g|gif|webp|avif|bmp|svg|ico)(?:[?#]|$)/i.test(href)){
      const asset=await safeLoad(href,url.href,'image');
      if(asset){const id=String(images.size+1);images.set(id,{data:asset.data,label:href});a.dataset.rvImage=id;a.style.cursor='zoom-in';}
    }
  }
  for(const el of content.querySelectorAll('img[data-rv-image]'))el.style.cursor='zoom-in';
  const nonce=randomNonce();
  const policy=["default-src 'none'","base-uri 'none'","form-action 'none'","connect-src 'none'","frame-src 'none'","object-src 'none'","worker-src 'none'",
    "style-src 'unsafe-inline'","img-src data: blob:","font-src data:","media-src data: blob:",
    interactive?"script-src 'unsafe-inline' data:":"script-src 'nonce-"+nonce+"'"].join('; ');
  const meta=document.createElement('meta');meta.httpEquiv='Content-Security-Policy';meta.content=policy;
  const bridge=document.createElement('script');if(!interactive)bridge.setAttribute('nonce',nonce);bridge.textContent=server?.bridge??clickBridge;
  // Keep all untrusted nodes in the inert template until serialization.
  content.prepend(bridge);
  // Insert the policy before any report markup. The frame has an opaque origin.
  const html='<!doctype html><html><head><meta charset="utf-8">'+meta.outerHTML+'</head><body>' + template.innerHTML + '</body></html>';
  return {html,images,failures};
}
