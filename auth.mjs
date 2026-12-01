import express from 'express';
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';

const cookieName = '__Host-rv_session';
const lifetime = 12 * 60 * 60 * 1000;
const cookieOptions = {httpOnly:true, secure:true, sameSite:'strict', path:'/'};
const digest = value => createHash('sha256').update(value).digest();

function loginPage(error = '') {
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 · Remote Viewer</title>
<style>
:root{color-scheme:light dark;font:16px/1.5 system-ui,sans-serif}
body{margin:0;min-height:100dvh;display:grid;place-items:center;background:Canvas;color:CanvasText}
main{width:min(22rem,calc(100% - 3rem))}h1{margin:0;font-size:1.65rem}p{margin:.4rem 0 1.5rem}
form{display:grid;gap:.5rem}input,button{font:inherit;padding:.65rem;border-radius:6px}
input{border:1px solid GrayText}button{margin-top:.5rem;background:#0969da;color:white;border:0;cursor:pointer}
</style>
<main><h1>Remote Viewer</h1><p>输入访问 Token 以浏览文件。</p>
<form method="post" action="/auth/login"><label for="token">访问 Token</label>
<input id="token" name="token" type="password" autocomplete="current-password" required autofocus maxlength="256">
${error && '<span role="alert">'+error+'</span>'}<button>登录</button></form></main></html>`;
}

export function installAuth(app, {token, host, tls}) {
  const local = ['127.0.0.1', '::1', 'localhost'].includes(host);
  if (!local && (!token || !tls)) {
    throw Error('对外监听需要 RV_ACCESS_TOKEN 和 HTTPS（--tls-cert 与 --tls-key）。');
  }
  if (token === undefined) {
    app.get('/auth/status', (_req, res) => res.set('Cache-Control','no-store').json({session:false}));
    return;
  }
  if (!/^[A-Za-z0-9._~-]{32,256}$/.test(token)) {
    throw Error('RV_ACCESS_TOKEN 需要 32 至 256 个字母、数字或 . _ ~ - 字符，可用 openssl rand -hex 32 生成。');
  }
  const expected = digest(token);
  const validToken = value => typeof value === 'string' && timingSafeEqual(digest(value), expected);
  const sessions = new Map();
  function sessionId(req) {
    for (const cookie of (req.headers.cookie || '').split(';')) {
      if (cookie.trim().startsWith(cookieName+'=')) return cookie.trim().slice(cookieName.length+1);
    }
  }
  app.use((req, res, next) => {
    res.set('Cache-Control','private, no-store');
    if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
      const origin = req.get('Origin');
      if ((origin && !['http://'+req.get('Host'),'https://'+req.get('Host')].includes(origin))
          || ['cross-site','same-site'].includes(req.get('Sec-Fetch-Site'))) return res.sendStatus(403);
    }
    next();
  });
  function showLogin(res, status = 200, error) {
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.set('Referrer-Policy','no-referrer').status(status).send(loginPage(error));
  }
  app.get('/auth/login', (_req, res) => showLogin(res));
  app.post('/auth/login', express.urlencoded({extended:false, limit:'1kb', parameterLimit:1}), (req, res) => {
    if (!validToken(req.body?.token)) return showLogin(res, 401, 'Token 无效，请重新输入。');
    const now = Date.now();
    for (const [id, expiry] of sessions) if (expiry <= now) sessions.delete(id);
    sessions.delete(sessionId(req));
    if (sessions.size >= 1024) return showLogin(res, 503, '登录会话已满，请稍后再试。');
    const id = randomBytes(32).toString('hex');
    sessions.set(id, now+lifetime);
    res.cookie(cookieName, id, {...cookieOptions, maxAge:lifetime}).redirect(303, '/');
  });
  app.use((req, res, next) => {
    const auth = req.get('Authorization');
    const id = sessionId(req);
    res.locals.session = sessions.get(id) > Date.now();
    if (auth ? validToken(/^Bearer (\S+)$/i.exec(auth)?.[1]) : res.locals.session) return next();
    if (req.method === 'GET' && ['/', '/index.html','/model.html','/pano.html'].includes(req.path)) {
      return res.redirect(303, '/auth/login');
    }
    res.set('WWW-Authenticate','Bearer realm="Remote Viewer"').status(401).json({error:'请先登录 Remote Viewer。'});
  });
  app.get('/auth/status', (_req, res) => res.json({session:res.locals.session}));
  app.post('/auth/logout', (req, res) => {
    sessions.delete(sessionId(req));
    res.clearCookie(cookieName, cookieOptions).redirect(303,'/auth/login');
  });
}
