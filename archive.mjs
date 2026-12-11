import {execFile} from 'node:child_process';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);
const script = fileURLToPath(new URL('./inspect_archive.py', import.meta.url));
const supported = /\.(?:zip|tar|tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz)$/i;
const memberLimit = 32 * 1024 * 1024;
const imageTypes = {'.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.jfif':'image/jpeg',
  '.gif':'image/gif', '.webp':'image/webp', '.bmp':'image/bmp', '.avif':'image/avif', '.ico':'image/x-icon'};

export function installArchives(app, resolve, root, {allowHidden=false}={}) {
  let running = 0;

  async function handle(req, res, content) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    let acquired = false;
    try {
      const mode = req.query.mode ?? 'file';
      if (content && (typeof req.query.entry !== 'string' || !/^\d{1,5}$/.test(req.query.entry) ||
          Number(req.query.entry) >= 10000 || typeof req.query.revision !== 'string' ||
          !/^[a-f0-9]{64}$/.test(req.query.revision) || !['text', 'file'].includes(mode))) {
        return res.status(400).json({error:'包内文件请求无效，请重新打开压缩包。'});
      }
      let file;
      try {
        file = await resolve(req.query.path);
        if ((!allowHidden && path.relative(root, file).split(path.sep).some(part => part.startsWith('.'))) ||
            !supported.test(file) || !(await stat(file)).isFile()) throw Error('Invalid archive');
      } catch {
        return res.status(400).json({error:'请选择根目录内的 ZIP、TAR、TAR.GZ、TAR.BZ2 或 TAR.XZ 压缩包。'});
      }
      if (controller.signal.aborted) return;
      if (running >= 2) return res.status(429).json({error:'正在读取其他压缩包，请稍后重试。'});
      running++;
      acquired = true;
      const args = ['-I', script, file, content ? 'read' : 'list'];
      if (content) args.push(req.query.entry, req.query.revision, mode);
      const {stdout} = await run(process.env.ARCHIVE_PYTHON || 'python3', args, {
        signal:controller.signal, timeout:30000, killSignal:'SIGKILL', encoding:'buffer',
        maxBuffer:content ? memberLimit + 65536 : 12 * 1024 * 1024,
        env:{...process.env, PYTHONIOENCODING:'utf-8'}
      });
      if (controller.signal.aborted) return;
      const separator = stdout.indexOf(10);
      if (separator < 0 || (content && separator > 65535)) throw Error('Invalid archive response');
      const metadata = JSON.parse(stdout.subarray(0, separator).toString('utf8'));
      if (metadata.error) {
        const code = [400,403,404,409,413,422,503].includes(metadata.status) ? metadata.status : 422;
        return res.status(code).json({error:metadata.error});
      }
      if (!content) return res.json(metadata);
      const body = stdout.subarray(separator + 1);
      if (body.length !== metadata.size || body.length > memberLimit || typeof metadata.name !== 'string') {
        throw Error('Invalid archive member response');
      }
      res.set('Content-Security-Policy', "sandbox; default-src 'none'");
      res.set('X-Archive-Truncated', metadata.truncated ? '1' : '0');
      res.set('X-Archive-Size', String(metadata.originalSize));
      if (req.query.download === '1') {
        const filename = path.posix.basename(metadata.name).replace(/[\u0000-\u001f\u007f]/g, '_').toWellFormed();
        res.attachment(filename);
      }
      const type = mode === 'text' ? 'text/plain; charset=utf-8'
        : imageTypes[path.posix.extname(metadata.name).toLowerCase()] || 'application/octet-stream';
      res.set('Content-Type', type);
      res.send(body);
    } catch (error) {
      if (!controller.signal.aborted && !res.headersSent) {
        const message = error.code === 'ENOENT' ? '找不到 Python 3，请安装 Python 3 或设置 ARCHIVE_PYTHON。'
          : '读取压缩包失败或超出预览资源限制（30 秒），请下载后查看。';
        res.status(503).json({error:message});
      }
    } finally {
      if (acquired) running--;
      res.off('close', abort);
    }
  }

  app.get('/api/archive', (req, res) => handle(req, res, false));
  app.get('/api/archive/file', (req, res) => handle(req, res, true));
}
