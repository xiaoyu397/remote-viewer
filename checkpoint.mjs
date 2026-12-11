import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const script = fileURLToPath(new URL('./inspect_checkpoint.py', import.meta.url));
const npzScript = fileURLToPath(new URL('./inspect_npz.py', import.meta.url));
const supported = /\.(?:torch|pt|pth|npz)$/i;
const limits = { depth:32, dimension:128, values:4096 };

function sliceSelection(value) {
  if (typeof value !== 'string' || value.length > 16384) throw Error('无效的张量切片请求。');
  const selection = JSON.parse(value);
  const integer = (n, max=Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= 0 && n <= max;
  if (!selection || typeof selection !== 'object' || Array.isArray(selection) ||
      Object.keys(selection).some(key => !['path','revision','axes','indices','rowStart','colStart','rows','cols'].includes(key)) ||
      !Array.isArray(selection.path) || selection.path.length > limits.depth ||
      !selection.path.every(n => integer(n, 500000)) ||
      typeof selection.revision !== 'string' || !/^[a-f0-9]{64}$/.test(selection.revision)) {
    throw Error('张量选择无效，请重新打开文件。');
  }
  if (selection.axes !== undefined && (!Array.isArray(selection.axes) || selection.axes.length !== 2 ||
      !selection.axes.every(n => n === null || integer(n, limits.depth - 1)) ||
      (selection.axes[0] !== null && selection.axes[0] === selection.axes[1]))) {
    throw Error('行轴和列轴必须是不同的有效维度。');
  }
  if (selection.indices !== undefined && (!Array.isArray(selection.indices) ||
      selection.indices.length > limits.depth || !selection.indices.every(n => integer(n)))) {
    throw Error('张量索引必须是非负整数。');
  }
  for (const key of ['rowStart','colStart']) {
    if (selection[key] !== undefined && !integer(selection[key])) throw Error('切片起点必须是非负整数。');
  }
  for (const key of ['rows','cols']) {
    if (selection[key] !== undefined && (!integer(selection[key], limits.dimension) || selection[key] < 1)) {
      throw Error('每个切片维度只能读取 1–128 个元素。');
    }
  }
  if ((selection.rows ?? 64) * (selection.cols ?? 64) > limits.values) {
    throw Error('每次最多读取 4,096 个元素，请减小行数或列数。');
  }
  return selection;
}

export function installCheckpoints(app, resolve, root) {
  let running = 0;

  async function handle(req, res, mode) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    let acquired = false;
    try {
      let selection = {};
      if (mode === 'slice') {
        try { selection = sliceSelection(req.query.selection); }
        catch (error) {
          return res.status(400).json({error:error instanceof SyntaxError ? '切片请求不是有效的 JSON。' : error.message});
        }
      }
      let file;
      try {
        file = await resolve(req.query.path);
        const relative = path.relative(root, file);
        if (path.isAbsolute(relative) || relative.split(path.sep).some(part => part.startsWith('.')) ||
            !supported.test(file) || !(await stat(file)).isFile()) throw Error('Invalid checkpoint');
      } catch {
        return res.status(400).json({error:'请选择根目录内可访问的 .torch、.pt、.pth 或 .npz 文件。'});
      }
      if (controller.signal.aborted) return;
      if (running >= 2) return res.status(429).json({error:'正在读取其他检查点，请稍后重试。'});
      running++;
      acquired = true;
      const npz = /\.npz$/i.test(file);
      const interpreter = npz ? (process.env.NPZ_PYTHON || 'python3') : (process.env.CHECKPOINT_PYTHON || 'python3');
      const { stdout } = await run(interpreter, ['-I', npz ? npzScript : script, file, mode, JSON.stringify(selection)], {
        signal: controller.signal, timeout: 60000, killSignal: 'SIGKILL', maxBuffer: 12 * 1024 * 1024,
        env: { ...process.env, CUDA_VISIBLE_DEVICES: '', OMP_NUM_THREADS: '1', MKL_NUM_THREADS:'1',
          OPENBLAS_NUM_THREADS:'1', PYTHONIOENCODING:'utf-8', TORCH_FORCE_WEIGHTS_ONLY_LOAD:'1' }
      });
      if (controller.signal.aborted) return;
      const data = JSON.parse(stdout);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid checkpoint response');
      if (data.error) {
        const status = [400,409,413,422,503].includes(data.status) ? data.status : 422;
        return res.status(status).json({error:data.error});
      }
      res.json(data);
    } catch (error) {
      if (!controller.signal.aborted && !res.headersSent) {
        const message = error.code === 'ENOENT' ? '找不到 Python 解释器，请设置 CHECKPOINT_PYTHON 或 NPZ_PYTHON。'
          : '读取检查点失败或超出预览资源限制（60 秒），请缩小切片或下载后查看。';
        res.status(503).json({ error: message });
      }
    } finally {
      if (acquired) running--;
      res.off('close', abort);
    }
  }

  app.get('/api/checkpoint', (req, res) => handle(req, res, 'metadata'));
  app.get('/api/checkpoint/slice', (req, res) => handle(req, res, 'slice'));
}
