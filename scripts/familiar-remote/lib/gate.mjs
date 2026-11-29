// The wake gate: the driver starts no drive and no model call while this Mac
// has just woken or is offline.
//
// A lid-closed Mac wakes for a few seconds every quarter of an hour (a dark
// wake). The driver resumes, durable-harness recovers the session and starts a
// model call, and the Mac sleeps again before the call returns. At the full
// wake the network is not back yet, so the call fails for good, and a failed
// model step fails the session on its next replay (GTMENG-5236, dotfiles#44).
//
// The gate is closed from a wall-clock jump (the process did not run: sleep,
// SIGSTOP) until the driver has run without another jump for `settleMs` and a
// probe reaches the model gateway. A failed model call closes it too, until
// the probe passes. Callers wait on `ready()`; it never rejects.

export const PROBE_URL = 'https://ai-gateway.vercel.sh/';

/** Any HTTP answer means the network is there; only a transport error means it is not. */
export function probeOnline({ fetch = globalThis.fetch, url = PROBE_URL, timeoutMs = 5_000 } = {}) {
  return async () => {
    try {
      await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(timeoutMs) });
      return true;
    } catch { return false; }
  };
}

/**
 * @param {{
 *   probe: () => Promise<boolean>,
 *   now?: () => number,
 *   jumpMs?: number,    a gap between beats longer than this is a stop (beats come every `beatMs`)
 *   settleMs?: number,  how long the driver must run without a jump before the probe counts; longer than a dark wake (1 to 12 s seen)
 *   retryMs?: number,   between failed probes
 *   beatMs?: number,
 *   log?: (line: string) => void,
 * }} options
 */
export function wakeGate({ probe, now = Date.now, jumpMs = 5_000, settleMs = 30_000, retryMs = 5_000, beatMs = 1_000, log = () => {} }) {
  let lastBeat = now();
  let wokeAt;            // the last jump still settling
  let doubt = false;     // the network must be probed before the gate opens
  let probing = false;
  let lastProbe = -Infinity;
  let closedSince;
  let why = '';
  const waiters = new Set();
  let timer;

  const settling = (t) => wokeAt !== undefined && t - wokeAt < settleMs;
  const isOpen = (t) => !doubt && !settling(t);

  function close(t, reason) {
    doubt = true;
    why = reason;
    if (closedSince === undefined) {
      closedSince = t;
      log(`holding drives and model calls: ${reason}`);
    }
  }

  /** Read the clock: a jump closes the gate; once settled, the probe opens it. Runs on a timer and on every `ready()`. */
  function beat() {
    const t = now();
    const gap = t - lastBeat;
    lastBeat = t;
    if (gap > jumpMs) {
      wokeAt = t;
      close(t, `this process did not run for ${Math.round(gap / 1000)} s (sleep)`);
    }
    if (doubt && !settling(t) && !probing && t - lastProbe >= retryMs) {
      probing = true;
      lastProbe = t;
      Promise.resolve().then(probe).catch(() => false).then((ok) => {
        probing = false;
        // A jump during the probe: its answer is from before the stop.
        const t2 = now();
        if (t2 - lastBeat > jumpMs) { beat(); return; }
        if (!ok || settling(t2)) return;
        doubt = false;
        wokeAt = undefined;
        log(`resuming after ${Math.round((t2 - closedSince) / 1000)} s (${why}): awake and online`);
        closedSince = undefined;
        for (const w of [...waiters]) w(true);
      });
    }
    return isOpen(t);
  }

  return {
    beat,
    get open() { return isOpen(now()) && now() - lastBeat <= jumpMs; },
    /** A model call failed: the network is in doubt until a probe passes. */
    suspect(reason = 'a model call failed') {
      const t = now();
      close(t, reason);
      lastProbe = -Infinity;
      beat();
    },
    /**
     * Resolves true when the gate is open, at once if it is. With a signal, resolves false when it aborts:
     * the caller goes on and lets the aborted call end the way it does today.
     * @param {AbortSignal} [signal]
     */
    ready(signal) {
      if (beat()) return Promise.resolve(true);
      if (signal?.aborted) return Promise.resolve(false);
      return new Promise((resolve) => {
        const done = (v) => { waiters.delete(done); signal?.removeEventListener('abort', onAbort); resolve(v); };
        const onAbort = () => done(false);
        waiters.add(done);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
    start() {
      timer ??= setInterval(beat, beatMs);
      timer.unref?.();
      return this;
    },
    stop() { clearInterval(timer); timer = undefined; },
  };
}

/**
 * Wrap a queue handler: a delivery waits at the gate before durable-harness sees it, so no drive starts
 * (and no recovery runs) during a dark wake or while offline.
 */
export function gatedHandler(handler, gate) {
  return async (req) => {
    await gate.ready();
    return handler(req);
  };
}

/**
 * Wrap a Pi stream function: each model call waits at the gate, and a call that ends in an error puts the
 * network in doubt, so durable-harness's next attempt waits for it instead of failing the step in a second.
 * Calls after an error also wait a little longer each time (the gateway may be the one in trouble).
 * It only delays: the stream and its result pass through unchanged.
 */
export function gatedStream(streamFn, gate, { cooldownMs = (n) => Math.min(30_000, 1_000 * 2 ** (n - 1)), sleep = abortableSleep } = {}) {
  let errors = 0;
  return async (model, context, opts) => {
    const signal = opts?.signal;
    if (errors > 0) await sleep(cooldownMs(errors), signal);
    await gate.ready(signal);
    const stream = await streamFn(model, context, opts);
    Promise.resolve(stream.result()).then((r) => {
      if (r?.stopReason === 'error') { errors++; gate.suspect(`a model call failed (${String(r.errorMessage ?? 'no message').slice(0, 120)})`); }
      else if (r?.stopReason !== 'aborted') errors = 0;
    }, () => { errors++; gate.suspect(); });
    return stream;
  };
}

export function abortableSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); signal?.removeEventListener('abort', done); resolve(); }
    signal?.addEventListener('abort', done, { once: true });
  });
}
