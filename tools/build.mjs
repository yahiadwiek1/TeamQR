import { cp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

const parts = ['upgrade', 'delete-team', 'live-quiz', 'survey'];
let sql = '-- Team QR 2.3 | Back up before running. One transaction for the whole update.\nbegin;\n';
for (const name of parts) {
  const text = await readFile('sql/' + name + '.sql', 'utf8');
  const body = text.match(/^begin;\s*\n([\s\S]*?)^notify pgrst,\s*'reload schema';/im);
  if (!body) throw Error('Unexpected SQL boundaries in ' + name);
  sql += '\n-- ' + name + '.sql\n' + body[1].trimEnd() + '\n';
}
await writeFile('setup.sql', sql + "\nnotify pgrst, 'reload schema';\ncommit;\n");
await mkdir('dist', { recursive: true });
for (const name of await readdir('site', { recursive: true })) {
  if (/\.(sql|env|map|bak)$/i.test(name) || name.startsWith('.')) throw Error('Private file: ' + name);
  if (!name.endsWith('.html')) continue;
  const html = await readFile(path.join('site', name), 'utf8');
  for (const [, src] of html.matchAll(/(?:src|href)="([^"#]+)(?:#[^"]*)?"/g)) {
    if (!existsSync(path.join('site', src))) throw Error(name + ' references missing file ' + src);
  }
}
await cp('site', 'dist', { recursive: true });
console.log('Ready: dist/ and setup.sql');
