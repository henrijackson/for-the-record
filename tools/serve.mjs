// A local test server for the app. It serves the whole project, so the demo can load
// the database rules (supabase/schema.sql) and the test database (tools/node_modules).
// Run from the tools folder:  node serve.mjs   then open http://localhost:5180/app/
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const port = Number(process.env.PORT) || 5180;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.data': 'application/octet-stream', '.gz': 'application/gzip',
  '.sql': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};

http.createServer(async (req, res) => {
  const send = (code, body, headers = {}) => { res.writeHead(code, { 'Cache-Control': 'no-store', ...headers }); res.end(body); };
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (path === '/') return send(302, '', { Location: '/app/' });
    if (path.split('/').some((part) => part.startsWith('.') && part !== '')) return send(404, 'Not found');
    let file = resolve(root, `.${path}`);
    if (file !== root && !file.startsWith(root + sep)) return send(403, 'Forbidden');
    let info = await stat(file).catch(() => null);
    if (info?.isDirectory()) {
      if (!path.endsWith('/')) return send(302, '', { Location: `${path}/` });
      file = join(file, 'index.html');
      info = await stat(file).catch(() => null);
    }
    if (!info) return send(404, 'Not found');
    send(200, await readFile(file), { 'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream' });
  } catch (e) {
    send(500, String(e?.message || e));
  }
}).listen(port, '127.0.0.1', () => console.log(`For the Record test server: http://localhost:${port}/app/`));
