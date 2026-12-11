import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileLocation, filePreviewURL} from '../file-links.js';

test('preview URLs round-trip filenames exactly without interpreting them as URLs', () => {
  for (const file of ['outputs/scene.ply', '实验/中文 + # ? & % %2F.txt', 'set/a\\b.txt', 'images/360°.png']) {
    const href = filePreviewURL('https://viewer.example/?theme=dark#old', {file, folder:'实验 + %2F', pano:true});
    const link = new URL(href);
    assert.equal(link.origin, 'https://viewer.example');
    assert.equal(link.pathname, '/');
    assert.equal(link.searchParams.get('theme'), 'dark');
    assert.equal(link.hash, '');
    assert.deepEqual(readFileLocation(href), {file, folder:'实验 + %2F', pano:true});
  }
});

test('closing the file removes file and panorama state while preserving the workspace', () => {
  const href = filePreviewURL('https://viewer.example/?file=a.txt&pano=1&folder=old', {folder:'outputs'});
  assert.deepEqual(readFileLocation(href), {file:null, folder:'outputs', pano:false});
  assert.equal(new URL(href).searchParams.has('file'), false);
  assert.equal(new URL(href).searchParams.has('pano'), false);
  assert.deepEqual(readFileLocation('https://viewer.example/'), {file:null, folder:'', pano:false});
});

test('invalid paths are rejected before creating file requests', () => {
  for (const path of ['/absolute.txt', '../outside.txt', 'a/../b.txt', '.hidden/file.txt', 'a//b.txt', 'a\0b.txt']) {
    for (const key of ['file', 'folder']) {
      const href = new URL('https://viewer.example/');
      href.searchParams.set(key, path);
      assert.throws(() => readFileLocation(href.href), /相对路径/);
    }
  }
});

test('explicit hidden path support never allows traversal',()=>{
  assert.equal(readFileLocation('https://viewer.example/?file=.env',{allowHidden:true}).file,'.env');
  assert.throws(()=>readFileLocation('https://viewer.example/?file=../x',{allowHidden:true}),/相对路径/);
});
