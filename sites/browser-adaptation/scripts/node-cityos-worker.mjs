import { parentPort, workerData } from 'node:worker_threads';

globalThis.self = globalThis;
globalThis.postMessage = message => parentPort.postMessage(message);
let receiver = null;
Object.defineProperty(globalThis, 'onmessage', {
  configurable: true,
  get: () => receiver,
  set: value => { receiver = value; },
});
parentPort.on('message', data => receiver?.({ data }));
await import(workerData.moduleUrl);
