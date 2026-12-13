// Produce the single ES module expected by the Sites Worker ESM deployment.
// Usage: node build-worker.mjs PUBLIC_DIR OUTPUT_JS
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [publicArg, outputArg] = process.argv.slice(2);
if (!publicArg || !outputArg) throw new Error('Usage: node build-worker.mjs PUBLIC_DIR OUTPUT_JS');
const publicDir = path.resolve(publicArg);
const output = path.resolve(outputArg);
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const assets = {};
async function visit(dir, prefix = '') {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.isSymbolicLink()) throw new Error('Symbolic links are not permitted in public assets');
    const full = path.join(dir, item.name);
    const rel = `${prefix}/${item.name}`;
    if (item.isDirectory()) await visit(full, rel);
    else if (item.isFile()) assets[rel] = { type: mime[path.extname(item.name)] || 'application/octet-stream', data: (await readFile(full)).toString('base64') };
  }
}
await visit(publicDir);
if (!assets['/index.html']) throw new Error('Missing public/index.html');
const self = path.dirname(fileURLToPath(import.meta.url));
const agent = (await readFile(path.join(self, 'agent.mjs'), 'utf8')).replaceAll('export function ', 'function ').replaceAll('export async function ', 'async function ');
const suffix = `\nconst ASSETS = ${JSON.stringify(assets)};\nexport default { async fetch(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/api/agent-health') return request.method === 'GET' ? agentHealth(request, env) : reply({error:'Method not allowed.'},405);
  if (url.pathname === '/api/agent') return request.method === 'POST' ? agentRequest(request, env) : reply({error:'Method not allowed.'},405);
  if (url.pathname.startsWith('/api/')) return reply({error:'Not found.'},404);
  if (!['GET','HEAD'].includes(request.method)) return new Response('Method not allowed.',{status:405});
  const asset = ASSETS[url.pathname === '/' ? '/index.html' : url.pathname];
  if (!asset) return new Response('Not found.',{status:404});
  const binary = atob(asset.data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Response(request.method === 'HEAD' ? null : bytes, {headers:{'Content-Type':asset.type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}};\n`;
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, `${agent}\n${suffix}`);
console.log(`Built ${Object.keys(assets).length} Site assets into ${output}`);
