const pageSize = 200;
const textFile = /\.(txt|md|markdown|json|jsonl|csv|tsv|log|py|js|mjs|cjs|ts|jsx|tsx|html?|css|xml|svg|yaml|yml|toml|ini|cfg|conf|sh|bash|cpp|c|h|hpp|rs|go|java|sql|obj|mtl|ipynb|tex|bib)$/i;
const imageFile = /\.(png|jpe?g|jfif|gif|webp|avif|bmp|ico)$/i;

export const isArchive = name => /\.(zip|tar|tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz)$/i.test(name);

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function button(text, onClick, className) {
  const el = element('button', text, className);
  el.type = 'button';
  el.onclick = onClick;
  return el;
}

function sizeLabel(value) {
  if (!Number.isFinite(value) || value < 0) return '—';
  if (value < 1024) return value + ' B';
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let size = value / 1024, unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return size.toFixed(size < 10 ? 2 : 1) + ' ' + units[unit];
}

// Invalid archive names remain visible as blocked entries at the root, never as folders.
function navigable(name) {
  return typeof name === 'string' && name.length > 0 && !name.includes('\\')
    && !/^[a-z]:/i.test(name) && !name.split('/').some(part => !part || part === '.' || part === '..');
}

export async function showArchive(file, preview, signal) {
  const section = element('section', undefined, 'archive-view');
  section.setAttribute('aria-label', '压缩包预览');
  const toolbar = element('div', undefined, 'archive-toolbar');
  const heading = element('strong', '压缩包');
  const refresh = button('重新读取压缩包', () => { void load(); });
  toolbar.append(heading, refresh);
  const summary = element('p', '', 'archive-summary');
  summary.setAttribute('role', 'status');
  const layout = element('div', undefined, 'archive-layout');
  const browser = element('section', undefined, 'archive-browser');
  const search = element('input', undefined, 'archive-search');
  search.type = 'search';
  search.placeholder = '按包内路径筛选';
  search.setAttribute('aria-label', '筛选压缩包文件');
  const breadcrumbs = element('nav', undefined, 'archive-breadcrumbs');
  breadcrumbs.setAttribute('aria-label', '压缩包目录');
  const count = element('p', '', 'archive-count');
  const list = element('div', undefined, 'archive-list');
  browser.append(search, breadcrumbs, count, list);
  const detail = element('section', undefined, 'archive-detail');
  const detailToolbar = element('div', undefined, 'archive-detail-toolbar');
  const filename = element('strong', '包内预览', 'archive-filename');
  const download = button('下载此文件', () => { void downloadMember(); }, 'archive-download');
  download.hidden = true;
  detailToolbar.append(filename, download);
  const fileInfo = element('p', '', 'archive-file-info');
  const content = element('div', undefined, 'archive-preview');
  content.setAttribute('aria-live', 'polite');
  detail.append(detailToolbar, fileInfo, content);
  layout.append(browser, detail);
  section.append(toolbar, summary, layout);
  preview.replaceChildren(section);

  let data, directories = new Set(), folder = '', selected = null;
  let listingEpoch = 0, memberEpoch = 0, listingRequest, memberRequest, downloadRequest;
  let imageURL = null, downloadEpoch = 0;
  const downloadURLs = new Map();
  const alive = () => !signal?.aborted && section.parentNode === preview;
  const currentMember = id => alive() && id === memberEpoch;
  const limits = () => ({text:2097152, member:33554432, ...data?.limits});
  const memberURL = (entry, mode, downloading = false) => '/api/archive/file?' + new URLSearchParams({
    path:file.path, entry:String(entry.id), revision:data.revision, mode,
    ...(downloading ? {download:'1'} : {})
  });

  function clearMember() {
    memberEpoch++;
    downloadEpoch++;
    memberRequest?.abort();
    downloadRequest?.abort();
    memberRequest = downloadRequest = null;
    content.replaceChildren();
    if (imageURL) { URL.revokeObjectURL(imageURL); imageURL = null; }
  }

  function clearSelection() {
    clearMember();
    selected = null;
    filename.textContent = '包内预览';
    fileInfo.textContent = '';
    download.hidden = true;
    download.textContent = '下载此文件';
    content.append(element('p', '选择包内文件查看内容。', 'archive-message'));
  }

  function cleanup() {
    listingEpoch++;
    listingRequest?.abort();
    clearMember();
    for (const [url, timer] of downloadURLs) { clearTimeout(timer); URL.revokeObjectURL(url); }
    downloadURLs.clear();
  }
  signal?.addEventListener('abort', cleanup, {once:true});
  if (signal?.aborted) { cleanup(); return; }

  async function errorMessage(response) {
    const value = await response.json().catch(() => ({}));
    return value.error || 'HTTP ' + response.status;
  }

  function setFolder(path) {
    folder = path;
    search.value = '';
    clearSelection();
    renderRows();
  }

  function renderBreadcrumbs() {
    breadcrumbs.replaceChildren(button('压缩包根目录', () => setFolder('')));
    let path = '';
    for (const part of folder.split('/').filter(Boolean)) {
      path += (path ? '/' : '') + part;
      const target = path;
      breadcrumbs.append(element('span', '/'), button(part, () => setFolder(target)));
    }
    if (search.value.trim()) breadcrumbs.append(element('span', '· 全包搜索'));
  }

  function visibleRows() {
    const query = search.value.trim().toLocaleLowerCase();
    if (query) {
      return [...directories].filter(name => name.toLocaleLowerCase().includes(query))
        .map(name => ({name, directory:true, id:null, size:null, compressedSize:null, blocked:null}))
        .concat(data.entries.filter(entry => (!entry.directory || entry.blocked) && entry.name.toLocaleLowerCase().includes(query)));
    }
    const prefix = folder ? folder + '/' : '';
    const folders = [...directories].filter(name => name.startsWith(prefix) && !name.slice(prefix.length).includes('/'))
      .map(name => ({name, directory:true, id:null, size:null, compressedSize:null, blocked:null}));
    return folders.concat(data.entries.filter(entry => {
      if (entry.directory && !entry.blocked) return false;
      if (!navigable(entry.name)) return !folder;
      return entry.name.split('/').slice(0, -1).join('/') === folder;
    }));
  }

  function renderRows() {
    if (!data || !alive()) return;
    renderBreadcrumbs();
    const rows = visibleRows().sort((a, b) => Number(b.directory && !b.blocked) - Number(a.directory && !a.blocked)
      || a.name.localeCompare(b.name, undefined, {numeric:true}) || (a.id ?? -1) - (b.id ?? -1));
    count.textContent = rows.length + ' 项' + (search.value.trim() ? '匹配' : '');
    list.replaceChildren();
    if (!rows.length) {
      list.append(element('p', data.entries.length ? (search.value.trim() ? '没有匹配的包内文件。' : '此文件夹为空。') : '压缩包为空。', 'archive-message'));
      return;
    }
    const table = element('table', undefined, 'archive-table');
    const head = table.createTHead().insertRow();
    for (const label of ['名称', '大小', '压缩后']) head.append(element('th', label));
    const body = table.createTBody();
    let shown = 0;
    const more = button('显示更多', appendPage, 'archive-more');
    function appendPage() {
      const end = Math.min(shown + pageSize, rows.length);
      for (; shown < end; shown++) {
        const entry = rows[shown];
        const row = body.insertRow();
        if (entry.id != null) row.dataset.entry = String(entry.id);
        if (selected && selected.id === entry.id) row.classList.add('selected');
        const cell = row.insertCell();
        const label = navigable(entry.name) ? entry.name.split('/').at(-1) : entry.name;
        const open = button(label, () => {
          if (entry.directory && !entry.blocked) setFolder(entry.name);
          else { void selectMember(entry); }
        }, entry.directory && !entry.blocked ? 'archive-folder' : 'archive-file');
        open.title = entry.name;
        if (!entry.directory) open.setAttribute('aria-pressed', String(selected?.id === entry.id));
        cell.append(open);
        if (search.value.trim() && label !== entry.name) cell.append(element('small', entry.name, 'archive-path'));
        if (entry.blocked) cell.append(element('small', '不可预览', 'archive-blocked'));
        row.insertCell().textContent = entry.directory ? '—' : sizeLabel(entry.size);
        row.insertCell().textContent = entry.directory ? '—' : sizeLabel(entry.compressedSize);
      }
      more.hidden = shown >= rows.length;
      more.textContent = '显示更多（还有 ' + (rows.length - shown) + ' 项）';
    }
    list.append(table, more);
    appendPage();
  }

  function updateSelection() {
    for (const row of list.querySelectorAll('tr[data-entry]')) {
      const active = selected && row.dataset.entry === String(selected.id);
      row.classList.toggle('selected', Boolean(active));
      row.querySelector('button')?.setAttribute('aria-pressed', String(Boolean(active)));
    }
  }

  async function selectMember(entry) {
    clearMember();
    selected = entry;
    const id = memberEpoch;
    filename.textContent = entry.name;
    fileInfo.textContent = sizeLabel(entry.size) + (entry.compressedSize != null ? ' · 压缩后 ' + sizeLabel(entry.compressedSize) : '');
    download.hidden = false;
    download.disabled = Boolean(entry.blocked || entry.directory || entry.size > limits().member);
    download.textContent = '下载此文件';
    updateSelection();
    if (entry.blocked) { content.append(element('p', entry.blocked, 'archive-message')); return; }
    if (entry.directory) { content.append(element('p', '请选择文件进行预览。', 'archive-message')); return; }
    const name = entry.name.split('/').at(-1);
    const isText = textFile.test(name) || !name.includes('.');
    const isImage = imageFile.test(name);
    if (!isText && (!isImage || entry.size > limits().member)) {
      const message = entry.size > limits().member
        ? '该文件超过包内读取上限 ' + sizeLabel(limits().member) + '，请下载整个压缩包后查看。'
        : '该格式暂不支持包内预览，可下载此文件后打开。';
      content.append(element('p', message, 'archive-message'));
      return;
    }
    content.append(element('p', '正在读取包内文件…', 'archive-message'));
    const request = new AbortController();
    memberRequest = request;
    try {
      const response = await fetch(memberURL(entry, isText ? 'text' : 'file'), {signal:request.signal});
      if (!response.ok) {
        const error = Error(await errorMessage(response));
        error.reloadArchive = response.status === 409;
        throw error;
      }
      if (isText) {
        const source = await response.text();
        if (!currentMember(id)) return;
        const pre = element('pre', source);
        content.replaceChildren(pre);
        if (response.headers.get('X-Archive-Truncated') === '1') {
          fileInfo.textContent += ' · 仅预览前 ' + sizeLabel(limits().text);
        }
        if (entry.size > limits().member) fileInfo.textContent += ' · 超过成员下载上限，请下载整个压缩包';
      } else {
        const blob = await response.blob();
        if (!currentMember(id)) return;
        imageURL = URL.createObjectURL(blob);
        const image = element('img');
        image.alt = entry.name;
        image.onload = () => {
          if (currentMember(id)) fileInfo.textContent += ' · ' + image.naturalWidth + ' × ' + image.naturalHeight;
        };
        image.onerror = () => {
          if (!currentMember(id)) return;
          content.replaceChildren(element('p', '浏览器无法解码该图片，可下载此文件后查看。', 'archive-message'));
          if (imageURL) { URL.revokeObjectURL(imageURL); imageURL = null; }
        };
        image.src = imageURL;
        content.replaceChildren(image);
      }
    } catch (error) {
      if (!currentMember(id) || request.signal.aborted) return;
      content.replaceChildren(element('p', '包内预览失败：' + error.message, 'archive-message'),
        error.reloadArchive
          ? button('重新加载目录', () => { void load(); }, 'archive-retry')
          : button('重试预览', () => { void selectMember(entry); }, 'archive-retry'));
    } finally {
      if (memberRequest === request) memberRequest = null;
    }
  }

  async function downloadMember() {
    const entry = selected;
    if (!entry || download.disabled || !alive()) return;
    const id = memberEpoch, attempt = ++downloadEpoch;
    const request = new AbortController();
    downloadRequest?.abort();
    downloadRequest = request;
    download.disabled = true;
    download.textContent = '正在准备下载…';
    try {
      const response = await fetch(memberURL(entry, 'file', true), {signal:request.signal});
      if (!response.ok) throw Error(await errorMessage(response));
      const blob = await response.blob();
      if (!currentMember(id) || attempt !== downloadEpoch) return;
      const url = URL.createObjectURL(blob);
      const link = element('a');
      link.href = url;
      link.download = entry.name.split('/').at(-1);
      document.body.append(link);
      link.click();
      link.remove();
      downloadURLs.set(url, setTimeout(() => { URL.revokeObjectURL(url); downloadURLs.delete(url); }, 1000));
    } catch (error) {
      if (currentMember(id) && attempt === downloadEpoch && !request.signal.aborted) fileInfo.textContent = '下载失败：' + error.message;
    } finally {
      if (downloadRequest === request) downloadRequest = null;
      if (currentMember(id) && attempt === downloadEpoch) {
        download.disabled = false;
        download.textContent = '下载此文件';
      }
    }
  }

  async function load() {
    const id = ++listingEpoch;
    listingRequest?.abort();
    const request = new AbortController();
    listingRequest = request;
    data = null;
    clearSelection();
    folder = ''; search.value = ''; search.disabled = true;
    breadcrumbs.replaceChildren(); count.textContent = '';
    summary.textContent = '正在读取压缩包目录…';
    list.replaceChildren();
    try {
      const response = await fetch('/api/archive?' + new URLSearchParams({path:file.path}), {signal:request.signal});
      if (!response.ok) throw Error(await errorMessage(response));
      const result = await response.json();
      if (!alive() || id !== listingEpoch) return;
      if (!Array.isArray(result.entries) || typeof result.revision !== 'string') throw Error('压缩包目录返回了无效数据。');
      data = result;
      heading.textContent = data.format + ' 压缩包';
      summary.textContent = data.entries.length + ' 个包内条目'
        + (data.truncated ? '（目录已截断，请下载完整压缩包查看其余内容）' : '');
      directories = new Set();
      for (const entry of data.entries) {
        if (!navigable(entry.name)) continue;
        const parts = entry.name.split('/');
        const end = entry.directory && !entry.blocked ? parts.length : parts.length - 1;
        for (let i = 1; i <= end; i++) directories.add(parts.slice(0, i).join('/'));
      }
      search.disabled = false;
      renderRows();
    } catch (error) {
      if (!alive() || id !== listingEpoch || request.signal.aborted) return;
      summary.textContent = '压缩包预览失败：' + error.message;
      list.replaceChildren(button('重试读取压缩包', () => { void load(); }, 'archive-retry'));
    } finally {
      if (listingRequest === request) listingRequest = null;
    }
  }

  search.oninput = renderRows;
  await load();
}
