import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {installAuth} from '../auth.mjs';

const serverFile = process.env.RV_TEST_BUNDLE
  ? path.join(process.env.RV_TEST_BUNDLE, 'server.mjs')
  : fileURLToPath(new URL('../server.mjs', import.meta.url));

test('public listener requires a token and TLS', () => {
  for (const host of ['0.0.0.0', '::', '192.0.2.1']) {
    assert.throws(() => installAuth(null, {host, tls:true}), /RV_ACCESS_TOKEN/);
    assert.throws(() => installAuth(null, {host, token:'x'.repeat(32)}), /HTTPS/);
  }
  assert.throws(() => installAuth(null, {host:'localhost', token:''}), /RV_ACCESS_TOKEN/);
});

test('token login protects the viewer, APIs and byte ranges over HTTPS', {timeout:30000}, async t => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'rv-auth-'));
  t.after(() => fs.rm(tmp, {recursive:true, force:true}));
  const root = path.join(tmp, 'data'), cert = path.join(tmp,'cert.pem'), key = path.join(tmp,'key.pem');
  await fs.mkdir(root);
  await fs.writeFile(path.join(root,'sample.txt'),'hello');
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-out',cert,'-keyout',key], {stdio:'ignore'});
  const ca = await fs.readFile(cert);
  const token = randomBytes(32).toString('hex');
  const child = spawn(process.execPath, [serverFile,'--root',root,'--port','0','--host','0.0.0.0',
    '--tls-cert',cert,'--tls-key',key], {env:{...process.env,RV_ACCESS_TOKEN:token}, stdio:['ignore','pipe','inherit']});
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child,'close'); child.kill(); await closed;
    }
  });
  let origin;
  for await (const line of createInterface({input:child.stdout})) {
    const match = /^GS Viewer: https:\/\/0\.0\.0\.0:(\d+)/.exec(line);
    if (match) { origin = 'https://127.0.0.1:'+match[1]; break; }
  }
  assert.ok(origin,'HTTPS listener started');
  function request(route, {method='GET', headers={}, body}={}) {
    return new Promise((resolve,reject) => {
      const req = https.request(origin+route, {ca,method,headers}, res => {
        let text = '';
        res.setEncoding('utf8').on('data', chunk => text+=chunk);
        res.on('end', () => resolve({status:res.statusCode, headers:res.headers, text}));
      });
      req.on('error',reject).end(body);
    });
  }
  for (const [route,method] of [['/api/list','GET'],['/model/sample.txt','HEAD'],['/api/gpu/sessions','POST'],
    ['/api/video/convert','POST'],['/api/checkpoint','GET'],['/api/update/status','GET'],['/assets/test.js','GET']]) {
    assert.equal((await request(route,{method})).status,401,route);
  }
  assert.equal((await request('/')).headers.location,'/auth/login');
  const loginForm = await request('/auth/login');
  assert.match(loginForm.text,/访问 Token/);
  // Browsers need a same-origin Referer policy to include Origin when posting the form.
  assert.equal(loginForm.headers['referrer-policy'],'same-origin');
  const form = {method:'POST', headers:{'content-type':'application/x-www-form-urlencoded',origin}};
  assert.equal((await request('/auth/login',{...form,body:'token=wrong'})).status,401);
  const login = await request('/auth/login',{...form,body:'token='+token});
  assert.equal(login.status,303);
  const rawCookie = login.headers['set-cookie'][0];
  for (const attribute of ['HttpOnly','Secure','SameSite=Strict']) assert.ok(rawCookie.includes(attribute));
  assert.ok(!rawCookie.includes(token));
  const headers = {cookie:rawCookie.split(';')[0]};
  for (const route of ['/','/model.html','/pano.html','/api/list','/api/gpu','/api/update/status']) {
    assert.equal((await request(route,{headers})).status,200,route);
  }
  const bytes = await request('/model/sample.txt',{headers:{...headers,Range:'bytes=0-1'}});
  assert.equal(bytes.status,206);
  assert.equal(bytes.text,'he');
  assert.match(bytes.headers['cache-control'],/no-store/);
  assert.equal((await request('/auth/logout',{method:'POST',headers:{...headers, origin:'https://example.invalid'}})).status,403);
  assert.equal((await request('/auth/logout',{method:'POST',headers:{...headers,origin}})).status,303);
  assert.equal((await request('/api/list',{headers})).status,401);
  assert.equal((await request('/api/list?token='+token)).status,401);
  assert.match((await request('/api/list',{headers:{Authorization:'Bearer '+token}})).text,/sample.txt/);
});
