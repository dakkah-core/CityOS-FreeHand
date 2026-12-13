// Local preview only; production identity is supplied by Sites.
import http from 'node:http';
import { Readable } from 'node:stream';
import worker from '../dist/server/index.js';

const portFlag = process.argv.indexOf('--port');
const port = Number(portFlag >= 0 ? process.argv[portFlag + 1] : (process.env.PORT || 4173));
http.createServer(async (incoming, outgoing) => {
  try {
    const headers = new Headers(incoming.headers);
    headers.set('oai-authenticated-user-id', 'local-preview-user');
    const init = {method: incoming.method, headers};
    if (!['GET', 'HEAD'].includes(incoming.method)) {
      init.body = Readable.toWeb(incoming);
      init.duplex = 'half';
    }
    const request = new Request(`http://127.0.0.1:${port}${incoming.url}`, init);
    const response = await worker.fetch(request, {});
    outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch { outgoing.writeHead(500); outgoing.end('Preview error'); }
}).listen(port, '0.0.0.0', () => console.log(`Local preview listening on ${port}`));
