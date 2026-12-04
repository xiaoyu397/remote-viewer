// Exercise the real HTTP boundary and restricted PyTorch reader, not reader mocks.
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
const {installCheckpoints} = await import(pathToFileURL(path.join(bundle, 'checkpoint.mjs')));
const run = promisify(execFile);

test('checkpoint previews expose bounded metadata and exact tensor windows', {timeout:240000}, async t => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rv-checkpoint-'));
  const root = path.join(temporary, 'data');
  t.after(() => fs.rm(temporary, {recursive:true, force:true}));
  // A missing or old PyTorch environment is a failed test, never a silent skip.
  await run(process.env.CHECKPOINT_PYTHON || 'python3', ['-I',
    path.join(project, 'tests/checkpoint-fixtures.py'), root], {timeout:60000});
  async function resolveFile(value) {
    if (typeof value !== 'string') throw Error('Invalid path');
    const target = await fs.realpath(path.resolve(root, value));
    if (target !== root && !target.startsWith(root + path.sep)) throw Error('Outside root');
    return target;
  }
  const app = express();
  installCheckpoints(app, resolveFile, root);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(done => { server.close(done); server.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const listResponse = file => fetch(origin + '/api/checkpoint?' + new URLSearchParams({path:file}));
  async function list(file) {
    const response = await listResponse(file);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    assert.match(response.headers.get('cache-control'), /no-store/);
    return data;
  }
  const read = (file, metadata, row, options={}) => fetch(origin + '/api/checkpoint/slice?' + new URLSearchParams({
    path:file, selection:JSON.stringify({path:row.path, revision:metadata.revision, ...options})
  }));
  async function values(file, metadata, row, options={}) {
    const response = await read(file, metadata, row, options);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    assert.match(response.headers.get('cache-control'), /no-store/);
    return data;
  }
  const sample = await list('sample.torch');
  const row = name => {
    const item = sample.rows.find(value => value.name === name);
    assert.ok(item, 'Missing fixture tensor: ' + name);
    return item;
  };

  await t.test('metadata includes containers, scalars, tensors and unambiguous selectors', async () => {
    assert.match(sample.revision, /^[a-f0-9]{64}$/);
    assert.equal(sample.truncated, false);
    assert.deepEqual(sample.limits, {nodes:10000, values:4096, dimension:128});
    assert.equal(sample.tree.kind, 'dict');
    assert.ok(sample.tree.children.some(item => item.kind === 'scalar'));
    assert.ok(sample.tree.children.some(item => item.kind === 'dict'));
    assert.deepEqual(row('matrix').shape, [3, 4]);
    assert.equal(row('matrix').dtype, 'float32');
    assert.equal(row('matrix').elements, '12');
    assert.equal(row('large_view').elements, '1000000000000');
    assert.equal(row('complex').previewable, false);
    assert.ok(row('complex').reason);
    const selectors = sample.rows.map(item => JSON.stringify(item.path));
    assert.equal(new Set(selectors).size, selectors.length, 'Dotted and integer keys cannot collide');
    const literal = sample.rows.find(item => JSON.stringify(item.path) === '[4]');
    const nested = sample.rows.find(item => JSON.stringify(item.path) === '[5,0]');
    assert.ok(literal && nested);
    assert.deepEqual((await values('sample.torch', sample, literal)).values, [[111]]);
    assert.deepEqual((await values('sample.torch', sample, nested)).values, [[222]]);
  });

  await t.test('.pt and .pth preserve root tensors and weight dictionaries', async () => {
    const vector = await list('root.pt');
    assert.deepEqual(vector.rows[0].path, []);
    assert.deepEqual(vector.rows[0].shape, [5]);
    assert.deepEqual((await values('root.pt', vector, vector.rows[0], {colStart:2, cols:2})).values, [[2, 3]]);
    const weights = await list('state.pth');
    assert.equal(weights.rows.length, 2);
    assert.ok(weights.rows.some(item => item.name === 'layer.weight'));
    const scalars = await list('scalars.torch');
    assert.deepEqual(scalars.rows, []);
    assert.equal(scalars.tree.kind, 'dict');
  });

  await t.test('matrix offsets and arbitrary display axes use the correct tensor coordinates', async () => {
    const matrix = await values('sample.torch', sample, row('matrix'), {
      rowStart:1, colStart:1, rows:2, cols:3
    });
    assert.deepEqual(matrix.values, [[5, 6, 7], [9, 10, 11]]);
    assert.equal(matrix.stats.count, 6);
    assert.equal(matrix.stats.min, 5);
    assert.equal(matrix.stats.max, 11);
    assert.ok(Math.abs(matrix.stats.mean - 8) < 1e-12);
    const volume = await values('sample.torch', sample, row('volume'), {
      axes:[2, 0], indices:[0, 1, 0], rowStart:1, rows:2, cols:2
    });
    assert.deepEqual(volume.values, [[5, 17], [6, 18]]);
    assert.deepEqual(volume.axes, [2, 0]);
  });

  await t.test('scalars, empty dimensions, nonfinite values and exact int64 remain valid JSON', async () => {
    assert.deepEqual((await values('sample.torch', sample, row('scalar'))).values, [[9.25]]);
    const empty = await values('sample.torch', sample, row('empty'));
    assert.deepEqual(empty.values, []);
    assert.equal(empty.stats.count, 0);
    const special = await values('sample.torch', sample, row('nonfinite'));
    assert.deepEqual(special.values, [['NaN', 'Infinity'], ['-Infinity', 2.5]]);
    assert.equal(special.stats.count, 4);
    assert.equal(special.stats.finite, 1);
    assert.equal(special.stats.nan, 1);
    assert.equal(special.stats.positiveInfinity, 1);
    assert.equal(special.stats.negativeInfinity, 1);
    assert.equal(special.stats.mean, 2.5);
    assert.deepEqual((await values('sample.torch', sample, row('int64'))).values,
      [['1152921504606846976', '-1152921504606846976']]);
  });

  await t.test('logical trillion-element views and small legacy files stay bounded', async () => {
    const huge = await values('sample.torch', sample, row('large_view'), {
      rowStart:999_998, colStart:999_998, rows:2, cols:2
    });
    assert.deepEqual(huge.values, [[3, 3], [3, 3]]);
    assert.equal(huge.stats.count, 4);
    const legacy = await list('legacy.pt');
    assert.deepEqual((await values('legacy.pt', legacy, legacy.rows[0])).values, [[0, 1, 2], [3, 4, 5]]);
    const many = await list('many.torch');
    assert.equal(many.truncated, true);
    assert.ok(many.tree.children.length < 10020);
  });

  await t.test('invalid windows, axes, selectors and envelopes are rejected', async () => {
    for (const extra of [
      {axes:[0, 0]}, {axes:[0, 3]}, {indices:[0]}, {indices:[-1, 0]},
      {rowStart:-1}, {rowStart:3}, {rows:129}, {rows:128, cols:128},
      {path:[0]}, {path:[99999]}, {path:['matrix']}, {revision:'bad'}
    ]) {
      const response = await read('sample.torch', sample, row('matrix'), extra);
      assert.equal(response.status, 400, JSON.stringify(extra) + ': ' + await response.text());
    }
    const malformed = await fetch(origin + '/api/checkpoint/slice?' + new URLSearchParams({path:'sample.torch', selection:'{'}));
    assert.equal(malformed.status, 400);
  });

  await t.test('replaced files invalidate selectors and unsafe or unsupported checkpoints never execute', async () => {
    const changed = await list('changed.torch');
    await fs.appendFile(path.join(root, 'changed.torch'), 'changed');
    assert.equal((await read('changed.torch', changed, changed.rows[0])).status, 409);
    for (const file of ['broken.torch', 'unsafe.torch', 'script.torch']) {
      const response = await listResponse(file);
      assert.equal(response.status, 422, file + ': ' + await response.text());
    }
    const sparse = await listResponse('sparse.torch');
    const sparseData = await sparse.json();
    // Sparse metadata is supported by some versions and intentionally rejected
    // where PyTorch's safety checks need allocated storage. Never densify it.
    assert.ok([200, 422].includes(sparse.status), JSON.stringify(sparseData));
    if (sparse.status === 200) assert.equal(sparseData.rows[0].previewable, false);
    else assert.ok(sparseData.error);
    await assert.rejects(fs.access(path.join(root, 'executed-marker')), {code:'ENOENT'});
  });

  await t.test('hidden files, non-checkpoints, directories and escaping symlinks stay inaccessible', async () => {
    for (const file of ['.hidden.torch', 'normal.txt', 'folder.torch', '../outside.torch', 'outside-link.torch']) {
      assert.equal((await listResponse(file)).status, 400, file);
    }
    const previous = process.env.CHECKPOINT_PYTHON;
    process.env.CHECKPOINT_PYTHON = path.join(temporary, 'missing-python');
    try {
      const response = await listResponse('sample.torch');
      assert.equal(response.status, 503);
      assert.match((await response.json()).error, /CHECKPOINT_PYTHON/);
    } finally {
      if (previous === undefined) delete process.env.CHECKPOINT_PYTHON;
      else process.env.CHECKPOINT_PYTHON = previous;
    }
  });
});
