// Browser integration uses real torch.save fixtures, the real API, and built UI.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {once} from 'node:events';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const project = fileURLToPath(new URL('..', import.meta.url));
const bundle = process.env.RV_TEST_BUNDLE ? path.resolve(process.env.RV_TEST_BUNDLE) : project;
const require = createRequire(import.meta.url);
const {chromium} = require('playwright-core');
const run = promisify(execFile);

async function browserExecutable() {
  if (process.env.RV_TEST_CHROMIUM) return process.env.RV_TEST_CHROMIUM;
  for (const executable of ['/usr/bin/google-chrome', '/usr/bin/chromium']) {
    try { await fs.access(executable); return executable; } catch {}
  }
  throw Error('Chromium is required for checkpoint UI tests; set RV_TEST_CHROMIUM');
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
  const deadline = setTimeout(() => service.kill('SIGKILL'), 10000);
  try { await closed; } finally { clearTimeout(deadline); }
}

async function within(promise, message) {
  let deadline;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      deadline = setTimeout(() => reject(Error(message)), 30000);
    })]);
  } finally { clearTimeout(deadline); }
}

test('checkpoint explorer, tables and heatmaps work in the built viewer', {timeout:240000}, async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-checkpoint-ui-'));
  const models = path.join(temporary, 'models');
  let service, browser;
  let serviceLogs = '';
  t.after(async () => {
    await browser?.close();
    await stopService(service);
    await fs.rm(temporary, {recursive:true, force:true});
  });
  await run(process.env.CHECKPOINT_PYTHON || 'python3', ['-I',
    path.join(project, 'tests/checkpoint-fixtures.py'), models], {timeout:60000});
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  service = spawn(process.execPath, [path.join(bundle, 'server.mjs'), '--root', models,
    '--host', '127.0.0.1', '--port', String(port), '--no-server-gpu'], {
    cwd:temporary, env:{...process.env, RV_UPDATE_TOKEN:''}, stdio:['ignore', 'pipe', 'pipe']
  });
  for (const stream of [service.stdout, service.stderr]) stream.on('data', value => {
    serviceLogs = (serviceLogs + value.toString()).slice(-16384);
  });
  let startError;
  service.once('error', error => { startError = error; });
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (startError || service.exitCode !== null) break;
    try {
      const response = await fetch(origin + '/api/list', {signal:AbortSignal.timeout(500)});
      if (response.ok) { ready = true; break; }
    } catch {}
    await delay(100);
  }
  assert.ok(ready, 'Viewer failed to start: ' + (startError?.message || '') + '\n' + serviceLogs);
  browser = await chromium.launch({executablePath:await browserExecutable(), headless:true, args:['--no-sandbox']});
  const viewerURL = file => origin + '/?' + new URLSearchParams({file});

  async function shell(page, filename) {
    assert.equal(await page.locator('#sidebar').isVisible(), true);
    assert.equal(new URL(page.url()).searchParams.get('file'), filename);
    assert.equal(await page.locator('#filename').textContent(), filename);
  }
  async function withPage(action) {
    const context = await browser.newContext({viewport:{width:1360, height:900}});
    context.setDefaultTimeout(20000);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await action(page);
      assert.deepEqual(errors, [], 'Checkpoint previews must not cause uncaught page errors');
    } catch (error) {
      error.message += '\nViewer logs:\n' + serviceLogs;
      throw error;
    } finally { await context.close(); }
  }
  async function openCheckpoint(page, file='sample.torch') {
    await page.goto(viewerURL(file));
    await page.locator('.tensor-tree').waitFor({state:'visible'});
    await page.locator('.tensor-tree button[data-tensor-path]').first().waitFor({state:'visible'});
    await shell(page, file);
  }
  async function selectTensor(page, name) {
    await page.getByRole('searchbox', {name:'筛选张量', exact:true}).fill(name);
    await page.locator('.tensor-tree button[data-tensor-path]').first().click();
  }
  async function tableValues(page, expected) {
    await page.waitForFunction(wanted => {
      const table = document.querySelector('.tensor-value-table');
      const values = [...(table?.querySelectorAll('tbody tr') || [])]
        .map(row => [...row.querySelectorAll('td')].map(cell => cell.textContent));
      return JSON.stringify(values) === JSON.stringify(wanted);
    }, expected.map(row => row.map(String)), {timeout:30000});
  }
  async function ordinary(page) {
    await page.waitForFunction(() => document.querySelector('#preview > pre')?.textContent === 'Ordinary preview remains available');
    await shell(page, 'normal.txt');
    assert.equal(await page.locator('.tensor-preview').count(), 0);
  }
  async function delayResponse(page, predicate) {
    let release, arrived, failed, finished;
    const gate = new Promise(resolve => { release = resolve; });
    const requested = new Promise((resolve, reject) => { arrived = resolve; failed = reject; });
    const done = new Promise(resolve => { finished = resolve; });
    const handler = async route => {
      try {
        const response = await route.fetch();
        arrived();
        await gate;
        try { await route.fulfill({response}); } catch {}
      } catch (error) { failed(error); }
      finally { finished(); }
    };
    await page.route(predicate, handler);
    return {requested, done, release, close:async () => { release(); await page.unroute(predicate, handler); }};
  }

  await t.test('matrix windows and transposed high-dimensional slices render accurate tables and heatmaps', () => withPage(async page => {
    await openCheckpoint(page);
    await page.locator('.tensor-tree summary').filter({hasText:'nested'}).click();
    await page.locator('.tensor-tree button[data-tensor-path="[3,0]"]').waitFor({state:'visible'});
    await selectTensor(page, 'matrix');
    assert.equal(await page.locator('.tensor-value-table').count(), 0, 'Values load only on explicit request');
    await page.getByLabel('起始行', {exact:true}).fill('1');
    await page.getByLabel('起始列', {exact:true}).fill('1');
    await page.getByLabel('行数', {exact:true}).fill('2');
    await page.getByLabel('列数', {exact:true}).fill('3');
    await page.getByRole('button', {name:'读取切片', exact:true}).click();
    await tableValues(page, [[5, 6, 7], [9, 10, 11]]);
    assert.match(await page.locator('.tensor-stats').textContent(), /切片|窗口|当前/);
    await page.getByRole('button', {name:'热力图', exact:true}).click();
    await page.locator('.tensor-heatmap canvas').waitFor({state:'visible'});
    const colors = await page.locator('.tensor-heatmap canvas').evaluate(canvas => {
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      const values = new Set();
      for (let index = 0; index < pixels.length; index += 4) values.add([...pixels.slice(index, index + 4)].join(','));
      return values.size;
    });
    assert.ok(colors > 1, 'Heatmap must encode varying numeric values');
    if (process.env.RV_TEST_SCREENSHOT) await page.screenshot({path:process.env.RV_TEST_SCREENSHOT, fullPage:true});
    await page.getByRole('button', {name:'数值表格', exact:true}).click();
    await selectTensor(page, 'volume');
    await page.getByLabel('行轴', {exact:true}).selectOption('2');
    await page.getByLabel('列轴', {exact:true}).selectOption('0');
    await page.getByLabel('维度 1 索引', {exact:true}).fill('1');
    await page.getByLabel('起始行', {exact:true}).fill('1');
    await page.getByLabel('行数', {exact:true}).fill('2');
    await page.getByLabel('列数', {exact:true}).fill('2');
    await page.getByRole('button', {name:'读取切片', exact:true}).click();
    await tableValues(page, [[5, 17], [6, 18]]);
    await shell(page, 'sample.torch');
    assert.equal(await page.evaluate(() => Boolean(window.__checkpointExecuted)), false);
    assert.equal(await page.locator('.tensor-preview script, .tensor-preview img').count(), 0);
  }));

  await t.test('scalar-only and broken files keep meaningful feedback and normal file navigation', () => withPage(async page => {
    await page.goto(viewerURL('scalars.torch'));
    await page.locator('.tensor-tree').waitFor({state:'visible'});
    await page.getByText('No tensors', {exact:false}).waitFor({state:'visible'});
    await shell(page, 'scalars.torch');
    await page.goto(viewerURL('broken.torch'));
    await page.getByRole('button', {name:'重新读取文件', exact:true}).waitFor({state:'visible'});
    await page.waitForFunction(() => /失败|无法|不支持/.test(document.querySelector('.tensor-summary')?.textContent || ''));
    await shell(page, 'broken.torch');
    await page.locator('#files a[title="normal.txt"]').click();
    await ordinary(page);
  }));

  await t.test('a checkpoint changed on disk requests metadata reload instead of displaying the wrong tensor', () => withPage(async page => {
    await openCheckpoint(page, 'changed.torch');
    await selectTensor(page, 'matrix');
    await fs.appendFile(path.join(models, 'changed.torch'), 'changed');
    await page.getByRole('button', {name:'读取切片', exact:true}).click();
    await page.waitForFunction(() => /变化|更改|修改|更新|重新/.test(document.querySelector('.tensor-message')?.textContent || ''));
    assert.equal(await page.locator('.tensor-value-table').count(), 0);
    await page.getByRole('button', {name:'重新读取文件', exact:true}).click();
    await page.locator('.tensor-tree button[data-tensor-path]').first().waitFor({state:'visible'});
    await selectTensor(page, 'matrix');
    await page.getByRole('button', {name:'读取切片', exact:true}).click();
    await tableValues(page, [[0, 1, 2, 3], [4, 5, 6, 7], [8, 9, 10, 11]]);
  }));

  await t.test('late tensor and metadata responses never replace a newer selection or file', () => withPage(async page => {
    await openCheckpoint(page);
    const tensorGate = await delayResponse(page, url => url.pathname === '/api/checkpoint/slice'
      && JSON.parse(url.searchParams.get('selection') || '{}').path?.join(',') === '1');
    try {
      await selectTensor(page, 'matrix');
      await page.getByRole('button', {name:'读取切片', exact:true}).click();
      await within(tensorGate.requested, 'The tensor request did not start');
      await selectTensor(page, 'scalar');
      await page.getByRole('button', {name:'读取切片', exact:true}).click();
      await tableValues(page, [[9.25]]);
      tensorGate.release();
      await within(tensorGate.done, 'The delayed tensor response did not finish');
      await page.evaluate(() => new Promise(requestAnimationFrame));
      await tableValues(page, [[9.25]]);
    } finally { await tensorGate.close(); }
    const metadataGate = await delayResponse(page, url => url.pathname === '/api/checkpoint'
      && url.searchParams.get('path') === 'slow.torch');
    try {
      await page.goto(viewerURL('slow.torch'), {waitUntil:'domcontentloaded'});
      await within(metadataGate.requested, 'The checkpoint metadata request did not start');
      await page.locator('#files a[title="normal.txt"]').click();
      await ordinary(page);
      metadataGate.release();
      await within(metadataGate.done, 'The delayed metadata response did not finish');
      await page.evaluate(() => new Promise(requestAnimationFrame));
      await ordinary(page);
    } finally { await metadataGate.close(); }
  }));
  await assert.rejects(fs.access(path.join(models, 'executed-marker')), {code:'ENOENT'});
});
