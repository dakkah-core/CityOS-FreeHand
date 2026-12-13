import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Worker as NodeWorker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const workerEntry = new URL('./node-cityos-worker.mjs', import.meta.url);
let installed = false;

export function installNodeBrowserAdapter() {
  if (installed) return;
  installed = true;
  if (!globalThis.crypto?.subtle) globalThis.crypto = webcrypto;
  if (!globalThis.self) globalThis.self = globalThis;
  if (!globalThis.location) globalThis.location = { href: new URL('../public/index.html', import.meta.url).href };

  const nativeFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
    const url = new URL(raw);
    if (url.protocol === 'file:') {
      const bytes = await readFile(fileURLToPath(url));
      return new Response(bytes, { status: 200, headers: { 'Content-Type': url.pathname.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } });
    }
    return nativeFetch(input, init);
  };

  globalThis.Worker = class BrowserWorkerAdapter extends EventTarget {
    constructor(url) {
      super();
      this.worker = new NodeWorker(workerEntry, {
        workerData: { moduleUrl: String(url) },
        execArgv: [],
      });
      this.worker.unref();
      this.worker.on('message', data => this.dispatchEvent(new MessageEvent('message', { data })));
      this.worker.on('error', error => {
        const event = new Event('error');
        Object.assign(event, { message: error.message, error });
        this.dispatchEvent(event);
      });
    }
    postMessage(data, transfer) { this.worker.postMessage(data, transfer); }
    terminate() { return this.worker.terminate(); }
  };
}
