import './markdown-session.css';

const MAX_BYTES = 2 * 1024 * 1024;

// Owns one open document. The editor engine never writes files itself.
export function createMarkdownSession({host, file, fileUrl, notify, onChange, onSaved, onExit}) {
  let disposed = false, ready = false, switching = false, saving = false, reading = false;
  let original = '', draft = '', revision = '', mode = 'source';
  let editor = null, documentBaseline = '', documentSeed = '', modeEpoch = 0;
  let sourceBaseline = '', sourceSeed = '';
  let checkedSource = null, checkedReason = '';
  let engineModule = null, loadRequest = null, lastError = '';
  const endpoint = '/api/markdown?' + new URLSearchParams({path:file.path});
  const shell = document.createElement('section');
  shell.className = 'markdown-session';
  shell.setAttribute('aria-label', 'Markdown 编辑器');
  shell.innerHTML = `
    <div class="markdown-session-bar">
      <div class="markdown-mode" role="group" aria-label="编辑模式">
        <button id="markdown-mode-document" type="button" aria-pressed="false" disabled>文档</button>
        <button id="markdown-mode-source" type="button" aria-pressed="true" disabled>源码</button>
      </div>
      <span id="markdown-save-state" role="status" aria-live="polite">正在读取完整文件…</span>
      <button id="markdown-save" type="button" title="保存到原文件 (Ctrl / ⌘ + S)" disabled>保存</button>
      <button id="markdown-exit" type="button">退出编辑</button>
    </div>
    <p class="markdown-session-hint">输入 / 插入内容 · 选中文字设置格式 · Ctrl / ⌘ + S 保存到原文件</p>
    <div class="markdown-session-message" role="status" hidden></div>
    <div class="markdown-conflict" role="alert" hidden>
      <p>服务器上的文件已被修改，你的编辑仍保留在这里。可先下载草稿，再重新加载最新内容。</p>
      <button id="markdown-export-draft" type="button">下载草稿</button>
      <button id="markdown-reload" type="button">重新加载</button>
    </div>
    <div class="markdown-session-content">
      <p class="markdown-session-loading">正在读取完整文件…</p>
      <div class="markdown-editor-host" hidden></div>
      <textarea class="markdown-source" aria-label="Markdown 源码" spellcheck="false" hidden></textarea>
    </div>`;
  host.classList.add('is-editing-markdown');
  host.replaceChildren(shell);
  const $ = selector => shell.querySelector(selector);
  const documentButton = $('#markdown-mode-document'), sourceButton = $('#markdown-mode-source');
  const saveButton = $('#markdown-save'), exitButton = $('#markdown-exit'), state = $('#markdown-save-state');
  const source = $('.markdown-source'), editorHost = $('.markdown-editor-host');
  const loading = $('.markdown-session-loading'), message = $('.markdown-session-message'), conflict = $('.markdown-conflict');

  function setSource(value) {
    source.value = value;
    sourceBaseline = source.value;
    sourceSeed = value;
  }

  function content() {
    if (!ready) return draft;
    if (mode === 'source') return source.value === sourceBaseline ? sourceSeed : source.value;
    if (!editor) return draft;
    const serialized = editor.getValue();
    // Merely opening the rich editor must not normalize the original file.
    return serialized === documentBaseline ? documentSeed : serialized;
  }

  function isDirty() { return ready && content() !== original; }

  function sourceReason(value) {
    if (!engineModule) return '';
    if (checkedSource === value) return checkedReason;
    const reason = engineModule?.needsSourceMode?.(value);
    checkedSource = value;
    checkedReason = reason ? (typeof reason === 'string' ? reason : '此文件包含文档模式暂不支持的 Markdown 扩展，请使用源码模式完整保留内容。') : '';
    return checkedReason;
  }

  function refresh() {
    if (disposed) return;
    const dirty = isDirty();
    saveButton.disabled = !ready || reading || switching || saving || !dirty;
    exitButton.disabled = saving;
    sourceButton.disabled = !ready || reading || switching;
    documentButton.disabled = !ready || reading || switching || !engineModule || (mode === 'source' && Boolean(sourceReason(source.value)));
    $('#markdown-reload').disabled = saving || reading || switching;
    sourceButton.setAttribute('aria-pressed', String(mode === 'source'));
    documentButton.setAttribute('aria-pressed', String(mode === 'document'));
    state.dataset.state = lastError ? 'error' : dirty ? 'dirty' : 'saved';
    if (saving) state.textContent = '正在保存…';
    else if (reading) state.textContent = '正在读取完整文件…';
    else if (switching) state.textContent = '正在切换编辑模式…';
    else if (lastError) state.textContent = lastError;
    else if (ready) state.textContent = dirty ? '未保存' : '已保存';
    onChange?.(dirty);
  }

  function showMessage(text) {
    message.textContent = text;
    message.hidden = !text;
  }

  async function releaseEditor() {
    const previous = editor;
    editor = null;
    if (previous) await previous.destroy();
    editorHost.replaceChildren();
  }

  async function setMode(next, {focus = true} = {}) {
    if (!ready || reading || switching || (mode === next && (next === 'source' || editor))) return;
    const value = content();
    if (next === 'document') {
      const reason = sourceReason(value);
      if (reason) { showMessage(reason); refresh(); return; }
    }
    const epoch = ++modeEpoch;
    draft = value;
    switching = true;
    source.readOnly = true;
    editorHost.inert = true;
    refresh();
    try {
      await releaseEditor();
      if (disposed || epoch !== modeEpoch) return;
      mode = next;
      setSource(draft);
      source.hidden = next !== 'source';
      editorHost.hidden = next !== 'document';
      if (next === 'document') {
        loading.hidden = false;
        loading.textContent = '正在准备文档编辑器…';
        const candidate = await engineModule.createMarkdownEditor(editorHost, {
          value:draft, fileUrl,
          onChange() { if (!disposed && !switching && epoch === modeEpoch) { lastError = ''; refresh(); } }
        });
        if (disposed || epoch !== modeEpoch) { await candidate.destroy(); return; }
        editor = candidate;
        documentBaseline = editor.getValue();
        documentSeed = draft;
        showMessage('');
      } else {
        showMessage(sourceReason(draft));
      }
    } catch (error) {
      if (disposed || epoch !== modeEpoch) return;
      await releaseEditor().catch(() => {});
      mode = 'source';
      setSource(draft);
      source.hidden = false;
      editorHost.hidden = true;
      showMessage('文档编辑器暂时无法加载，可以继续编辑源码：' + error.message);
    } finally {
      if (!disposed && epoch === modeEpoch) {
        switching = false;
        source.readOnly = reading;
        editorHost.inert = reading;
        loading.hidden = true;
        refresh();
        if (focus && !reading) {
          if (mode === 'source') source.focus();
          else editor?.focus();
        }
      }
    }
  }

  async function load() {
    if (reading || switching || saving) return;
    reading = true;
    source.readOnly = true;
    editorHost.inert = true;
    const request = new AbortController();
    loadRequest?.abort();
    loadRequest = request;
    loading.hidden = false;
    loading.textContent = '正在读取完整文件…';
    refresh();
    try {
      const response = await fetch(endpoint, {cache:'no-store', signal:request.signal});
      const data = await response.json();
      if (!response.ok) throw Error(data.error || '读取失败：HTTP ' + response.status);
      if (typeof data.content !== 'string' || typeof data.revision !== 'string') throw Error('服务器返回了无效的 Markdown 文件');
      if (disposed || request !== loadRequest) return;
      await releaseEditor();
      if (disposed || request !== loadRequest) return;
      original = draft = data.content;
      revision = data.revision;
      file.size = data.size;
      mode = 'source';
      setSource(draft);
      ready = true;
      lastError = '';
      conflict.hidden = true;
      source.hidden = true;
      editorHost.hidden = true;
      loading.textContent = '正在准备编辑器…';
      refresh();
      try { engineModule ||= await import('./markdown-editor.js'); }
      catch (error) {
        if (disposed || request !== loadRequest) return;
        source.hidden = false;
        showMessage('文档编辑器暂时无法加载，可以继续编辑源码：' + error.message);
        refresh();
        return;
      }
      if (disposed || request !== loadRequest) return;
      reading = false;
      const reason = sourceReason(content());
      if (reason) { source.hidden = false; showMessage(reason); refresh(); source.focus(); }
      else await setMode('document');
    } catch (error) {
      if (disposed || request.signal.aborted) return;
      loading.hidden = true;
      lastError = '无法打开编辑';
      state.textContent = lastError;
      showMessage(error.message);
      notify('Markdown 编辑：' + error.message);
      refresh();
    } finally {
      if (!disposed && request === loadRequest) {
        reading = false;
        source.readOnly = false;
        editorHost.inert = false;
        loading.hidden = true;
        refresh();
        if (ready && mode === 'document') editor?.focus();
      }
    }
  }

  async function save() {
    if (!ready || reading || switching || saving) return false;
    const value = content();
    if (value === original) { lastError = ''; refresh(); return true; }
    if (new TextEncoder().encode(value).byteLength > MAX_BYTES) {
      lastError = '内容超过 2 MiB，未保存';
      showMessage('编辑内容超过 2 MiB，请缩减内容后保存。当前草稿仍保留在编辑器内。');
      refresh();
      return false;
    }
    saving = true;
    lastError = '';
    refresh();
    try {
      const response = await fetch(endpoint, {
        method:'PUT',
        headers:{'Content-Type':'application/json', 'X-Remote-Viewer':'markdown-editor'},
        body:JSON.stringify({content:value, revision}),
        signal:AbortSignal.timeout(30000)
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409) conflict.hidden = false;
        throw Error(data.error || '保存失败：HTTP ' + response.status);
      }
      if (typeof data.revision !== 'string') throw Error('服务器未返回保存结果，请保留草稿后重试');
      original = value;
      revision = data.revision;
      file.size = data.size;
      conflict.hidden = true;
      showMessage(mode === 'source' ? sourceReason(content()) : '');
      onSaved?.(value, data);
      notify('已保存：' + file.path);
      return true;
    } catch (error) {
      if (!disposed) {
        lastError = '保存失败 · 草稿已保留';
        showMessage(error.message);
        notify('保存失败：' + error.message);
      }
      return false;
    } finally {
      saving = false;
      refresh();
    }
  }

  function canLeave() {
    if (saving) { notify('正在保存 Markdown，请稍候再切换文件。'); return false; }
    return !isDirty() || window.confirm('“' + file.name + '”有未保存的修改。放弃修改并离开编辑？');
  }

  function exportDraft() {
    const blob = new Blob([content()], {type:'text/markdown;charset=utf-8'});
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = href;
    link.download = file.name.replace(/\.(md|markdown)$/i, '.draft.$1');
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  }

  source.addEventListener('input', () => {
    lastError = '';
    showMessage(sourceReason(source.value));
    refresh();
  });
  source.addEventListener('keydown', event => {
    if (source.readOnly || reading || switching) return;
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    source.setRangeText('  ', source.selectionStart, source.selectionEnd, 'end');
    source.dispatchEvent(new Event('input'));
  });
  function shortcut(event) {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      event.stopPropagation();
      void save();
    }
  }
  document.addEventListener('keydown', shortcut, true);
  saveButton.onclick = () => { void save(); };
  exitButton.onclick = () => onExit();
  sourceButton.onclick = () => { void setMode('source'); };
  documentButton.onclick = () => { void setMode('document'); };
  $('#markdown-export-draft').onclick = exportDraft;
  $('#markdown-reload').onclick = () => {
    if (saving || !window.confirm('重新加载会放弃当前草稿，读取服务器上的最新文件。继续？')) return;
    void load();
  };
  void load();
  return {
    path:file.path,
    isDirty,
    isSaving:() => saving,
    canLeave,
    focus() { if (mode === 'source') source.focus(); else editor?.focus(); },
    destroy() {
      if (disposed) return;
      disposed = true;
      ++modeEpoch;
      loadRequest?.abort();
      document.removeEventListener('keydown', shortcut, true);
      return releaseEditor().catch(() => {});
    }
  };
}
