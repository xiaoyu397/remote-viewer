export function showHTML(file, preview, signal, rawURL) {
  const section = document.createElement('section');
  section.style.cssText = 'width:100%;height:100%;min-height:0;display:flex;flex-direction:column;align-items:stretch;gap:8px;padding:8px;box-sizing:border-box';
  const toolbar = document.createElement('div');
  toolbar.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap';
  const message = document.createElement('span');
  message.setAttribute('role','status');
  const body = document.createElement('div');
  body.style.cssText = 'flex:1;min-height:0;overflow:auto;position:relative';
  let epoch = 0;
  const button = (label, callback) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.onclick = callback; toolbar.append(b); return b;
  };
  button('页面预览', () => render(false));
  button('源码', () => void source());
  button('启用脚本（可信文件）', () => {
    if (window.confirm('仅对可信的自包含 HTML 启用脚本。脚本仍无法访问主程序或服务器 API，但可能导航自己的预览窗口。继续？')) render(true);
  });
  toolbar.append(message); section.append(toolbar, body); preview.replaceChildren(section);
  function render(scripts) {
    ++epoch;
    const frame = document.createElement('iframe');
    frame.title = 'HTML 沙箱预览';
    frame.setAttribute('sandbox', scripts ? 'allow-scripts' : '');
    frame.referrerPolicy = 'no-referrer';
    frame.style.cssText = 'width:100%;height:100%;min-height:200px;border:0;background:white';
    frame.src = '/api/html-preview?' + new URLSearchParams({path:file.path,scripts:scripts?'1':'0'});
    body.replaceChildren(frame);
    message.textContent = scripts ? '隔离脚本模式 · 外部资源禁用' : '静态沙箱 · 脚本及外部资源禁用';
  }
  async function source() {
    const id = ++epoch;
    body.replaceChildren();
    message.textContent = '正在读取源码…';
    try {
      const response = await fetch(rawURL,{headers:{Range:'bytes=0-2097151'},signal});
      if (!response.ok) throw Error('HTTP '+response.status);
      const data = await response.text();
      if(signal.aborted || epoch !== id) return;
      const pre = document.createElement('pre');
      pre.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;text-align:left;margin:0';
      pre.textContent = data;
      body.replaceChildren(pre);
      const total = Number(response.headers.get('Content-Range')?.split('/')[1] || response.headers.get('Content-Length'));
      message.textContent = total > 2097152 ? '源码 · 仅显示前 2 MiB' : 'HTML 源码';
    } catch(error) {
      if (!signal.aborted && epoch === id) message.textContent = '源码读取失败：'+error.message;
    }
  }
  render(false);
}
