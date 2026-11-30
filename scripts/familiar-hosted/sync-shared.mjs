#!/usr/bin/env node
// Copy what both drivers must share from ../familiar-remote/lib into shared/ (not tracked), and write
// shared/build.json. A Vercel deployment gets only this directory, and a session replays against the
// instructions and tool text it began with, so the hosted driver uses the local driver's files, not a
// second copy that can drift.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const FILES = ['prompt.mjs', 'network.mjs', 'toolspec.mjs', 'publish.mjs', 'model.mjs', 'ghsts.mjs', 'clone.mjs'];
mkdirSync(join(here, 'shared'), { recursive: true });
for (const f of FILES) cpSync(join(here, '..', 'familiar-remote', 'lib', f), join(here, 'shared', f));

// A model's definition comes from the pi catalog installed on this machine (the pinned pi-ai catalog is
// older than the models in use), and a Function has no such catalog: the definitions ship as a file.
const { resolveModel } = await import('../familiar-remote/lib/model.mjs');
const specs = (process.env.HOSTED_FAMILIAR_MODELS || 'haiku,fable').split(',').map((s) => s.trim()).filter(Boolean);
const models = specs.map((s) => resolveModel(s));
const dh = JSON.parse(readFileSync(join(here, 'node_modules', 'durable-harness', 'package.json'), 'utf8')).version;
writeFileSync(join(here, 'shared', 'build.json'), `${JSON.stringify({ dh, models }, null, 2)}\n`);
console.log(`shared/: ${FILES.join(', ')}, build.json (durable-harness ${dh}; ${models.map((m) => m.spec).join(', ')})`);
