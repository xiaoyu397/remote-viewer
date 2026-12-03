import express from 'express';
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';

export const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;

function failure(status, message, code) {
  return Object.assign(new Error(message), {status, publicCode:code});
}

function changed() {
  return failure(409, '文件已被其他窗口或程序修改，请先保留当前内容，再重新加载文件。', 'FILE_CHANGED');
}

function revision(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function sameSnapshot(a, b) {
  return ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'gid'].every(key => a[key] === b[key]);
}

function metadata(snapshot) {
  return {revision:snapshot.revision, size:snapshot.bytes.length, modifiedAt:snapshot.stat.mtime.toISOString()};
}

// Write through a dedicated JSON endpoint: the read-only /model route never accepts writes.
export function installMarkdownEditing(app, resolve, root) {
  const api = express.Router();
  const pending = new Map();

  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });

  function requestedPath(value) {
    if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\\') ||
        path.isAbsolute(value) || value.split('/').some(part => !part || part.startsWith('.')) ||
        !/\.(?:md|markdown)$/i.test(value)) {
      throw failure(400, '只能编辑服务器根目录内的可见 .md 或 .markdown 文件。', 'INVALID_PATH');
    }
    return value;
  }

  async function checkedFile(relative) {
    let current = root;
    // Reject symlink components as well as symlink files, even if they resolve inside root.
    const parts = relative.split('/');
    for (let index = 0; index < parts.length; index++) {
      current = path.join(current, parts[index]);
      const info = await fs.lstat(current);
      if (info.isSymbolicLink() || (index < parts.length - 1 ? !info.isDirectory() : !info.isFile())) {
        throw failure(403, '不支持编辑符号链接或非普通文件。', 'UNSAFE_FILE');
      }
    }
    const file = await resolve(relative);
    const local = path.relative(root, file);
    if (file !== current || !local || path.isAbsolute(local) || local.split(path.sep).some(part => part.startsWith('.'))) {
      throw failure(403, '文件必须位于服务器根目录内。', 'UNSAFE_FILE');
    }
    return file;
  }

  async function readSnapshot(relative) {
    const file = await checkedFile(relative);
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
      const before = await handle.stat({bigint:true});
      if (!before.isFile()) throw failure(403, '只能编辑普通 Markdown 文件。', 'UNSAFE_FILE');
      if (before.size > BigInt(MAX_MARKDOWN_BYTES)) {
        throw failure(413, '在线编辑仅支持不超过 2 MiB 的完整 Markdown 文件，请下载后编辑。', 'FILE_TOO_LARGE');
      }
      // The extra byte detects growth while reading without ever allocating an unbounded buffer.
      const buffer = Buffer.alloc(MAX_MARKDOWN_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const {bytesRead} = await handle.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > MAX_MARKDOWN_BYTES) {
        throw failure(413, '在线编辑仅支持不超过 2 MiB 的完整 Markdown 文件，请下载后编辑。', 'FILE_TOO_LARGE');
      }
      const after = await handle.stat({bigint:true});
      if (!sameSnapshot(before, after)) throw changed();
      const bytes = buffer.subarray(0, length);
      let content;
      try { content = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes); }
      catch { throw failure(415, '文件不是有效的 UTF-8 文本，请转换编码后再编辑。', 'INVALID_ENCODING'); }
      if (content.includes('\0')) throw failure(415, '文件包含二进制内容，不能作为 Markdown 编辑。', 'INVALID_ENCODING');
      return {file, bytes, content, stat:after, revision:revision(bytes)};
    } finally { await handle.close(); }
  }

  async function exclusive(file, action) {
    const job = (pending.get(file) || Promise.resolve()).catch(() => {}).then(action);
    pending.set(file, job);
    try { return await job; }
    finally { if (pending.get(file) === job) pending.delete(file); }
  }

  function report(res, error) {
    const status = error.status || (['EACCES', 'EPERM', 'EROFS'].includes(error.code) ? 403
      : error.code === 'ENOENT' ? 404 : ['ENOTDIR', 'EISDIR', 'ELOOP'].includes(error.code) ? 403 : 500);
    const message = error.status ? error.message : status === 403 ? '没有编辑此文件或所在文件夹的权限。'
      : status === 404 ? '文件不存在，请刷新目录后重试。' : '读取或保存 Markdown 失败，请稍后重试。';
    res.status(status).json({error:message, ...(error.publicCode ? {code:error.publicCode} : {})});
  }

  api.get('/', async (req, res) => {
    try {
      const relative = requestedPath(req.query.path);
      const snapshot = await readSnapshot(relative);
      res.json({path:relative, content:snapshot.content, ...metadata(snapshot)});
    } catch (error) { report(res, error); }
  });

  function authorizeWrite(req, res, next) {
    const origin = req.get('origin'), authority = req.get('host'), site = req.get('sec-fetch-site');
    const sameOrigin = authority && (origin === 'http://' + authority || origin === 'https://' + authority);
    if (!sameOrigin || (site && site !== 'same-origin') || req.get('x-remote-viewer') !== 'markdown-editor') {
      return res.status(403).json({error:'请从 Remote Viewer 的编辑界面保存文件。', code:'INVALID_ORIGIN'});
    }
    if (!req.is('application/json')) {
      return res.status(415).json({error:'保存请求必须为 JSON。', code:'INVALID_CONTENT_TYPE'});
    }
    next();
  }

  // JSON escaping can expand a valid two-MiB document by up to six times.
  api.put('/', authorizeWrite, express.json({limit:MAX_MARKDOWN_BYTES * 6 + 1024, inflate:false}), async (req, res) => {
    try {
      const relative = requestedPath(req.query.path);
      const {content, revision:expected} = req.body || {};
      if (typeof content !== 'string' || typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
        throw failure(400, '保存请求缺少完整 Markdown 内容或文件版本，请重新打开编辑器。', 'INVALID_REQUEST');
      }
      if (!content.isWellFormed() || content.includes('\0')) {
        throw failure(415, 'Markdown 内容必须是有效的 UTF-8 文本。', 'INVALID_ENCODING');
      }
      const bytes = Buffer.from(content, 'utf8');
      if (bytes.length > MAX_MARKDOWN_BYTES) {
        throw failure(413, 'Markdown 超过 2 MiB 在线编辑限制，请缩减内容或下载后编辑。', 'FILE_TOO_LARGE');
      }
      const file = await checkedFile(relative);
      const saved = await exclusive(file, async () => {
        const previous = await readSnapshot(relative);
        if (previous.file !== file || previous.revision !== expected) throw changed();
        // Replacing a read-only file merely because its directory is writable would be surprising.
        if ((previous.stat.mode & 0o222n) === 0n) throw failure(403, '此 Markdown 文件为只读，无法保存。', 'READ_ONLY');
        await fs.access(file, constants.W_OK);
        if (bytes.equals(previous.bytes)) return metadata(previous);

        const temporary = path.join(path.dirname(file), '.rv-markdown-' + randomUUID() + '.tmp');
        let handle, staged = false;
        try {
          handle = await fs.open(temporary, 'wx', 0o600);
          staged = true;
          await handle.writeFile(bytes);
          const owner = await handle.stat({bigint:true});
          if (owner.uid !== previous.stat.uid || owner.gid !== previous.stat.gid) {
            await handle.chown(Number(previous.stat.uid), Number(previous.stat.gid));
          }
          await handle.chmod(Number(previous.stat.mode & 0o7777n));
          await handle.sync();
          const savedStat = await handle.stat({bigint:true});
          await handle.close();
          handle = null;

          // Recheck immediately before replacement to detect external edits made during staging.
          const latest = await readSnapshot(relative);
          if (latest.file !== file || latest.revision !== previous.revision || !sameSnapshot(previous.stat, latest.stat)) {
            throw changed();
          }
          await fs.rename(temporary, file);
          staged = false;
          return metadata({bytes, stat:savedStat, revision:revision(bytes)});
        } finally {
          await handle?.close();
          if (staged) await fs.unlink(temporary).catch(() => {});
        }
      });
      res.json(saved);
    } catch (error) { report(res, error); }
  });

  api.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.type === 'entity.too.large' ? 413 : error.status === 415 ? 415 : 400;
    res.status(status).json({error:status === 413 ? '保存请求超过大小限制。' : '保存请求格式无效，请重新打开编辑器。', code:'INVALID_REQUEST'});
  });

  app.use('/api/markdown', api);
}
