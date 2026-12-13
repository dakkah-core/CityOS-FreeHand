import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { createWorkspace } from '../public/engine.js';
import { installNodeBrowserAdapter } from './node-browser-adapter.mjs';

installNodeBrowserAdapter();
const workspaces = new Set();

function workspace() {
  const value = createWorkspace({ storageKey: `test-${Math.random().toString(36).slice(2)}` });
  workspaces.add(value);
  return value;
}

afterEach(async () => {
  await Promise.all([...workspaces].map(value => value.dispose()));
  workspaces.clear();
});

let builtinCompilerAvailable = true;
try { await access(new URL('../public/vendor/cityos/engineering_compiler_remote.wasm', import.meta.url)); }
catch { builtinCompilerAvailable = false; }

test('browser shell runs pipelines, redirections, loops and conditionals on the workspace filesystem', async () => {
  const w = workspace();
  await w.ready();
  const result = await w.run('mkdir -p src && printf "alpha beta\\n" > src/input.txt && cat src/input.txt | tr a-z A-Z');
  assert.equal(result.code, 0);
  assert.equal(result.stdout, 'ALPHA BETA\n');
  assert.equal(result.stderr, '');

  const control = await w.run('for x in one two; do echo "$x"; done && if test -f src/input.txt; then echo exists; fi');
  assert.equal(control.code, 0);
  assert.equal(control.stdout, 'one\ntwo\nexists\n');
  assert.deepEqual(await w.listFiles(), ['/workspace/src/input.txt']);
});

test('working directory and shell file edits survive the next command', async () => {
  const w = workspace();
  await w.ready();
  assert.equal((await w.run('mkdir -p app && cd app && pwd')).stdout, '/workspace/app\n');
  assert.equal(w.status().cwd, '/workspace/app');
  assert.equal((await w.run('printf "saved\\n" > note.txt && cat note.txt')).stdout, 'saved\n');
  assert.equal(await w.readFile('note.txt'), 'saved\n');
});

test('shell reports failing commands and refuses the custom build when its entry is missing', async () => {
  const w = workspace();
  await w.ready();
  assert.equal((await w.run('false')).code, 1);
  const result = await w.run('build missing.html');
  assert.equal(result.code, 1);
  assert.match(result.stderr, /No such file/);
});

test('bundled CityOS compiler WASM runs through the Site worker ABI', {
  skip: !builtinCompilerAvailable ? 'private CityOS compiler asset is supplied by the Site deployment' : false,
}, async () => {
  const w = workspace();
  await w.ready();
  await w.writeFile('cityos-request.json', JSON.stringify({ operation: 'parse', json: '{"cityos":"ready"}' }));
  const result = await w.run('cityos builtin cityos-request.json cityos-result.json');
  assert.equal(result.code, 0, result.stderr);
  const response = JSON.parse(await w.readFile('cityos-result.json'));
  assert.equal(response.ok, true);
  assert.equal(response.value.cityos, 'ready');
});

test('esbuild WebAssembly bundles local TypeScript imports and writes preview output', async () => {
  const w = workspace();
  await w.ready();
  await w.writeFile('index.html', '<!doctype html><html><head></head><body><script type="module" src="./src/main.ts"></script></body></html>');
  await w.makeDir('src');
  await w.writeFile('src/helper.ts', 'export const greeting: string = "CityOS";');
  await w.writeFile('src/main.ts', 'import { greeting } from "./helper"; console.log(greeting);');

  const result = await w.build();
  const bundle = await w.readFile('/workspace/dist/assets/app.js');
  const html = await w.readFile('/workspace/dist/index.html');
  assert.match(bundle, /CityOS/);
  assert.doesNotMatch(bundle, /: string/);
  assert.match(html, /\.\/assets\/app\.js/);
  assert.ok(result.files.length >= 4);
});
