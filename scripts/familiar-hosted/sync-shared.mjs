#!/usr/bin/env node
// Copy the text both drivers must share from ../familiar-remote/lib into shared/ (not tracked).
// A Vercel deployment gets only this directory, and a session replays against the instructions it began
// with, so the hosted driver must use the local driver's files, not a second copy that can drift.
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
mkdirSync(join(here, 'shared'), { recursive: true });
for (const f of ['prompt.mjs', 'network.mjs']) cpSync(join(here, '..', 'familiar-remote', 'lib', f), join(here, 'shared', f));
// The model's definition comes from the pi catalog installed on this machine (the pinned pi-ai catalog is
// older than the models in use), and a Function has no such catalog: it ships as a file.
const { resolveModel } = await import('../familiar-remote/lib/model.mjs');
const spec = process.env.HOSTED_FAMILIAR_MODEL || 'haiku';
const resolved = resolveModel(spec);
writeFileSync(join(here, 'shared', 'model.json'), `${JSON.stringify(resolved, null, 2)}\n`);
console.log(`shared/: prompt.mjs, network.mjs, model.json (${resolved.spec})`);
