// Run against the extracted release: this verifies that the archive reader and
// frontend are both included in the portable package, using real HTTP handlers.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {once} from 'node:events';
import {spawn, execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';

const require = createRequire(import.meta.url);
const {chromium} = require('playwright-core');
const specialName = 'docs/中文 + # ? & % %2F.txt';
const specialText = 'Archive text: 中文 + # ? & % %2F\n';
const htmlText = '<!doctype html><script>window.__archiveHTMLRan = true</script><p>Preview as text</p>';
const binary = Buffer.from([0, 1, 2, 3, 255]);

async function browserExecutable() {
  if (process.env.RV_TEST_CHROMIUM) return process.env.RV_TEST_CHROMIUM;
  for (const executable of ['/usr/bin/google-chrome', '/usr/bin/chromium']) {
    try { await fs.access(executable); return executable; } catch {}
  }
  throw Error('Chromium is required for archive UI tests; set RV_TEST_CHROMIUM');
}

function createFixtures(directory) {
  execFileSync(process.env.ARCHIVE_PYTHON || 'python3', ['-I', '-c', `
import pathlib, stat, struct, sys, zipfile, zlib
root = pathlib.Path(sys.argv[1])
def chunk(kind, payload):
    return struct.pack('>I', len(payload)) + kind + payload + struct.pack('>I', zlib.crc32(kind + payload) & 0xffffffff)
png = b'\\x89PNG\\r\\n\\x1a\\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(b'\\x00\\xff\\x00\\x00')) + chunk(b'IEND', b'')
with zipfile.ZipFile(root / 'bundle.zip', 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    # No explicit directory entries: the UI must synthesize docs/images/many.
    archive.writestr('docs/中文 + # ? & % %2F.txt', 'Archive text: 中文 + # ? & % %2F\\n')
    archive.writestr('docs/page.html', '<!doctype html><script>window.__archiveHTMLRan = true</script><p>Preview as text</p>')
    archive.writestr('images/pixel.png', png)
    archive.writestr('payload.bin', bytes([0, 1, 2, 3, 255]))
    archive.writestr('../escape.txt', 'must never be extracted')
    link = zipfile.ZipInfo('blocked-link')
    link.create_system = 3
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    archive.writestr(link, '../outside.txt')
    for index in range(220):
        archive.writestr('many/item-%03d.txt' % index, 'Paged archive file %d' % index)
with zipfile.ZipFile(root / 'empty.zip', 'w'):
    pass
(root / 'slow.zip').write_bytes((root / 'bundle.zip').read_bytes())
(root / 'broken.zip').write_bytes(b'Not a ZIP archive')
(root / 'normal.txt').write_text('Ordinary preview remains available', encoding='utf-8')
`, directory], {encoding:'utf8', timeout:10000, maxBuffer:1024 * 1024});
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
      deadline = setTimeout(() => reject(Error(message)), 8000);
    })]);
  } finally { clearTimeout(deadline); }
}

test('archive previews work inside the complete portable viewer', {timeout:90000}, async t => {
  assert.ok(process.env.RV_TEST_BUNDLE, 'Set RV_TEST_BUNDLE to the extracted release directory');
  const bundle = path.resolve(process.env.RV_TEST_BUNDLE);
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-archive-ui-'));
  const models = path.join(temporary, 'models');
  let service, browser;
  let serviceLogs = '';
  t.after(async () => {
    await browser?.close();
    await stopService(service);
    await fs.rm(temporary, {recursive:true, force:true});
  });
  await fs.mkdir(models);
  createFixtures(models);
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  service = spawn(process.execPath, [path.join(bundle, 'server.mjs'), '--root', models, '--host', '127.0.0.1', '--port', String(port), '--no-server-gpu'], {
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
  assert.ok(ready, 'Portable viewer failed to start: ' + (startError?.message || '') + '\n' + serviceLogs);
  const response = await fetch(origin + '/api/archive?path=bundle.zip');
  const listing = await response.json();
  assert.equal(response.status, 200, 'Packaged archive API failed: ' + JSON.stringify(listing) + '\n' + serviceLogs);
  const entry = name => {
    const value = listing.entries.find(item => item.name === name);
    assert.ok(value, 'Missing archive fixture entry: ' + name);
    return value;
  };
  browser = await chromium.launch({executablePath:await browserExecutable(), headless:true, args:['--no-sandbox']});

  const viewerURL = file => origin + '/?' + new URLSearchParams({file});
  const row = (page, name) => page.locator('.archive-table tr[data-entry="' + entry(name).id + '"]');
  async function expectShell(page, file) {
    assert.equal(await page.locator('#sidebar').isVisible(), true, 'The server file explorer remains visible');
    assert.equal(new URL(page.url()).searchParams.get('file'), file);
    assert.equal(await page.locator('#filename').textContent(), file);
  }
  async function withPage(run) {
    const context = await browser.newContext({viewport:{width:1360, height:900}, acceptDownloads:true});
    context.setDefaultTimeout(8000);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await run(page);
      assert.deepEqual(errors, [], 'Archive previews must not cause uncaught page errors');
    } catch (error) {
      error.message += '\nViewer logs:\n' + serviceLogs;
      throw error;
    } finally { await context.close(); }
  }
  async function openArchive(page) {
    await page.goto(viewerURL('bundle.zip'));
    await page.locator('.archive-table').waitFor({state:'visible'});
    await expectShell(page, 'bundle.zip');
  }
  async function selectBySearch(page, name) {
    await page.locator('.archive-search').fill(name);
    await row(page, name).getByRole('button').first().click();
  }
  async function expectArchiveText(page, value) {
    await page.waitForFunction(expected => document.querySelector('.archive-preview pre')?.textContent === expected, value);
  }
  async function expectOrdinaryFile(page) {
    await page.waitForFunction(() => document.querySelector('#preview > pre')?.textContent === 'Ordinary preview remains available');
    await expectShell(page, 'normal.txt');
    assert.equal(await page.locator('.archive-view').count(), 0);
  }
  async function delayResponse(page, predicate) {
    let release, arrived, failed, finished;
    const wait = new Promise(resolve => { release = resolve; });
    const requested = new Promise((resolve, reject) => { arrived = resolve; failed = reject; });
    const done = new Promise(resolve => { finished = resolve; });
    const handler = async route => {
      try {
        const realResponse = await route.fetch();
        arrived();
        await wait;
        // The application may have aborted this request after selecting a new file.
        try { await route.fulfill({response:realResponse}); } catch {}
      } catch (error) { failed(error); }
      finally { finished(); }
    };
    await page.route(predicate, handler);
    return {requested, done, release, close:async () => { release(); await page.unroute(predicate, handler); }};
  }

  await t.test('nested archive files preview text and images while retaining the page link and explorer', () => withPage(async page => {
    await openArchive(page);
    await page.locator('.archive-table').getByRole('button', {name:'docs', exact:true}).click();
    await row(page, specialName).getByRole('button').first().click();
    await expectArchiveText(page, specialText);
    assert.equal(await page.locator('.archive-filename').textContent(), specialName);
    await row(page, 'docs/page.html').getByRole('button').first().click();
    await expectArchiveText(page, htmlText);
    assert.equal(await page.evaluate(() => Boolean(window.__archiveHTMLRan)), false);
    assert.equal(await page.locator('.archive-preview iframe, .archive-preview script').count(), 0);
    await page.locator('.archive-breadcrumbs').getByRole('button', {name:'压缩包根目录', exact:true}).click();
    await page.locator('.archive-table').getByRole('button', {name:'images', exact:true}).click();
    await row(page, 'images/pixel.png').getByRole('button').first().click();
    await page.waitForFunction(() => {
      const image = document.querySelector('.archive-preview img');
      return image?.complete && image.naturalWidth === 1 && image.naturalHeight === 1;
    });
    await expectShell(page, 'bundle.zip');
    await page.reload();
    await page.locator('.archive-table').waitFor({state:'visible'});
    await expectShell(page, 'bundle.zip');
  }));

  await t.test('archive search, pagination, member download and blocked entries behave correctly', () => withPage(async page => {
    await openArchive(page);
    await page.locator('.archive-table').getByRole('button', {name:'many', exact:true}).click();
    assert.equal(await row(page, 'many/item-219.txt').count(), 0);
    await page.locator('.archive-more').click();
    assert.equal(await row(page, 'many/item-219.txt').isVisible(), true);
    await selectBySearch(page, 'payload.bin');
    const pendingDownload = page.waitForEvent('download');
    await page.locator('.archive-download').click();
    const download = await pendingDownload;
    assert.equal(download.suggestedFilename(), 'payload.bin');
    assert.deepEqual(await fs.readFile(await download.path()), binary);
    for (const name of ['../escape.txt', 'blocked-link']) {
      assert.ok(entry(name).blocked);
      await selectBySearch(page, name);
      assert.ok((await page.locator('.archive-detail').textContent()).includes(entry(name).blocked));
      assert.equal(await page.locator('.archive-download').isVisible() && await page.locator('.archive-download').isEnabled(), false);
    }
    await expectShell(page, 'bundle.zip');
  }));

  await t.test('empty and damaged archives show useful feedback and allow normal file previews', () => withPage(async page => {
    await page.goto(viewerURL('empty.zip'));
    await page.getByText('压缩包为空。', {exact:true}).waitFor({state:'visible'});
    await expectShell(page, 'empty.zip');
    await page.goto(viewerURL('broken.zip'));
    await page.getByRole('button', {name:'重试读取压缩包', exact:true}).waitFor({state:'visible'});
    await expectShell(page, 'broken.zip');
    await page.locator('#files a[title="normal.txt"]').click();
    await expectOrdinaryFile(page);
  }));

  await t.test('late member or archive responses do not overwrite a newer selection', () => withPage(async page => {
    await openArchive(page);
    const memberGate = await delayResponse(page, url => url.pathname === '/api/archive/file' && url.searchParams.get('entry') === String(entry(specialName).id));
    try {
      await selectBySearch(page, specialName);
      await within(memberGate.requested, 'The archive member request did not start');
      await selectBySearch(page, 'docs/page.html');
      await expectArchiveText(page, htmlText);
      memberGate.release();
      await within(memberGate.done, 'The delayed member response did not finish');
      await page.evaluate(() => new Promise(requestAnimationFrame));
      await expectArchiveText(page, htmlText);
      assert.equal(await page.locator('.archive-filename').textContent(), 'docs/page.html');
    } finally { await memberGate.close(); }
    const archiveGate = await delayResponse(page, url => url.pathname === '/api/archive' && url.searchParams.get('path') === 'slow.zip');
    try {
      await page.goto(viewerURL('slow.zip'), {waitUntil:'domcontentloaded'});
      await within(archiveGate.requested, 'The archive listing request did not start');
      await page.locator('#files a[title="normal.txt"]').click();
      await expectOrdinaryFile(page);
      archiveGate.release();
      await within(archiveGate.done, 'The delayed archive listing response did not finish');
      await page.evaluate(() => new Promise(requestAnimationFrame));
      await expectOrdinaryFile(page);
    } finally { await archiveGate.close(); }
  }));

  assert.deepEqual((await fs.readdir(models)).sort(), ['broken.zip', 'bundle.zip', 'empty.zip', 'normal.txt', 'slow.zip'], 'Previewing must not extract members into the model directory');
});
