#!/usr/bin/env node
// A local CONNECT proxy for drills: the network of one process, cut and restored on a signal.
// Run the driver with NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:<port>; then
//   kill -USR1 <pid>   cut: open tunnels are destroyed and new ones refused
//   kill -USR2 <pid>   restore
// Each tunnel's host is logged, so a drill can check that the model, the sandbox and the probe all pass here.

import { createServer } from 'node:http';
import { connect } from 'node:net';

const port = Number(process.argv[2] || 18999);
const log = (...a) => console.error(new Date().toISOString(), ...a);
const open = new Set();
let cut = false;

const server = createServer((req, res) => { res.writeHead(405).end(); });
server.on('connect', (req, client, head) => {
  if (cut) { log(`refused ${req.url}`); client.destroy(); return; }
  const [host, p] = req.url.split(':');
  const upstream = connect(Number(p) || 443, host, () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  });
  log(`tunnel ${req.url}`);
  for (const s of [client, upstream]) {
    open.add(s);
    s.on('error', () => {});
    s.on('close', () => { open.delete(s); client.destroy(); upstream.destroy(); });
  }
});
process.on('SIGUSR1', () => { cut = true; for (const s of open) s.destroy(); log('cut'); });
process.on('SIGUSR2', () => { cut = false; log('restored'); });
server.listen(port, '127.0.0.1', () => log(`proxy ${process.pid} on 127.0.0.1:${port}`));
