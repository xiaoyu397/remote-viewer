import {readCameras} from './camera-view.js';

const limit = 2 * 1024 * 1024;
const files = ['supervision/cameras.json', 'holdout/cameras.json', 'cameras.json'];

async function loadNearby(path, file) {
  const dir = path.slice(0, path.lastIndexOf('/') + 1);
  const url = '/model/' + (dir + file).split('/').map(encodeURIComponent).join('/');
  const response = await fetch(url, {cache:'no-store', headers:{Range:'bytes=0-' + limit}});
  if (response.status === 404) return null;
  if (!response.ok) throw Error('读取失败 HTTP ' + response.status);
  if (Number(response.headers.get('Content-Length')) > limit) throw Error('相机文件超过 2 MiB');
  return readCameras(await response.json());
}

export function cameraControls(path, onChange) {
  const el = id => document.getElementById(id);
  const select = el('frame'), message = el('camera-message'), input = el('camera-file');
  let frames = new Map();
  select.onchange = () => onChange(frames.get(select.value));

  async function load(file) {
    el('load-cameras').disabled = el('import-cameras').disabled = true;
    message.textContent = '正在读取相机…';
    try {
      const errors = [];
      let next;
      if (file) {
        if (file.size > limit) throw Error('相机文件超过 2 MiB');
        next = readCameras(JSON.parse(await file.text()));
      } else {
        next = new Map();
        const results = await Promise.allSettled(files.map(name => loadNearby(path,name)));
        for (const [i, result] of results.entries()) {
          if (result.status === 'rejected') {
            errors.push(files[i] + '：' + result.reason.message);
            continue;
          }
          for (const [id, camera] of result.value ?? []) {
            if (!next.has(id)) next.set(id, camera);
          }
        }
      }
      if (!next.size) throw Error(errors.join(' · ') || '同目录、supervision 和 holdout 下未找到 cameras.json，可导入本地 JSON');
      const keys = [...next.keys()].sort((a,b) => a.localeCompare(b,'en',{numeric:true}));
      const active = next.has(select.value) ? select.value : keys[0];
      frames = next;
      select.replaceChildren(new Option('自由视角',''), ...keys.map(id => new Option('帧 ' + id, id)));
      select.value = active;
      select.hidden = false;
      select.onchange();
      message.textContent = errors.join(' · ');
    } catch (error) {
      message.textContent = error.message;
    } finally {
      el('load-cameras').disabled = el('import-cameras').disabled = false;
    }
  }
  el('load-cameras').onclick = () => load();
  el('import-cameras').onclick = () => input.click();
  input.onchange = () => {
    const file = input.files[0];
    if (file) void load(file);
    input.value = '';
  };
}
