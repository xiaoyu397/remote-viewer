function checkPath(path, label, allowHidden) {
  if (path && (path.includes('\0') || path.split('/').some(part => !part || part==='.' || part==='..' || (!allowHidden && part.startsWith('.'))))) {
    throw Error(label + '必须是服务器根目录内的可见相对路径');
  }
  return path;
}

export function readFileLocation(href, {allowHidden=false}={}) {
  const query = new URL(href).searchParams;
  // URLSearchParams decodes once; a literal "%2F" in a filename stays literal.
  const file = checkPath(query.get('file') || '', '文件路径',allowHidden) || null;
  const folder = checkPath(query.get('folder') || '', '工作区路径',allowHidden);
  return {file, folder, pano: Boolean(file && query.get('pano') === '1')};
}

export function filePreviewURL(href, {file = null, folder = '', pano = false} = {}) {
  const link = new URL(href);
  for (const [key, value] of Object.entries({file, folder, pano: file && pano ? '1' : ''})) {
    if (value) link.searchParams.set(key, value);
    else link.searchParams.delete(key);
  }
  link.hash = '';
  return link.href;
}

export async function copyPreviewLink(value, notify) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      notify('已复制预览链接');
      return;
    } catch { /* Fall back for browsers without clipboard permission. */ }
  }
  const field = document.createElement('textarea');
  field.value = value;
  field.style.cssText = 'position:fixed;left:0;top:0;opacity:0';
  document.body.append(field);
  field.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch {} finally { field.remove(); }
  if (copied) notify('已复制预览链接');
  else window.prompt('请复制预览链接', value);
}
