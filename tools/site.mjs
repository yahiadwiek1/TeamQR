import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
const root = await realpath(process.argv[2] || 'site');
const headers = Object.fromEntries(
  (await readFile(root + '/_headers', 'utf8'))
    .split(/\r?\n/)
    .filter((s) => s.includes(': '))
    .map((s) => [s.slice(0, s.indexOf(':')).trim(), s.slice(s.indexOf(':') + 1).trim()]),
);
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
};
const port = Number(process.env.PORT || 5173);
createServer(async (req, res) => {
  try {
    const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const file = await realpath(resolve(root, name === '/' ? 'index.html' : '.' + name));
    if (!file.startsWith(root + sep) || !Object.hasOwn(mime, extname(file))) throw Error();
    const data = await readFile(file);
    res.writeHead(200, { ...headers, 'Content-Type': mime[extname(file)] });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
}).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port));
