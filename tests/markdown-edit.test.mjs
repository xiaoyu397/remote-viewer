import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {request as httpRequest} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';

const project = fileURLToPath(new URL('..', import.meta.url));
const bundle = process.env.RV_TEST_BUNDLE ? path.resolve(process.env.RV_TEST_BUNDLE) : project;
const require = createRequire(path.join(bundle, 'package.json'));
const express = require('express');
const {installMarkdownEditing, MAX_MARKDOWN_BYTES} = await import(pathToFileURL(path.join(bundle, 'markdown-edit.mjs')));
const hash = content => createHash('sha256').update(content).digest('hex');

test('Markdown editing reads complete files and safely saves back to the data root', {timeout:60000}, async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-markdown-'));
  const root = path.join(temporary, 'data');
  await fs.mkdir(path.join(root, 'docs'), {recursive:true});
  await fs.mkdir(path.join(root, '.hidden'));
  await fs.mkdir(path.join(root, 'directory.md'));
  const original = '# 文档\r\n\r\n- [ ] 中文任务\r\n';
  const special = 'docs/说明 + # %2F.MARKDOWN';
  const fixtures = new Map([
    ['note.md', original],
    [special, '\uFEFF# BOM 和相对链接\r\n\r\n![图片](./photo.png)\r\n'],
    ['empty.markdown', ''],
    ['read-only.md', '# 只读'],
    ['not-markdown.txt', 'plain'],
    ['.secret.md', '# hidden'],
    ['.hidden/note.md', '# hidden folder'],
    ['large.md', 'x'.repeat(MAX_MARKDOWN_BYTES + 1)],
    ['invalid.md', Buffer.from([0x23, 0x20, 0xc3, 0x28])],
    ['utf16.md', Buffer.from([0xff, 0xfe, 0x23, 0, 0x20, 0])],
    ['binary.md', '# title\0binary'],
    ['limit.md', '# limit']
  ]);
  for (const [name, content] of fixtures) await fs.writeFile(path.join(root, name), content);
  await fs.chmod(path.join(root, 'read-only.md'), 0o444);
  await fs.writeFile(path.join(temporary, 'outside.md'), '# outside');
  await fs.symlink(path.join(temporary, 'outside.md'), path.join(root, 'outside-link.md'));
  await fs.symlink(path.join(root, 'note.md'), path.join(root, 'inside-link.md'));
  await fs.symlink(path.join(root, 'docs'), path.join(root, 'linked-directory'));
  t.after(() => fs.rm(temporary, {recursive:true, force:true}));

  let resolving;
  async function resolveFile(value) {
    if (typeof value !== 'string') throw Error('Invalid path');
    await resolving?.(value);
    const target = await fs.realpath(path.resolve(root, value));
    if (target !== root && !target.startsWith(root + path.sep)) throw Error('Outside root');
    return target;
  }
  const app = express();
  installMarkdownEditing(app, resolveFile, root);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const endpoint = file => origin + '/api/markdown?' + new URLSearchParams({path:file});
  const read = (file, headers={}) => fetch(endpoint(file), {headers});
  const current = async file => {
    const response = await read(file);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  const write = (file, content, revision, headers={}, body) => fetch(endpoint(file), {
    method:'PUT',
    headers:{'Content-Type':'application/json', Origin:origin, 'Sec-Fetch-Site':'same-origin',
      'X-Remote-Viewer':'markdown-editor', ...headers},
    body:body === undefined ? JSON.stringify({content, revision}) : body
  });

  await t.test('loads exact UTF-8, BOM, line endings and complete content despite a Range header', async () => {
    const response = await read('note.md', {Range:'bytes=0-5'});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    const data = await response.json();
    assert.equal(data.path, 'note.md');
    assert.equal(data.content, original);
    assert.equal(data.size, Buffer.byteLength(original));
    assert.equal(data.revision, hash(original));
    assert.ok(Number.isFinite(Date.parse(data.modifiedAt)));
    const unicode = await current(special);
    assert.equal(unicode.content, fixtures.get(special));
    assert.equal(unicode.revision, hash(fixtures.get(special)));
    assert.equal((await current('empty.markdown')).content, '');
  });

  await t.test('saves rich Markdown as plain UTF-8 and preserves ownership and permissions', async () => {
    const filename = path.join(root, 'note.md');
    await fs.chmod(filename, 0o640);
    const before = await fs.stat(filename);
    const old = await current('note.md');
    const content = '# 新文档\n\n**加粗** 与 *斜体*\n\n- [x] 完成\n\n| 名称 | 值 |\n| --- | --- |\n| 测试 | 42 |\n\n```js\nconsole.log("hello");\n```\n';
    const response = await write('note.md', content, old.revision);
    assert.equal(response.status, 200, await response.clone().text());
    const saved = await response.json();
    assert.equal(saved.revision, hash(content));
    assert.equal(saved.size, Buffer.byteLength(content));
    assert.equal(await fs.readFile(filename, 'utf8'), content);
    const after = await fs.stat(filename);
    assert.equal(after.mode & 0o7777, before.mode & 0o7777);
    assert.equal(after.uid, before.uid);
    assert.equal(after.gid, before.gid);
    assert.equal((await current('note.md')).revision, saved.revision);

    const noChange = await write('note.md', content, saved.revision);
    assert.equal(noChange.status, 200);
    await noChange.arrayBuffer();
    assert.equal((await fs.stat(filename)).ino, after.ino, 'Saving unchanged text must not replace the file');
    assert.equal((await fs.stat(filename)).mtimeMs, after.mtimeMs);
  });

  await t.test('rejects stale revisions after another program edits the file', async () => {
    const previous = await current('note.md');
    const replacement = '# 外部修改，不应被覆盖\n';
    await fs.writeFile(path.join(root, 'note.md'), replacement);
    const response = await write('note.md', '# stale editor', previous.revision);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'FILE_CHANGED');
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), replacement);
  });

  await t.test('serializes simultaneous saves so only one writer with a stale version succeeds', async () => {
    const previous = await current('note.md');
    const results = await Promise.all([
      write('note.md', '# window A', previous.revision),
      write('note.md', '# window B', previous.revision)
    ]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const bodies = await Promise.all(results.map(result => result.json()));
    const winner = results.findIndex(result => result.status === 200);
    const content = '# window ' + (winner === 0 ? 'A' : 'B');
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), content);
    assert.equal(bodies[winner].revision, hash(content));
    assert.equal(bodies[1 - winner].code, 'FILE_CHANGED');
  });

  await t.test('detects an external edit during staging and removes the unused temporary file', async () => {
    const previous = await current('note.md');
    let staged = false;
    resolving = async file => {
      if (file === 'note.md' && (await fs.readdir(root)).some(name => name.startsWith('.rv-markdown-'))) {
        resolving = null;
        staged = true;
        await fs.writeFile(path.join(root, file), '# changed while saving');
      }
    };
    try {
      const response = await write('note.md', '# stale staged content', previous.revision);
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, 'FILE_CHANGED');
      assert.equal(staged, true);
      assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), '# changed while saving');
      assert.ok(!(await fs.readdir(root)).some(name => name.startsWith('.rv-markdown-')));
    } finally { resolving = null; }
  });

  await t.test('rejects traversal, hidden paths, symlinks, unsupported extensions and missing files', async () => {
    for (const file of ['../outside.md', '/outside.md', path.join(temporary, 'outside.md'),
      'docs/../note.md', 'docs//x.md', 'docs/./x.md', '.secret.md', '.hidden/note.md',
      'note.md\0', 'docs\\note.md', 'not-markdown.txt']) {
      assert.equal((await read(file)).status, 400, file);
      assert.equal((await write(file, '# no', 'a'.repeat(64))).status, 400, file);
    }
    for (const file of ['outside-link.md', 'inside-link.md', 'linked-directory/说明 + # %2F.MARKDOWN', 'directory.md']) {
      assert.equal((await read(file)).status, 403, file);
      assert.equal((await write(file, '# no', 'a'.repeat(64))).status, 403, file);
    }
    assert.equal((await read('missing.md')).status, 404);
    assert.equal((await write('missing.md', '# no', 'a'.repeat(64))).status, 404);
    assert.equal(await fs.readFile(path.join(temporary, 'outside.md'), 'utf8'), '# outside');
    assert.equal((await fetch(origin + '/api/markdown')).status, 400);
    assert.equal((await fetch(origin + '/api/markdown?path=note.md&path=empty.markdown')).status, 400);
  });

  await t.test('refuses invalid encodings and never turns truncated previews into saved documents', async () => {
    for (const file of ['invalid.md', 'utf16.md', 'binary.md']) {
      const response = await read(file);
      assert.equal(response.status, 415, file);
      assert.equal((await response.json()).code, 'INVALID_ENCODING');
    }
    const big = await read('large.md');
    assert.equal(big.status, 413);
    assert.equal((await big.json()).code, 'FILE_TOO_LARGE');
    assert.equal((await write('large.md', '# partial preview', hash(fixtures.get('large.md')))).status, 413);
    assert.equal((await fs.stat(path.join(root, 'large.md'))).size, MAX_MARKDOWN_BYTES + 1);

    const old = await current('limit.md');
    const content = '中'.repeat(Math.floor(MAX_MARKDOWN_BYTES / 3)) + 'a'.repeat(MAX_MARKDOWN_BYTES % 3);
    assert.equal(Buffer.byteLength(content), MAX_MARKDOWN_BYTES);
    const exact = await write('limit.md', content, old.revision);
    assert.equal(exact.status, 200);
    const saved = await exact.json();
    assert.equal((await current('limit.md')).content, content);
    assert.equal((await write('limit.md', content + 'a', saved.revision)).status, 413);
    assert.equal((await fs.stat(path.join(root, 'limit.md'))).size, MAX_MARKDOWN_BYTES);
    for (const invalid of ['bad\0content', 'bad\uD800content']) {
      assert.equal((await write('limit.md', invalid, saved.revision)).status, 415);
    }
  });

  await t.test('same-origin JSON and a custom header are required, including on forwarded hosts', async () => {
    const old = await current('note.md');
    for (const headers of [
      {Origin:'https://other.example'}, {Origin:'null'}, {Origin:''},
      {'Sec-Fetch-Site':'cross-site'}, {'Sec-Fetch-Site':'same-site'},
      {'X-Remote-Viewer':''}, {'X-Remote-Viewer':'other'}
    ]) {
      assert.equal((await write('note.md', '# rejected', old.revision, headers)).status, 403, JSON.stringify(headers));
    }
    assert.equal((await write('note.md', '# rejected', old.revision, {'Content-Type':'text/plain'})).status, 415);
    assert.equal((await write('note.md', '# rejected', old.revision, {'Content-Type':'application/x-www-form-urlencoded'})).status, 415);
    // Node fetch owns the Host header, so use HTTP directly to simulate a forwarded public hostname.
    const forwarded = await new Promise((resolve, reject) => {
      const request = httpRequest(endpoint('note.md'), {method:'PUT', headers:{
        Host:'viewer.example:9443', Origin:'https://viewer.example:9443',
        'Content-Type':'application/json', 'Sec-Fetch-Site':'same-origin', 'X-Remote-Viewer':'markdown-editor'
      }}, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => resolve({status:response.statusCode, body:Buffer.concat(chunks).toString()}));
        response.on('error', reject);
      });
      request.on('error', reject);
      request.end(JSON.stringify({content:old.content, revision:old.revision}));
    });
    assert.equal(forwarded.status, 200, forwarded.body);
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), old.content);
  });

  await t.test('invalid JSON, missing versions, and read-only files fail without changing content', async () => {
    const old = await current('note.md');
    for (const body of ['{broken', 'null', '[]', JSON.stringify({content:'# no'}),
      JSON.stringify({content:123, revision:old.revision}),
      JSON.stringify({content:'# no', revision:'stale'})]) {
      const response = await write('note.md', null, null, {}, body);
      assert.equal(response.status, 400, body);
      assert.ok((await response.json()).error);
    }
    assert.equal(await fs.readFile(path.join(root, 'note.md'), 'utf8'), old.content);
    const readOnly = await current('read-only.md');
    const response = await write('read-only.md', '# changed', readOnly.revision);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'READ_ONLY');
    assert.equal(await fs.readFile(path.join(root, 'read-only.md'), 'utf8'), '# 只读');
    assert.ok(!(await fs.readdir(root)).some(name => name.startsWith('.rv-markdown-')));
    assert.ok(!(await fs.readdir(path.join(root, 'docs'))).some(name => name.startsWith('.rv-markdown-')));
  });
});
