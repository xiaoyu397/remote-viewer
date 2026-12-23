const pageSize = 200;

export function createFileTree({ root, search, refresh, collapse, openFolder, folderLocation, showHidden, showLinks, notify, openFile, fileIcon, fileHref, copyLink, onWorkspaceChange }) {
  const cache = new Map();
  const requests = new Map();
  const expanded = new Set();
  const limits = new Map();
  let selected = null;
  let selectedRow = null;
  let workspace = '', serverRoot = '';
  let folderGeneration=0, revealGeneration=0;
  let hiddenAllowed=null;
  // Symlinks are a display filter; the server still validates every real path.
  showHidden.checked=false;
  showLinks.checked=true;
  for(const control of [showHidden,showLinks]) {
    try {
      const saved=localStorage.getItem('rv-'+control.id);
      if(saved!==null)control.checked=saved==='1';
    }catch{}
  }
  const queryOptions=()=>({hidden:showHidden.checked?'1':'0',links:showLinks.checked?'1':'0'});
  function visibilityChanged() {
    if(showHidden.checked && hiddenAllowed===false) {
      showHidden.checked=false;
      notify('显示隐藏文件需要在服务器启动时添加 --allow-hidden');
    }
    for(const control of [showHidden,showLinks]) {
      try {localStorage.setItem('rv-'+control.id,control.checked?'1':'0');}catch{}
    }
    folderGeneration++; revealGeneration++; cache.clear(); requests.clear(); expanded.clear(); limits.clear(); redraw();
  }
  showHidden.onchange=showLinks.onchange=visibilityChanged;
  function enableLinksForPreview() {
    if(showLinks.checked)return;
    showLinks.checked=true;
    visibilityChanged();
  }
  const menu=document.createElement('div');
  menu.className='file-context-menu'; menu.hidden=true; menu.setAttribute('role','menu'); document.body.append(menu);
  const closeMenu=()=>{menu.hidden=true;};
  document.addEventListener('pointerdown',e=>{if(!menu.contains(e.target))closeMenu();});
  document.addEventListener('keydown',e=>{if(e.key==='Escape')closeMenu();});
  window.addEventListener('resize',closeMenu); root.addEventListener('scroll',closeMenu);
  window.addEventListener('blur',closeMenu);
  async function copyPath(value) {
    if (navigator.clipboard && window.isSecureContext) {
      try {await navigator.clipboard.writeText(value); notify('已复制：'+value); return;} catch {}
    }
    const field=document.createElement('textarea'); field.value=value; field.style.cssText='position:fixed;left:0;top:0;opacity:0'; document.body.append(field); field.select();
    let copied=false; try {copied=document.execCommand('copy');} catch {} finally {field.remove();}
    if(copied) notify('已复制：'+value); else window.prompt('请手动复制路径',value);
  }
  function relativePath(path) {return workspace ? (path===workspace ? '.' : path.slice(workspace.length+1)) : (path || '.');}
  function absolutePath(path) {return path ? serverRoot + (serverRoot.endsWith('/') ? '' : '/') + path : serverRoot;}
  function download(entry) {
    if (!entry.path || entry.unavailable) return;
    const link=document.createElement('a');
    link.href='/api/download?'+new URLSearchParams({path:entry.path,...queryOptions()});
    link.download=entry.path.split('/').at(-1)+(entry.directory?'.zip':'');
    link.click();
    notify('已请求下载 · '+link.download);
  }
  function context(event,entry) {
    event.preventDefault(); event.stopPropagation(); menu.replaceChildren();
    const action=(label,fn)=>{const b=document.createElement('button'); b.type='button'; b.textContent=label; b.setAttribute('role','menuitem'); b.onclick=()=>{closeMenu();fn();}; menu.append(b);};
    action('Copy Path / 复制绝对路径',()=>copyPath(absolutePath(entry.path)));
    action('Copy Relative Path / 复制相对路径',()=>copyPath(relativePath(entry.path)));
    if(entry.unavailable) {/* only copy paths */}
    else if(entry.directory) action('Open Folder / 打开文件夹',()=>openWorkspace(entry.path));
    else action('Copy Preview Link / 复制预览链接',()=>copyLink(entry,workspace));
    if(entry.path && !entry.unavailable)
      action(entry.directory?'下载文件夹（ZIP）':'下载文件',()=>download(entry));
    menu.hidden=false; menu.style.left=Math.max(0,Math.min(event.clientX,innerWidth-menu.offsetWidth))+'px'; menu.style.top=Math.max(0,Math.min(event.clientY,innerHeight-menu.offsetHeight))+'px'; menu.firstElementChild.focus();
  }
  function updateFolderLabel(){const value=absolutePath(workspace);folderLocation.textContent=value;folderLocation.title=value;}
  async function changeFolder(path, {notifyChange=true}={}) {
    const id=++folderGeneration;
    revealGeneration++;
    let data;
    try {data=await fetchListing(path);}
    catch(error){if(id!==folderGeneration)return null;throw error;}
    if(id!==folderGeneration)return null;
    workspace=data.path; serverRoot=data.root; expanded.clear(); limits.clear(); cache.set(workspace,data.items); search.value=''; updateFolderLabel(); redraw();
    if(notifyChange){notify('已打开文件夹：'+data.absolutePath);onWorkspaceChange(workspace);}
    return workspace;
  }
  async function openWorkspace(path) {
    try {await changeFolder(path);}
    catch(error){notify('打开文件夹失败：'+error.message);}
  }
  const picker=document.createElement('dialog'); picker.className='folder-picker'; picker.innerHTML='<h2>Open Folder</h2><p>选择服务器上的文件夹（限启动时指定的根目录）</p><form><input aria-label="文件夹路径" placeholder="绝对路径或相对于服务器根目录的路径"><button type="submit">打开</button></form><div class="folder-choices"></div><p role="status"></p><button type="button" class="close-picker">取消</button>'; document.body.append(picker);
  const field=picker.querySelector('input'), choices=picker.querySelector('.folder-choices'), feedback=picker.querySelector('[role=status]');
  let pickerEpoch=0;
  async function browse(path){const id=++pickerEpoch;feedback.textContent='正在加载…';choices.replaceChildren();try{const data=await fetchListing(path);if(id!==pickerEpoch||!picker.open)return;field.value=data.absolutePath;feedback.textContent='';const add=(label,p)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=()=>browse(p);choices.append(b);};if(data.path)add('..',data.path.split('/').slice(0,-1).join('/'));for(const item of data.items.filter(e=>e.directory&&!e.unavailable))add(item.name,item.path);}catch(e){if(id===pickerEpoch)feedback.textContent=e.message;}}
  openFolder.onclick=()=>{picker.showModal();browse(workspace);};
  picker.querySelector('.close-picker').onclick=()=>picker.close();
  picker.querySelector('form').onsubmit=async e=>{e.preventDefault();const id=++pickerEpoch;try{const data=await fetchListing(field.value);if(id!==pickerEpoch||!picker.open)return;picker.close();await openWorkspace(data.path);}catch(error){if(id===pickerEpoch)feedback.textContent=error.message;}};
  picker.addEventListener('close',()=>pickerEpoch++);
  folderLocation.oncontextmenu=e=>context(e,{path:workspace,directory:true});

  async function fetchListing(path, signal) {
    const response=await fetch('/api/list?'+new URLSearchParams({path,sizes:'0',...queryOptions()}), {signal});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(data.error||'HTTP '+response.status);
    if(typeof data.allowHidden==='boolean')hiddenAllowed=data.allowHidden;
    if(hiddenAllowed===false && showHidden.checked){showHidden.checked=false;try{localStorage.removeItem('rv-'+showHidden.id);}catch{} notify('显示隐藏文件需要 --allow-hidden');}
    return data;
  }

  function list(path) {
    if (requests.has(path)) return requests.get(path);
    const request = fetchListing(path).then(data => {
      const {items,root:base}=data; serverRoot=base; updateFolderLabel();
      if (requests.get(path) === request) cache.set(path, items);
      return items;
    }).finally(() => {
      if (requests.get(path) === request) requests.delete(path);
    });
    requests.set(path, request);
    return request;
  }

  function openDirectory(path, container, depth) {
    if (cache.has(path)) return render(path, container, depth);
    const loading = document.createElement('div');
    loading.textContent = '正在加载…';
    container.replaceChildren(loading);
    list(path).then(() => {
      if (loading.isConnected) render(path, container, depth);
    }).catch(error => {
      if (!loading.isConnected) return;
      const retry = document.createElement('button');
      retry.textContent = '加载失败，点击重试 · ' + error.message;
      retry.onclick = () => openDirectory(path, container, depth);
      container.replaceChildren(retry);
    });
  }

  function render(path, container, depth) {
    const query = search.value.toLowerCase();
    const entries = cache.get(path);
    const rows = query ? entries.filter(e => e.directory || e.name.toLowerCase().includes(query)) : entries;
    container.replaceChildren();
    if (!rows.length) {
      container.textContent = entries.length ? '没有匹配的文件' : '空文件夹';
      return;
    }
    let count = 0;
    function appendRows(limit) {
      const fragment = document.createDocumentFragment();
      const folders = [];
      while (count < Math.min(limit, rows.length)) {
        const entry = rows[count++];
        const row = document.createElement(entry.directory || entry.unavailable ? 'button' : 'a');
        row.style.setProperty('--indent', (4 + depth * 16) + 'px');
        row.title = entry.path;
        row.oncontextmenu=event=>context(event,entry);
        const line=document.createElement('div');
        line.className='tree-line';
        line.append(row);
        fragment.append(line);
        if(entry.symlink)row.dataset.symlink='true';
        if(entry.unavailable) {
          row.disabled=true; row.textContent=entry.name+'（不可访问）'; continue;
        }
        const save=document.createElement('button');
        save.type='button';
        save.className='tree-download';
        const label=(entry.directory?'下载文件夹（ZIP）':'下载文件')+' · '+entry.name;
        save.setAttribute('aria-label',label);
        const icon=document.createElement('span');
        icon.className='icon download-icon';
        icon.title=label;
        save.append(icon);
        save.onclick=()=>download(entry);
        line.append(save);
        if (!entry.directory) {
          row.href = fileHref(entry,workspace);
          row.dataset.kind = fileIcon(entry.name);
          row.textContent = entry.name;
          if (entry.path === selected) {
            row.classList.add('selected');
            selectedRow = row;
          }
          row.onclick = event => {
            if(event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)return;
            event.preventDefault();
            openFile(entry);
          };
          continue;
        }

        const children = document.createElement('div');
        fragment.append(children);
        row.textContent = entry.name;
        function setExpanded(isOpen) {
          row.setAttribute('aria-expanded', String(isOpen));
          children.hidden = !isOpen;
        }
        setExpanded(expanded.has(entry.path));
        if (expanded.has(entry.path)) folders.push([entry.path, children]);
        row.onclick = event => {
          if (event.detail > 1) return;
          revealGeneration++;
          const isOpen = !expanded.has(entry.path);
          setExpanded(isOpen);
          if (isOpen) {
            expanded.add(entry.path);
            openDirectory(entry.path, children, depth + 1);
          } else {
            expanded.delete(entry.path);
            children.replaceChildren();
          }
        };
      }
      if (count < rows.length) {
        const more = document.createElement('button');
        more.textContent = '显示更多（还有 ' + (rows.length - count) + ' 项）';
        more.onclick = () => {
          revealGeneration++;
          more.remove();
          limits.set(path, count + pageSize);
          appendRows(count + pageSize);
        };
        fragment.append(more);
      }
      container.append(fragment);
      for (const [folder, children] of folders) openDirectory(folder, children, depth + 1);
    }
    appendRows(limits.get(path) || pageSize);
  }

  // Each root render gets its own target so late responses cannot repaint an old tree.
  function redraw() {
    const contents = document.createElement('div');
    root.replaceChildren(contents);
    selectedRow = null;
    openDirectory(workspace, contents, 0);
  }
  search.oninput = () => { revealGeneration++; limits.clear(); redraw(); };
  collapse.onclick = () => { revealGeneration++; expanded.clear(); limits.clear(); redraw(); };
  refresh.onclick = () => { revealGeneration++; cache.clear(); requests.clear(); redraw(); };
  redraw();

  function select(path) {
    revealGeneration++;
    selectedRow?.classList.remove('selected');
    selected = path;
    selectedRow = path == null ? null : root.querySelector('a[title=' + CSS.escape(path) + ']');
    selectedRow?.classList.add('selected');
  }

  function cancelPending() {
    folderGeneration++;
    revealGeneration++;
  }

  async function reveal(path) {
    select(path);
    const id=revealGeneration, folderId=folderGeneration, base=workspace;
    if(typeof path!=='string' || !path || path===base || (base && !path.startsWith(base+'/')))return false;
    const current=()=>id===revealGeneration && folderId===folderGeneration && base===workspace;
    const parts=(base ? path.slice(base.length+1) : path).split('/');
    const ancestors=[], pages=[];
    let directory=base;
    // Fetch ancestors first and only reveal once the entire selection is current.
    for(let depth=0;depth<parts.length;depth++) {
      let entries;
      try {entries=cache.get(directory) ?? await list(directory);}
      catch(error){if(!current())return false;throw error;}
      if(!current())return false;
      const target=directory ? directory+'/'+parts[depth] : parts[depth];
      const index=entries.findIndex(entry=>entry.path===target);
      if(index<0 || entries[index].unavailable || entries[index].directory!==(depth<parts.length-1))throw Error('文件不存在或不可访问：'+path);
      pages.push([directory,Math.max(limits.get(directory)||pageSize,Math.ceil((index+1)/pageSize)*pageSize)]);
      if(depth<parts.length-1){ancestors.push(target);directory=target;}
    }
    if(!current())return false;
    search.value='';
    for(const path of ancestors)expanded.add(path);
    for(const [path,limit] of pages)limits.set(path,limit);
    redraw();
    selectedRow?.scrollIntoView({block:'nearest',inline:'nearest'});
    return true;
  }

  return {select, download, getWorkspace:()=>workspace, changeFolder, reveal, cancelPending, fetchListing, enableLinksForPreview};
}

