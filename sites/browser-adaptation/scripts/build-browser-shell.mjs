import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = path.join(root, 'public', 'vendor');
await mkdir(vendor, { recursive: true });
await build({
  stdin: {
    contents: `export { Bash, InMemoryFs, defineCommand, getCommandNames } from 'just-bash/browser';`,
    resolveDir: root,
    sourcefile: 'browser-shell-entry.mjs',
    loader: 'js',
  },
  outfile: path.join(vendor, 'just-bash-runtime.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  minify: true,
  legalComments: 'external',
  alias: { 'node:zlib': path.join(root, 'scripts', 'browser-stubs', 'zlib.mjs') },
  logLevel: 'silent',
});
await copyFile(path.join(root, 'node_modules', 'just-bash', 'LICENSE'), path.join(vendor, 'just-bash-LICENSE.txt'));
await copyFile(path.join(root, 'node_modules', 'esbuild-wasm', 'esm', 'browser.js'), path.join(vendor, 'esbuild-browser.mjs'));
await copyFile(path.join(root, 'node_modules', 'esbuild-wasm', 'esbuild.wasm'), path.join(vendor, 'esbuild.wasm'));
await copyFile(path.join(root, 'node_modules', 'esbuild-wasm', 'LICENSE.md'), path.join(vendor, 'esbuild-LICENSE.md'));
console.log('Built the browser Bash runtime and staged esbuild-wasm 0.28.2 assets.');
