import path from 'node:path';
import { stat } from 'node:fs/promises';

export function installHTMLPreview(app, resolve, root) {
  app.get('/api/html-preview', async (req, res) => {
    try {
      const file = await resolve(req.query.path);
      const relative = path.relative(root, file);
      if (path.isAbsolute(relative) || relative.split(path.sep).some(p => p.startsWith('.')) || !/\.html?$/i.test(file)) return res.sendStatus(403);
      const info = await stat(file);
      if (!info.isFile()) return res.sendStatus(403);
      if (info.size > 16 * 1024 * 1024) return res.status(413).send('HTML exceeds 16 MiB preview limit');
      const scripts = req.query.scripts === '1';
      res.set({
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': (scripts ? "sandbox allow-scripts; script-src 'unsafe-inline'; " : "sandbox; script-src 'none'; ") +
          "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
      });
      res.type('html').sendFile(file, {dotfiles:'deny', acceptRanges:false});
    } catch {
      if (!res.headersSent) res.sendStatus(404);
    }
  });
}
