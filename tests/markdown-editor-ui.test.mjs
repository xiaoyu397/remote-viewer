// Build first: npm run build && node --test tests/markdown-editor-ui.test.mjs
// Set RV_TEST_BUNDLE to an extracted portable release to check that package too.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';

const project = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const specialName = 'docs/中文 + # ? & % %2F.md';
const untouched = '# 原格式\r\n\r\n保留**写法**  \r\n下一行\r\n\r\n-   item\r\n';
const complex = '---\ntitle: 保留元数据\ntags: [Markdown, HTML]\n---\n\n<!-- 保留注释 -->\n<div align="center">原始 HTML</div>\n\n# 源码文档\n';
const fixtures = new Map([
  ['document.md', '# 编辑文档\n\n普通段落。\n\n- [ ] 待办事项\n\n| 项目 | 状态 |\n| --- | --- |\n| 编辑器 | 测试中 |\n'],
  ['commands.md', '# 格式操作\n\n起始段落。\n'],
  ['untouched.md', untouched],
  ['complex.markdown', complex],
  ['dirty.md', '# 导航文档\n\n尚未修改。\n'],
  ['conflict.md', '# 冲突文档\n\n服务器原文。\n'],
  ['failure.md', '# 网络失败文档\n\n服务器原文。\n'],
  ['inflight.md', '# 保存中文档\n\n服务器原文。\n'],
  ['normal.txt', 'Ordinary file preview'],
  ['oversize.md', '# 大文件\n\n' + 'x'.repeat(2 * 1024 * 1024)],
  [specialName, '# 本地图片\n\n![本地图](../images/pixel.png)\n\n保留相对路径。\n'],
  ['images/pixel.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=', 'base64')],
]);

async function browserExecutable() {
  if (process.env.RV_TEST_CHROMIUM) return process.env.RV_TEST_CHROMIUM;
  for (const executable of ['/usr/bin/google-chrome', '/usr/bin/chromium']) {
    try { await fs.access(executable); return executable; } catch {}
  }
  throw Error('Chromium is required; set RV_TEST_CHROMIUM to its executable path');
}

async function freePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function stopService(service) {
  if (!service || service.exitCode !== null || service.signalCode !== null) return;
  const closed = once(service, 'close');
  service.kill('SIGTERM');
  const deadline = setTimeout(() => service.kill('SIGKILL'), 5000);
  try { await closed; } finally { clearTimeout(deadline); }
}

test('Markdown editing persists documents without losing unsaved or external changes', {timeout:180000}, async t => {
  const bundle = process.env.RV_TEST_BUNDLE ? path.resolve(process.env.RV_TEST_BUNDLE) : project;
  await fs.access(path.join(bundle, 'dist', 'index.html')).catch(() => {
    throw Error('Build the frontend with npm run build before running this test');
  });
  // Keep test data outside the repository and within the same writable workspace.
  const temporary = await fs.mkdtemp(path.join(path.dirname(project), 'rv-markdown-ui-'));
  const root = path.join(temporary, 'documents');
  let service, browser;
  let serviceLogs = '';
  t.after(async () => {
    await browser?.close();
    await stopService(service);
    await fs.rm(temporary, {recursive:true, force:true});
  });
  await fs.mkdir(root, {recursive:true});
  for (const [name, content] of fixtures) {
    const target = path.join(root, name);
    await fs.mkdir(path.dirname(target), {recursive:true});
    await fs.writeFile(target, content);
  }
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  service = spawn(process.execPath, [path.join(bundle, 'server.mjs'), '--root', root, '--host', '127.0.0.1', '--port', String(port), '--no-server-gpu'], {
    cwd:temporary, env:{...process.env, RV_UPDATE_TOKEN:''}, stdio:['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [service.stdout, service.stderr]) stream.on('data', value => {
    serviceLogs = (serviceLogs + value.toString()).slice(-16384);
  });
  let startError;
  service.once('error', error => { startError = error; });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (startError || service.exitCode !== null) break;
    try {
      const response = await fetch(origin + '/api/list', {signal:AbortSignal.timeout(500)});
      if (response.ok) { ready = true; break; }
    } catch {}
    await delay(100);
  }
  assert.ok(ready, 'Viewer failed to start: ' + (startError?.message || '') + '\n' + serviceLogs);
  browser = await chromium.launch({executablePath:await browserExecutable(), headless:true, args:['--no-sandbox']});

  const fileURL = name => origin + '/?' + new URLSearchParams({file:name});
  const read = name => fs.readFile(path.join(root, name), 'utf8');
  const fileRow = (page, name) => page.locator('#files a').filter({hasText:name.split('/').at(-1)});
  async function withPage(run) {
    const context = await browser.newContext({viewport:{width:1360, height:900}, acceptDownloads:true});
    context.setDefaultTimeout(10000);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await run(page);
      assert.deepEqual(errors, [], 'Editing must not cause uncaught browser errors');
    } catch (error) {
      error.message += '\nURL: ' + page.url() + '\nStatus: ' + await page.locator('#status').textContent().catch(() => '') + '\nService: ' + serviceLogs;
      throw error;
    } finally { await context.close(); }
  }
  async function expectShell(page, name) {
    assert.equal(await page.locator('#sidebar').isVisible(), true, 'The file explorer stays visible while editing');
    assert.equal(await page.locator('#filename').textContent(), name);
    assert.equal(new URL(page.url()).searchParams.get('file'), name);
  }
  async function openEditor(page, name, mode = 'document') {
    await page.goto(fileURL(name));
    await page.locator('#markdown-edit').click();
    await page.locator('.markdown-session').waitFor({state:'visible'});
    if (mode === 'source') {
      // Wait until initial editor loading and its automatic mode choice settle.
      await page.waitForFunction(() => document.querySelector('#markdown-mode-document')?.getAttribute('aria-pressed') === 'true' ||
        Boolean(document.querySelector('.markdown-session-message:not([hidden])')?.textContent));
      await page.locator('#markdown-mode-source').click();
      await page.locator('.markdown-source').waitFor({state:'visible'});
    } else {
      await page.locator('.ProseMirror[contenteditable="true"]').waitFor({state:'visible'});
    }
    await expectShell(page, name);
  }
  async function expectSaved(page) {
    await page.waitForFunction(() => document.querySelector('#markdown-save-state')?.textContent.includes('已保存'));
  }
  async function save(page, shortcut = false) {
    const response = page.waitForResponse(value => value.request().method() === 'PUT' && new URL(value.url()).pathname === '/api/markdown');
    if (shortcut) await page.keyboard.press('Control+s');
    else await page.locator('#markdown-save').click();
    assert.equal((await response).status(), 200);
    await expectSaved(page);
  }
  async function respondToConfirm(page, action, accept = false) {
    const dialog = page.waitForEvent('dialog').then(async dialog => {
      assert.equal(dialog.type(), 'confirm');
      if (accept) await dialog.accept();
      else await dialog.dismiss();
    });
    await Promise.all([dialog, action()]);
  }

  async function within(promise, message) {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error(message)), 10000);
      })]);
    } finally { clearTimeout(timer); }
  }

  await t.test('document editing and Ctrl+S write Markdown while preserving headings, tasks and the explorer', () => withPage(async page => {
    const remoteRequests = [];
    page.on('request', request => {
      if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== origin) remoteRequests.push(request.url());
    });
    await openEditor(page, 'document.md');
    const editor = page.locator('.ProseMirror[contenteditable="true"]');
    assert.equal(await editor.locator('h1').textContent(), '编辑文档');
    // Milkdown also renders an empty table for the row/column drag preview.
    const tables = editor.locator('table').filter({has:page.locator('tbody[data-content-dom="true"]')});
    assert.equal(await tables.count(), 1, 'The document contains one editable table');
    assert.deepEqual(await tables.locator('tr').evaluateAll(rows => rows.map(row =>
      [...row.querySelectorAll('th, td')].map(cell => cell.textContent.trim())
    )), [['项目', '状态'], ['编辑器', '测试中']]);
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('从文档模式新增的段落。');
    await page.waitForFunction(() => document.querySelector('#markdown-save-state')?.textContent.includes('未保存'));
    await save(page, true);
    const saved = await read('document.md');
    assert.match(saved, /# 编辑文档/);
    assert.match(saved, /^[*+-] \[ \] 待办事项/m);
    assert.match(saved, /从文档模式新增的段落。/);
    assert.doesNotMatch(saved, /<html|contenteditable=/i);
    await expectShell(page, 'document.md');
    assert.deepEqual(remoteRequests, [], 'The editor and its resources must load from the viewer, without a CDN');
    await page.locator('#markdown-exit').click();
    await page.locator('.markdown-session').waitFor({state:'detached'});
    await page.locator('#markdown-render').check();
    await page.waitForFunction(() => document.querySelector('#preview .markdown-body')?.textContent.includes('从文档模式新增的段落。'));
  }));

  await t.test('the slash menu and format toolbar create editable Markdown blocks and marks', () => withPage(async page => {
    await openEditor(page, 'commands.md');
    const editor = page.locator('.ProseMirror[contenteditable="true"]');
    await editor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('/');
    const menu = page.locator('.milkdown-slash-menu');
    await menu.waitFor({state:'visible'});
    await menu.getByText('二级标题', {exact:true}).click();
    await page.keyboard.insertText('斜杠菜单插入标题');
    assert.equal(await editor.locator('h2').textContent(), '斜杠菜单插入标题');
    await page.keyboard.press('Enter');
    await page.getByRole('button', {name:'加粗 (Ctrl / ⌘ B)', exact:true}).click();
    await page.keyboard.insertText('工具栏粗体');
    assert.equal(await editor.locator('strong').textContent(), '工具栏粗体');
    await save(page);
    const content = await read('commands.md');
    assert.match(content, /## 斜杠菜单插入标题/);
    assert.match(content, /\*\*工具栏粗体\*\*/);
  }));

  await t.test('opening and switching modes without editing leaves the original bytes untouched', () => withPage(async page => {
    const before = await fs.stat(path.join(root, 'untouched.md'));
    const writes = [];
    page.on('request', request => { if (request.method() === 'PUT') writes.push(request.url()); });
    await openEditor(page, 'untouched.md');
    await page.locator('#markdown-mode-source').click();
    await page.locator('.markdown-source').waitFor({state:'visible'});
    await page.locator('#markdown-mode-document').click();
    await page.locator('.ProseMirror[contenteditable="true"]').waitFor({state:'visible'});
    await page.locator('#markdown-exit').click();
    await page.locator('.markdown-session').waitFor({state:'detached'});
    assert.equal(await read('untouched.md'), untouched);
    assert.equal((await fs.stat(path.join(root, 'untouched.md'))).mtimeMs, before.mtimeMs);
    assert.deepEqual(writes, [], 'Simply opening or switching editor modes must not rewrite a file');
  }));

  await t.test('source editing preserves frontmatter and raw HTML exactly', () => withPage(async page => {
    await openEditor(page, 'complex.markdown', 'source');
    assert.equal(await page.locator('.markdown-source').inputValue(), complex);
    const content = complex + '\n新增 **Markdown** 文本。\n';
    await page.locator('.markdown-source').fill(content);
    await save(page);
    assert.equal(await read('complex.markdown'), content);
  }));

  await t.test('cancelling file, tab, editor and browser navigation retains unsaved content', () => withPage(async page => {
    await page.goto(fileURL('normal.txt'));
    await fileRow(page, 'dirty.md').click();
    await page.locator('#markdown-edit').click();
    await page.locator('.ProseMirror[contenteditable="true"]').waitFor({state:'visible'});
    await page.locator('#markdown-mode-source').click();
    const draft = '# 草稿\n\n未保存内容。\n';
    await page.locator('.markdown-source').fill(draft);
    const retained = async () => {
      await page.waitForFunction(() => new URL(location.href).searchParams.get('file') === 'dirty.md');
      await expectShell(page, 'dirty.md');
      assert.equal(await page.locator('.markdown-source').inputValue(), draft);
      assert.equal(await read('dirty.md'), fixtures.get('dirty.md'));
    };
    await respondToConfirm(page, () => fileRow(page, 'normal.txt').click());
    await retained();
    await respondToConfirm(page, () => page.locator('#tabs button.active span[title="关闭"]').click());
    await retained();
    await respondToConfirm(page, () => page.locator('#markdown-exit').click());
    await retained();
    await respondToConfirm(page, () => page.goBack());
    await retained();
    await respondToConfirm(page, () => fileRow(page, 'normal.txt').click(), true);
    await page.waitForFunction(() => document.querySelector('#preview > pre')?.textContent === 'Ordinary file preview');
    assert.equal(await read('dirty.md'), fixtures.get('dirty.md'));
  }));

  await t.test('a disk conflict keeps both versions and permits exporting the draft or reloading', () => withPage(async page => {
    await openEditor(page, 'conflict.md', 'source');
    const draft = '# 我的草稿\n\n不要被外部改动覆盖。\n';
    const external = '# 外部修改\n\n也不要被浏览器覆盖。\n';
    await page.locator('.markdown-source').fill(draft);
    await fs.writeFile(path.join(root, 'conflict.md'), external);
    await page.locator('#markdown-save').click();
    await page.locator('.markdown-conflict').waitFor({state:'visible'});
    assert.equal(await page.locator('.markdown-source').inputValue(), draft);
    assert.equal(await read('conflict.md'), external);
    const downloadPromise = page.waitForEvent('download');
    await page.locator('#markdown-export-draft').click();
    const download = await downloadPromise;
    const parts = [];
    for await (const chunk of await download.createReadStream()) parts.push(chunk);
    assert.equal(Buffer.concat(parts).toString('utf8'), draft);
    await respondToConfirm(page, () => page.locator('#markdown-reload').click());
    assert.equal(await page.locator('.markdown-source').inputValue(), draft);
    await respondToConfirm(page, () => page.locator('#markdown-reload').click(), true);
    await page.waitForFunction(expected => document.querySelector('.markdown-source')?.value === expected ||
      document.querySelector('.ProseMirror')?.textContent.includes('也不要被浏览器覆盖。'), external);
    await expectSaved(page);
  }));

  await t.test('typing during a save keeps newer edits dirty after the earlier snapshot succeeds', () => withPage(async page => {
    await openEditor(page, 'inflight.md', 'source');
    const first = '# 保存的快照\n\n这次请求的内容。\n';
    const later = first + '\n请求期间继续输入的新段落。\n';
    await page.locator('.markdown-source').fill(first);
    let release, received;
    const gate = new Promise(resolve => { release = resolve; });
    const requested = new Promise(resolve => { received = resolve; });
    const holdResponse = async route => {
      if (route.request().method() !== 'PUT') return route.continue();
      const response = await route.fetch();
      received();
      await gate;
      await route.fulfill({response});
    };
    await page.route('**/api/markdown?*', holdResponse);
    try {
      await page.locator('#markdown-save').click();
      await within(requested, 'The real save request did not complete before the response gate');
      assert.equal(await read('inflight.md'), first);
      await page.locator('.markdown-source').fill(later);
      const finished = page.waitForResponse(value => value.request().method() === 'PUT' && new URL(value.url()).pathname === '/api/markdown');
      release();
      assert.equal((await finished).status(), 200);
      await page.waitForFunction(() => document.querySelector('#markdown-save-state')?.textContent.includes('未保存'));
      assert.equal(await page.locator('.markdown-source').inputValue(), later);
      assert.equal(await read('inflight.md'), first);
    } finally {
      release();
      await page.unroute('**/api/markdown?*', holdResponse);
    }
    await save(page);
    assert.equal(await read('inflight.md'), later);
  }));

  await t.test('a failed save retains the draft and can be retried', () => withPage(async page => {
    await openEditor(page, 'failure.md', 'source');
    const draft = '# 请求失败后重试\n\n仍然保留此草稿。\n';
    await page.locator('.markdown-source').fill(draft);
    const failSave = async route => {
      if (route.request().method() === 'PUT') {
        await route.fulfill({status:500, contentType:'application/json', body:JSON.stringify({error:'测试：暂时无法写入文件'})});
      } else await route.continue();
    };
    await page.route('**/api/markdown?*', failSave);
    const response = page.waitForResponse(value => value.request().method() === 'PUT' && new URL(value.url()).pathname === '/api/markdown');
    await page.locator('#markdown-save').click();
    assert.equal((await response).status(), 500);
    await page.waitForFunction(() => document.querySelector('#markdown-save')?.disabled === false);
    assert.equal(await page.locator('.markdown-source').inputValue(), draft);
    assert.equal(await read('failure.md'), fixtures.get('failure.md'));
    await page.unroute('**/api/markdown?*', failSave);
    await save(page);
    assert.equal(await read('failure.md'), draft);
  }));

  await t.test('an oversized preview cannot become a truncated edit', () => withPage(async page => {
    await page.goto(fileURL('oversize.md'));
    await page.locator('#markdown-edit').waitFor({state:'visible'});
    if (await page.locator('#markdown-edit').isEnabled()) {
      const response = page.waitForResponse(value => value.request().method() === 'GET' &&
        new URL(value.url()).pathname === '/api/markdown' && new URL(value.url()).searchParams.get('path') === 'oversize.md');
      await page.locator('#markdown-edit').click();
      assert.equal((await response).status(), 413);
      await page.locator('.markdown-session-message').waitFor({state:'visible'});
      assert.match(await page.locator('.markdown-session-message').textContent(), /2\s*MiB|过大|超过|大小限制/);
    }
    assert.equal(await page.locator('.ProseMirror[contenteditable="true"]:visible, .markdown-source:visible').count(), 0);
    if (await page.locator('#markdown-save').count()) assert.equal(await page.locator('#markdown-save').isEnabled(), false);
    assert.equal(await read('oversize.md'), fixtures.get('oversize.md'));
    await expectShell(page, 'oversize.md');
  }));

  await t.test('relative images and encoded filenames remain valid after a document edit', () => withPage(async page => {
    await openEditor(page, specialName);
    await page.waitForFunction(() => [...document.querySelectorAll('.ProseMirror img')].some(image => image.complete && image.naturalWidth > 0));
    const image = page.locator('.ProseMirror img').first();
    assert.equal(new URL(await image.getAttribute('src'), origin).pathname, '/model/images/pixel.png');
    await page.locator('.ProseMirror[contenteditable="true"]').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('图片之后新增文本。');
    await save(page);
    const content = await read(specialName);
    assert.match(content, /!\[本地图\]\(\.\.\/images\/pixel\.png\)/);
    assert.match(content, /图片之后新增文本。/);
    await expectShell(page, specialName);
  }));
});
