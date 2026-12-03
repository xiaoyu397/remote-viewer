// Exercise real HTTP handlers and the bundled Python reader with generated files.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';

const project = fileURLToPath(new URL('..', import.meta.url));
const bundle = process.env.RV_TEST_BUNDLE ? path.resolve(process.env.RV_TEST_BUNDLE) : project;
const require = createRequire(path.join(bundle, 'package.json'));
const express = require('express');
const {installArchives} = await import(pathToFileURL(path.join(bundle, 'archive.mjs')));
const run = promisify(execFile);

const makeFixtures = String.raw`
import io, os, pathlib, struct, sys, tarfile, warnings, zipfile
warnings.filterwarnings('ignore', message='Duplicate name:')
root=pathlib.Path(sys.argv[1]); root.mkdir()
with zipfile.ZipFile(root/'sample.zip','w',zipfile.ZIP_DEFLATED) as archive:
    archive.writestr('docs/', '')
    archive.writestr('./docs/说明 + # %2F.txt', 'Hello 包内文件')
    archive.writestr('duplicate.txt', 'first')
    archive.writestr('duplicate.txt', 'second')
    archive.writestr('long.txt', 'x' * (2*1024*1024+37))
    archive.writestr('large.bin', b'\0' * (33*1024*1024))
    archive.writestr('page.html', '<script>window.archiveExecuted=true</script>')
    archive.writestr('empty.txt', '')
    archive.writestr('../outside.txt', 'blocked')
    archive.writestr('/absolute.txt', 'blocked')
    archive.writestr('C:\\outside.txt', 'blocked')
    archive.writestr('bad\r\nname.txt', 'blocked')
    link=zipfile.ZipInfo('symbolic-link'); link.create_system=3
    link.external_attr=0o120777 << 16; archive.writestr(link, '/etc/passwd')
with zipfile.ZipFile(root/'encrypted.zip','w') as archive:
    archive.writestr('secret.txt','secret')
encrypted=bytearray((root/'encrypted.zip').read_bytes())
for signature, offset in [(b'PK\x03\x04',6),(b'PK\x01\x02',8)]:
    at=encrypted.index(signature)+offset
    struct.pack_into('<H',encrypted,at,struct.unpack_from('<H',encrypted,at)[0] | 1)
(root/'encrypted.zip').write_bytes(encrypted)
for suffix, mode in [('tar','w'),('tar.gz','w:gz'),('tgz','w:gz'),('tar.bz2','w:bz2'),('tbz2','w:bz2'),('tar.xz','w:xz'),('txz','w:xz')]:
    with tarfile.open(root/('sample.'+suffix),mode) as archive:
        top=tarfile.TarInfo('./'); top.type=tarfile.DIRTYPE; archive.addfile(top)
        folder=tarfile.TarInfo('./docs'); folder.type=tarfile.DIRTYPE; archive.addfile(folder)
        for name, value in [('./docs/说明 + # %2F.txt','Hello 包内文件'),('duplicate.txt','first'),('duplicate.txt','second'),('../outside.txt','blocked')]:
            item=tarfile.TarInfo(name); data=value.encode('utf-8'); item.size=len(data)
            archive.addfile(item,io.BytesIO(data))
        symbolic=tarfile.TarInfo('symbolic-link'); symbolic.type=tarfile.SYMTYPE
        symbolic.linkname='/etc/passwd'; archive.addfile(symbolic)
        hard=tarfile.TarInfo('hard-link'); hard.type=tarfile.LNKTYPE
        hard.linkname='docs/说明 + # %2F.txt'; archive.addfile(hard)
        fifo=tarfile.TarInfo('named-pipe'); fifo.type=tarfile.FIFOTYPE; archive.addfile(fifo)
with tarfile.open(root/'invalid-name.tar','w',format=tarfile.GNU_FORMAT,encoding='utf-8',errors='surrogateescape') as archive:
    item=tarfile.TarInfo('invalid-\udcff.txt'); item.size=4
    archive.addfile(item,io.BytesIO(b'name'))
with zipfile.ZipFile(root/'many.zip','w') as archive:
    for i in range(10001): archive.writestr('item-%05d.txt' % i,'')
(root/'broken.zip').write_bytes(b'not an archive')
(root/'unsupported.rar').write_bytes(b'unsupported')
(root/'.hidden.zip').write_bytes((root/'sample.zip').read_bytes())
(root.parent/'outside.zip').write_bytes((root/'sample.zip').read_bytes())
(root/'outside-link.zip').symlink_to(root.parent/'outside.zip')
`;

test('archive previews read bounded members without extracting or escaping the data root', {timeout:90000}, async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-archive-'));
  const root = path.join(tmp, 'data');
  t.after(() => fs.rm(tmp, {recursive:true, force:true}));
  await run(process.env.ARCHIVE_PYTHON || 'python3', ['-I', '-c', makeFixtures, root], {timeout:30000});
  const initialFiles = (await fs.readdir(root)).sort();
  async function resolveFile(value) {
    if (typeof value !== 'string') throw Error('Invalid path');
    const target = await fs.realpath(path.resolve(root, value));
    if (target !== root && !target.startsWith(root + path.sep)) throw Error('Outside root');
    return target;
  }
  const app = express();
  installArchives(app, resolveFile, root);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const list = async file => {
    const response = await fetch(origin + '/api/archive?' + new URLSearchParams({path:file}));
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  const read = (file, listing, entry, mode='file', extra={}) => fetch(origin + '/api/archive/file?' + new URLSearchParams({
    path:file, entry:String(entry.id), revision:listing.revision, mode, ...extra
  }));

  await t.test('ZIP directory metadata, Unicode paths and duplicate names are exact', async () => {
    const listing = await list('sample.zip');
    assert.equal(listing.format, 'ZIP');
    assert.equal(listing.truncated, false);
    assert.deepEqual(listing.limits, {entries:10000, text:2097152, member:33554432});
    const text = listing.entries.find(e => e.name === 'docs/说明 + # %2F.txt');
    assert.equal(text.blocked, null);
    assert.equal(typeof text.compressedSize, 'number');
    assert.equal(await (await read('sample.zip', listing, text, 'text')).text(), 'Hello 包内文件');
    const copies = listing.entries.filter(e => e.name === 'duplicate.txt');
    assert.equal(copies.length, 2);
    assert.notEqual(copies[0].id, copies[1].id);
    assert.equal(await (await read('sample.zip', listing, copies[0])).text(), 'first');
    assert.equal(await (await read('sample.zip', listing, copies[1])).text(), 'second');
    const empty = listing.entries.find(e => e.name === 'empty.txt');
    assert.equal((await (await read('sample.zip', listing, empty)).arrayBuffer()).byteLength, 0);
    const folder = listing.entries.find(e => e.directory);
    assert.equal((await read('sample.zip', listing, folder)).status, 400);
  });

  await t.test('TAR and gzip, bzip2, xz variants read regular files and refuse links', async () => {
    for (const suffix of ['tar','tar.gz','tgz','tar.bz2','tbz2','tar.xz','txz']) {
      const file = 'sample.' + suffix;
      const listing = await list(file);
      const text = listing.entries.find(e => e.name === 'docs/说明 + # %2F.txt');
      assert.equal(await (await read(file, listing, text, 'text')).text(), 'Hello 包内文件', suffix);
      const copies = listing.entries.filter(e => e.name === 'duplicate.txt');
      assert.equal(await (await read(file, listing, copies[1])).text(), 'second', suffix);
      for (const name of ['../outside.txt','symbolic-link','hard-link','named-pipe']) {
        const entry = listing.entries.find(e => e.name === name);
        assert.ok(entry.blocked, name);
        assert.equal((await read(file, listing, entry)).status, 403, suffix + ':' + name);
      }
    }
  });

  await t.test('unsafe ZIP entries and encrypted members cannot be read', async () => {
    const listing = await list('sample.zip');
    const blocked = listing.entries.filter(e => e.blocked);
    assert.equal(blocked.length, 5);
    for (const entry of blocked) assert.equal((await read('sample.zip', listing, entry)).status, 403);
    const encrypted = await list('encrypted.zip');
    assert.match(encrypted.entries[0].blocked, /加密/);
    assert.equal((await read('encrypted.zip', encrypted, encrypted.entries[0])).status, 403);
  });

  await t.test('text previews truncate, file reads enforce limits, and HTML remains inert', async () => {
    const listing = await list('sample.zip');
    const text = listing.entries.find(e => e.name === 'long.txt');
    const preview = await read('sample.zip', listing, text, 'text');
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get('x-archive-truncated'), '1');
    assert.equal((await preview.arrayBuffer()).byteLength, 2097152);
    const big = listing.entries.find(e => e.name === 'large.bin');
    assert.equal((await read('sample.zip', listing, big)).status, 413);
    const html = listing.entries.find(e => e.name === 'page.html');
    const document = await read('sample.zip', listing, html, 'text');
    assert.match(document.headers.get('content-type'), /^text\/plain/);
    assert.equal(document.headers.get('x-content-type-options'), 'nosniff');
    assert.match(document.headers.get('content-security-policy'), /sandbox/);
    assert.match(await document.text(), /<script>/);
    const downloaded = await read('sample.zip', listing, html, 'file', {download:'1'});
    assert.match(downloaded.headers.get('content-disposition'), /^attachment/);
    assert.equal(downloaded.headers.get('content-type'), 'application/octet-stream');
    await downloaded.arrayBuffer();
  });

  await t.test('entry limits, malformed files and filesystem access checks return explicit errors', async () => {
    const many = await list('many.zip');
    assert.equal(many.entries.length, 10000);
    assert.equal(many.truncated, true);
    for (const file of ['../outside.zip','outside-link.zip','.hidden.zip','unsupported.rar','missing.zip']) {
      const response = await fetch(origin + '/api/archive?' + new URLSearchParams({path:file}));
      assert.equal(response.status, 400, file);
    }
    const broken = await fetch(origin + '/api/archive?path=broken.zip');
    assert.equal(broken.status, 422);
    assert.match((await broken.json()).error, /损坏/);
    const invalid = await fetch(origin + '/api/archive/file?path=sample.zip&entry=-1&revision=no');
    assert.equal(invalid.status, 400);
  });

  await t.test('changed archives reject stale member IDs and malformed Unicode names download safely', async () => {
    const before = await list('sample.zip');
    const entry = before.entries.find(e => e.name === 'duplicate.txt');
    const future = new Date(Date.now() + 5000);
    await fs.utimes(path.join(root, 'sample.zip'), future, future);
    assert.equal((await read('sample.zip', before, entry)).status, 409);
    const after = await list('sample.zip');
    assert.notEqual(before.revision, after.revision);
    assert.equal(await (await read('sample.zip', after, entry)).text(), 'first');
    const unusual = await list('invalid-name.tar');
    const response = await read('invalid-name.tar', unusual, unusual.entries[0], 'file', {download:'1'});
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition'), /^attachment/);
    assert.equal(await response.text(), 'name');
  });

  await t.test('missing Python gives a setup hint and reading leaves archive contents on disk unchanged', async () => {
    const original = process.env.ARCHIVE_PYTHON;
    process.env.ARCHIVE_PYTHON = path.join(tmp, 'missing-python');
    try {
      const response = await fetch(origin + '/api/archive?path=sample.zip');
      assert.equal(response.status, 503);
      assert.match((await response.json()).error, /ARCHIVE_PYTHON/);
    } finally {
      if (original === undefined) delete process.env.ARCHIVE_PYTHON;
      else process.env.ARCHIVE_PYTHON = original;
    }
    assert.deepEqual((await fs.readdir(root)).sort(), initialFiles);
    await assert.rejects(fs.stat(path.join(tmp, 'outside.txt')), {code:'ENOENT'});
    await assert.rejects(fs.stat(path.join(root, 'docs')), {code:'ENOENT'});
  });
});
