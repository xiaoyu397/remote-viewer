// Exercise the real app in Chromium. Only file data and the GPU iframe are fixtures.
// RV_TEST_DIST=dist tests a production build; omit it to serve the frontend sources.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {chromium} = require('playwright-core');
const project = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const webRoot = process.env.RV_TEST_DIST ? path.resolve(project, process.env.RV_TEST_DIST) : project;
const special = 'nested/deep/中文 + # ? & % %2F.txt';
const largeFile = 'many/item-219.txt';
const fileData = new Map([
  ['alpha.txt', 'Alpha preview'],
  ['beta.txt', 'Beta preview'],
  [special, 'Special filename preview'],
  ['nested/note.txt', 'Nested workspace preview'],
  ['other/note.txt', 'Other workspace preview'],
  ['slow/late.txt', 'A stale route must not replace the current file'],
  ['scene.ply', 'ply\nformat ascii 1.0\nend_header\n'],
  ['panorama.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=', 'base64')],
  ...Array.from({length:220}, (_, i) => ['many/item-' + String(i).padStart(3, '0') + '.txt', 'Paged preview ' + i])
]);

function listDirectory(directory) {
  const prefix = directory ? directory + '/' : '';
  const entries = new Map();
  for (const file of fileData.keys()) {
    if (!file.startsWith(prefix)) continue;
    const remainder = file.slice(prefix.length);
    const slash = remainder.indexOf('/');
    const name = slash < 0 ? remainder : remainder.slice(0, slash);
    entries.set(name, {name, path:prefix + name, directory:slash >= 0});
  }
  if (directory && !entries.size) throw Error('Directory does not exist');
  return [...entries.values()].sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
}

async function fixtureServer() {
  const gates = new Map();
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://fixture.invalid');
      response.setHeader('Cache-Control', 'no-store');
      if (url.pathname === '/api/list') {
        let directory = url.searchParams.get('path') || '';
        if (directory === '/fixtures') directory = '';
        else if (directory.startsWith('/fixtures/')) directory = directory.slice('/fixtures/'.length);
        if (directory.startsWith('/') || directory.split('/').some(part => part === '..' || part.startsWith('.'))) {
          response.writeHead(400, {'Content-Type':'application/json'}).end(JSON.stringify({error:'Outside model directory'}));
          return;
        }
        const gate = gates.get(directory);
        if (gate) { gate.seen(); await gate.wait; }
        let items;
        try { items = listDirectory(directory); }
        catch (error) {
          response.writeHead(400, {'Content-Type':'application/json'}).end(JSON.stringify({error:error.message}));
          return;
        }
        response.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({
          path:directory, root:'/fixtures', absolutePath:'/fixtures' + (directory ? '/' + directory : ''), items
        }));
        gate?.sent();
        return;
      }
      if (url.pathname.startsWith('/model/')) {
        // Decode exactly once, just as Express decodes a URL path parameter.
        const file = url.pathname.slice('/model/'.length).split('/').map(decodeURIComponent).join('/');
        const data = fileData.get(file);
        if (data === undefined) { response.writeHead(404).end('File does not exist'); return; }
        response.writeHead(200, {'Content-Type':file.endsWith('.png') ? 'image/png' : 'text/plain; charset=utf-8', 'Content-Length':Buffer.byteLength(data)});
        response.end(request.method === 'HEAD' ? undefined : data);
        return;
      }
      if (url.pathname === '/model.html' || url.pathname === '/pano.html') {
        response.writeHead(200, {'Content-Type':'text/html'}).end('<!doctype html><title>Preview frame fixture</title><p>Embedded preview</p>');
        return;
      }
      if (url.pathname.startsWith('/@primer/octicons/')) {
        response.writeHead(200, {'Content-Type':'image/svg+xml'}).end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M2 2h12v12H2z"/></svg>');
        return;
      }
      const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      const target = path.resolve(webRoot, relative);
      if (!target.startsWith(webRoot + path.sep)) { response.writeHead(403).end(); return; }
      const data = await fs.readFile(target);
      const mime = {'.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml'}[path.extname(target)] || 'application/octet-stream';
      response.writeHead(200, {'Content-Type':mime}).end(data);
    } catch (error) {
      response.writeHead(error.code === 'ENOENT' ? 404 : 500, {'Content-Type':'text/plain'}).end(error.message);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin:'http://127.0.0.1:' + server.address().port,
    hold(directory) {
      let release, seen, sent;
      const wait = new Promise(resolve => { release = resolve; });
      const requested = new Promise(resolve => { seen = resolve; });
      const responded = new Promise(resolve => { sent = resolve; });
      gates.set(directory, {wait, seen, sent});
      return {requested, responded, release() { gates.delete(directory); release(); }};
    },
    close:() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); })
  };
}

async function browserExecutable() {
  if (process.env.RV_TEST_CHROMIUM) return process.env.RV_TEST_CHROMIUM;
  for (const executable of ['/usr/bin/google-chrome', '/usr/bin/chromium']) {
    try { await fs.access(executable); return executable; } catch {}
  }
  throw Error('Chromium is required for file navigation tests; set RV_TEST_CHROMIUM to its executable path');
}

test('file preview links retain the explorer and browser navigation', {timeout:90000}, async t => {
  const fixture = await fixtureServer();
  t.after(() => fixture.close());
  const browser = await chromium.launch({executablePath:await browserExecutable(), headless:true, args:['--no-sandbox']});
  t.after(() => browser.close());
  const link = (file, folder = '', extra = {}) => {
    const url = new URL('/', fixture.origin);
    if (file) url.searchParams.set('file', file);
    if (folder) url.searchParams.set('folder', folder);
    for (const [key, value] of Object.entries(extra)) url.searchParams.set(key, value);
    return url.href;
  };
  async function withPage(run) {
    const context = await browser.newContext({viewport:{width:1280, height:900}});
    context.setDefaultTimeout(7000);
    // Capture the actual text sent to the Clipboard API without changing the host clipboard.
    await context.addInitScript(() => {
      window.__copiedLink = null;
      Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{
        writeText:async value => { window.__copiedLink = String(value); }
      }});
    });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try { await run(page); assert.deepEqual(errors, [], 'The page must not throw uncaught JavaScript errors'); }
    finally { await context.close(); }
  }
  async function expectText(page, file) {
    await page.waitForFunction(({file, content}) => document.getElementById('filename')?.textContent === file && document.querySelector('#preview pre')?.textContent === content, {file, content:fileData.get(file)}).catch(async error => {
      throw Error(error.message + '\nCurrent URL: ' + page.url() + '\nStatus: ' + await page.locator('#status').textContent());
    });
    assert.equal(await page.locator('#sidebar').isVisible(), true, 'The explorer must remain visible');
    assert.equal(new URL(page.url()).searchParams.get('file'), file);
  }
  async function selected(page, file) {
    await page.waitForFunction(expected => [...document.querySelectorAll('#files a.selected')].some(row => row.title === expected), file);
  }
  function fileRow(page, file) {
    return page.locator('#files a').filter({hasText:file.split('/').at(-1)});
  }
  async function copied(page, action) {
    await page.evaluate(() => { window.__copiedLink = null; });
    await action();
    await page.waitForFunction(() => typeof window.__copiedLink === 'string');
    return new URL(await page.evaluate(() => window.__copiedLink));
  }
    await t.test('direct links and reload preserve encoded filenames, workspace, selection and copy links', () => withPage(async page => {
      await page.goto(link(special, 'nested'));
      await expectText(page, special);
      await selected(page, special);
      assert.equal(await page.locator('#folder-location').textContent(), '/fixtures/nested');
      const row = fileRow(page, special);
      assert.equal(await row.isVisible(), true);
      const href = new URL(await row.getAttribute('href'));
      assert.equal(href.pathname, '/');
      assert.equal(href.searchParams.get('file'), special);
      assert.equal(href.searchParams.get('folder'), 'nested');
      await page.reload();
      await expectText(page, special);
      await selected(page, special);
      const toolbarLink = await copied(page, () => page.locator('#copy-link').click());
      assert.equal(toolbarLink.searchParams.get('file'), special);
      assert.equal(toolbarLink.searchParams.get('folder'), 'nested');
      await row.click({button:'right'});
      const menuLink = await copied(page, () => page.getByRole('menuitem', {name:'Copy Preview Link / 复制预览链接', exact:true}).click());
      assert.equal(menuLink.href, toolbarLink.href);
      const openedPage = page.context().waitForEvent('page');
      await row.click({button:'middle'});
      const newPage = await openedPage;
      try { await expectText(newPage, special); }
      finally { await newPage.close(); }
    }));

    await t.test('file selection, back/forward and closing tabs keep the address in sync', () => withPage(async page => {
      await page.goto(fixture.origin);
      await fileRow(page, 'alpha.txt').click();
      await expectText(page, 'alpha.txt');
      await fileRow(page, 'beta.txt').click();
      await expectText(page, 'beta.txt');
      await page.goBack();
      await expectText(page, 'alpha.txt');
      await page.goForward();
      await expectText(page, 'beta.txt');
      await page.locator('#tabs button.active span[title="关闭"]').click();
      await expectText(page, 'alpha.txt');
      await page.locator('#tabs button.active span[title="关闭"]').click();
      await page.waitForFunction(() => !new URL(location.href).searchParams.has('file'));
      assert.equal(await page.locator('#sidebar').isVisible(), true);
      assert.equal(await page.locator('#copy-link').isHidden(), true);
    }));

    await t.test('a workspace does not exclude an already-open file in another folder', () => withPage(async page => {
      await page.goto(link('alpha.txt', 'nested'));
      await expectText(page, 'alpha.txt');
      assert.equal(await page.locator('#folder-location').textContent(), '/fixtures/nested');
      await fileRow(page, 'nested/note.txt').click();
      await expectText(page, 'nested/note.txt');
      assert.equal(new URL(page.url()).searchParams.get('folder'), 'nested');
      await page.goBack();
      await expectText(page, 'alpha.txt');
      assert.equal(await page.locator('#folder-location').textContent(), '/fixtures/nested');
      await page.locator('#open-folder').click();
      await page.waitForFunction(() => document.querySelector('.folder-picker input')?.value === '/fixtures/nested');
      await page.locator('.folder-picker input').fill('/fixtures/other');
      await page.locator('.folder-picker button[type="submit"]').click();
      await page.waitForFunction(() => new URL(location.href).searchParams.get('folder') === 'other');
      await expectText(page, 'alpha.txt');
      await page.reload();
      await expectText(page, 'alpha.txt');
      assert.equal(await page.locator('#folder-location').textContent(), '/fixtures/other');
    }));

    await t.test('missing and invalid file links keep the explorer usable', () => withPage(async page => {
      for (const file of ['missing.txt', '../outside.txt']) {
        await page.goto(link(file));
        await page.waitForFunction(() => /失败|不存在|无效|invalid|not found|outside/i.test(document.getElementById('status')?.textContent || document.getElementById('preview')?.textContent || ''));
        assert.equal(await page.locator('#sidebar').isVisible(), true);
        await fileRow(page, 'beta.txt').click();
        await expectText(page, 'beta.txt');
      }
    }));

    await t.test('a delayed route cannot overwrite a newer file click', () => withPage(async page => {
      const gate = fixture.hold('slow');
      try {
        await page.goto(link('slow/late.txt'), {waitUntil:'domcontentloaded'});
        await gate.requested;
        await fileRow(page, 'beta.txt').click();
        await expectText(page, 'beta.txt');
        gate.release();
        await gate.responded;
        await page.waitForTimeout(100);
        await expectText(page, 'beta.txt');
        await selected(page, 'beta.txt');
      } finally { gate.release(); }
    }));

    await t.test('deep links reveal files beyond the first explorer page', () => withPage(async page => {
      await page.goto(link(largeFile));
      await expectText(page, largeFile);
      await selected(page, largeFile);
      assert.equal(await fileRow(page, largeFile).isVisible(), true);
    }));

    await t.test('model and panorama links stay in the main layout', () => withPage(async page => {
      await page.goto(link('scene.ply'));
      await page.locator('#view iframe').waitFor({state:'visible'});
      assert.equal(await page.locator('#sidebar').isVisible(), true);
      assert.equal(new URL(page.url()).pathname, '/');
      assert.equal(new URL(await page.locator('#view iframe').getAttribute('src'), fixture.origin).searchParams.get('path'), 'scene.ply');
      await page.goto(link('panorama.png', '', {pano:'1'}));
      await page.locator('#preview iframe').waitFor({state:'visible'});
      assert.equal(await page.locator('#sidebar').isVisible(), true);
      await page.locator('#pano').click();
      await page.locator('#preview img').waitFor({state:'visible'});
      assert.equal(new URL(page.url()).searchParams.has('pano'), false);
    }));
});
