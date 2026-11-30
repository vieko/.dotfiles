#!/usr/bin/env node
// The same routes on this machine, on world-local (.workflow-data), to try the app before a deploy:
//   npm run local            (port 18945; the secret is HOSTED_FAMILIAR_SECRET, or "local-local-local-local-local")
import { createServer } from 'node:http';

process.env.HOSTED_FAMILIAR_SECRET ??= 'local-local-local-local-local';
const routes = Object.fromEntries(await Promise.all(['start', 'send', 'state', 'events', 'info'].map(async (r) => [`/api/${r}`, await import(`./api/${r}.mjs`)])));
const port = Number(process.env.PORT || 18945);

createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const handler = routes[url.pathname]?.[req.method];
  if (!handler) { res.writeHead(404).end('no such route\n'); return; }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const response = await handler(new Request(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined })).catch((e) => new Response(`${e.stack}\n`, { status: 500 }));
  res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
}).listen(port, '127.0.0.1', () => console.log(`hosted familiar routes on http://127.0.0.1:${port} (world-local)`));
