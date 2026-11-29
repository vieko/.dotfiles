// Keep the work of a familiar whose session failed. The VM and its Drive outlive the session, so the
// driver reads the working tree's diff (untracked files too) and saves it on this Mac; a new familiar,
// or the user, can start from the patch.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageScript } from './publish.mjs';

/**
 * @param {{
 *   vm: () => Promise<{ run: (script: string) => Promise<{ code: number, out: string }>, readFile: (path: string) => Promise<Buffer> }>,
 *   repoDir: string, dir: string, timeoutMs?: number, now?: () => number,
 * }} options
 * @returns {Promise<{ path: string, base: string, bytes: number } | { empty: true } | { error: string }>}  never rejects
 */
export async function saveFailedWork({ vm, repoDir, dir, timeoutMs = 120_000, now = Date.now }) {
  let timer;
  const work = (async () => {
    const box = await vm();
    const staged = await box.run(stageScript(repoDir));
    if (staged.code !== 0) throw new Error(`reading the working tree failed (${staged.code}): ${staged.out.trim().slice(-300)}`);
    const base = /^BASE ([0-9a-f]{40})$/m.exec(staged.out)?.[1];
    if (!base) throw new Error('could not read the base commit');
    const patch = await box.readFile('/tmp/rf.patch');
    if (!patch.length) return { empty: true };
    mkdirSync(dir, { recursive: true });
    // Digits only: a name with a hash in it reads as a secret to pi-redact, and the summoner then sees no path.
    const path = join(dir, `failed-${stamp(new Date(now()))}.patch`);
    writeFileSync(path, patch);
    return { path, base, bytes: patch.length };
  })();
  work.catch(() => {});
  try {
    return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`the sandbox did not answer in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs); })]);
  } catch (e) {
    return { error: String(e?.message ?? e).slice(0, 400) };
  } finally {
    clearTimeout(timer);
  }
}

/** Local time as YYYYMMDD-HHMMSS. */
const stamp = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

/** The lines the failure message adds about the saved work. */
export function salvageNote(saved, { name, repo }) {
  if (saved?.path) return `Its work is saved: ${saved.path} (${saved.bytes} bytes, against ${saved.base.slice(0, 9)}). Apply it in a clone of ${repo} with \`git apply\`, or give it to a new familiar.`;
  if (saved?.empty) return 'It had changed no file, so there is no work to save.';
  return `Its work could not be saved (${saved?.error ?? 'unknown error'}); the VM is kept until \`cli.mjs clean ${name}\`.`;
}
