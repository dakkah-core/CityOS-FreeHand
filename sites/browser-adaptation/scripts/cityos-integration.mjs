import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWorkspace } from '../public/engine.js';
import { installNodeBrowserAdapter } from './node-browser-adapter.mjs';

const [selectionPath, generatedAppPath, compilerPath] = process.argv.slice(2);
if (!selectionPath || !generatedAppPath) {
  throw new Error('Usage: node scripts/cityos-integration.mjs <matching-selection.json> <generated-app.html> [matching-cityos.wasm]');
}

installNodeBrowserAdapter();
const builtInCompilerPath = new URL('../public/vendor/cityos/engineering_compiler_remote.wasm', import.meta.url);
const compiler = new Uint8Array(await readFile(compilerPath || builtInCompilerPath));
const selection = JSON.parse(await readFile(selectionPath, 'utf8'));
const app = new Uint8Array(await readFile(generatedAppPath));
const workspace = createWorkspace({ storageKey: 'cityos-wasm-integration' });
await workspace.ready();
await workspace.makeDir('/workspace/cityos');
await workspace.makeDir('/workspace/generated-cityos-app');
if (compilerPath) await workspace.writeFile('/workspace/cityos/actual-cityos.wasm', compiler);
const cityos = compilerPath ? 'cityos /workspace/cityos/actual-cityos.wasm' : 'cityos builtin';

const initRequest = JSON.stringify({ operation: 'initialize', selection });
assert.ok(new TextEncoder().encode(initRequest).byteLength < 32 * 1024 * 1024, 'Initialization request exceeds the Site file limit');
await workspace.writeFile('/workspace/cityos/initialize.json', initRequest);
let result = await workspace.run(`${cityos} /workspace/cityos/initialize.json /workspace/cityos/initialize-result.json`);
assert.equal(result.code, 0, result.stderr || result.stdout);
const initialized = JSON.parse(await workspace.readFile('/workspace/cityos/initialize-result.json'));
assert.equal(initialized.ok, true, JSON.stringify(initialized.error));
assert.equal(initialized.value.sourceClosureVerified, true);

const document = {
  schemaVersion: 'cityos.engineering.ui-composition.v1',
  documentId: 'document:freehand-sites-integration',
  revision: 'revision:freehand-sites-integration',
  catalogPin: selection.definitions.catalogPin,
  mappingPin: selection.definitions.mappingPin,
  locale: 'en',
  direction: 'ltr',
  rootUseId: 'root',
  uses: [
    { useId: 'root', componentId: 'ui:component:card', variantId: null, props: { title: 'CityOS generated application' }, slots: { body: ['cta'] }, events: {} },
    { useId: 'cta', componentId: 'ui:component:button', variantId: 'primary', props: { label: 'Open the service workspace' }, slots: {}, events: {} },
  ],
};
await workspace.writeFile('/workspace/cityos/compile.json', JSON.stringify({ operation: 'compile', document }));
result = await workspace.run(`${cityos} /workspace/cityos/compile.json /workspace/cityos/compile-result.json`);
assert.equal(result.code, 0, result.stderr || result.stdout);
const compiled = JSON.parse(await workspace.readFile('/workspace/cityos/compile-result.json'));
assert.equal(compiled.ok, true, JSON.stringify(compiled.error));
assert.equal(compiled.value.sourceClosureVerified, true);
assert.ok(compiled.value.openUi?.length > 20);
assert.equal(compiled.value.document.documentId, document.documentId);

await workspace.writeFile('/workspace/generated-cityos-app/index.html', app);
const build = await workspace.build('/workspace/generated-cityos-app/index.html');
const generatedHtml = await workspace.readFile(build.entry);
assert.match(generatedHtml, /Municipal service intake/);
assert.ok(build.files.some(file => file.path === '/workspace/dist/generated-cityos-app/index.html'));
await workspace.dispose();

console.log(JSON.stringify({
  status: 'passed',
  compiler: compilerPath ? 'supplied matched CityOS Engineering WebAssembly JSON ABI' : 'Site built-in CityOS Engineering WebAssembly JSON ABI',
  compilerSha256: (await import('node:crypto')).createHash('sha256').update(compiler).digest('hex'),
  sourceClosureVerified: initialized.value.sourceClosureVerified,
  catalogPin: initialized.value.catalogPin?.sha256,
  mappingPin: initialized.value.mappingPin?.sha256,
  generatedOpenUiCharacters: compiled.value.openUi.length,
  generatedIrSha256: compiled.value.irSha256,
  generatedApp: { path: build.entry, title: 'Municipal service intake · CityOS', builtFiles: build.files.length },
  limitations: 'Node Worker adapter exercised the exact Site WASM worker module; visual browser preview was unavailable from this isolated workspace.',
}, null, 2));
