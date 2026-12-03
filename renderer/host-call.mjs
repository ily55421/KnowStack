// Fixed, trusted Renderer channels only. Never expose private host messages.
const CODES = new Set(['TIMEOUT', 'IPC_TIMEOUT', 'BUSY', 'UNAVAILABLE', 'NOT_FOUND', 'INVALID_ARGUMENT', 'INVALID_PARAMS', 'PERMISSION_DENIED', 'UNSUPPORTED', 'INTERNAL', 'INTERNAL_ERROR', 'CANCELLED', 'ABORTED', 'NOT_READY', 'RATE_LIMITED']);
export const HOST_CODES = new Set([...CODES].map(code => `HOST_${code}`));
const TRANSIENT = new Set(['TIMEOUT', 'IPC_TIMEOUT', 'BUSY', 'UNAVAILABLE']);
export function hostError(error, step) {
  const raw = error?.code ?? error?.errorCode;
  const code = CODES.has(raw) ? `HOST_${raw}` : 'HOST_CALL_FAILED';
  return Object.assign(new Error(code), { code, step, transient: TRANSIENT.has(raw) });
}
// A monotonic source is the default on purpose: `Date.now()` follows the system clock, so an NTP
// step backwards produces a negative duration, which the stats module rejects — and a rejected
// record must never turn a successful host call into a failure.
const monotonic = () => (typeof globalThis.performance?.now === 'function' ? globalThis.performance.now() : Date.now());
export async function callHost(bridge, key, input, { guard = () => {}, delay = ms => new Promise(resolve => setTimeout(resolve, ms)), stats = null, clock = monotonic, timeoutMs = 5000 } = {}) {
  guard();
  const channel = bridge?.channels?.invoke?.[key];
  if (typeof channel !== 'string' || typeof bridge?.invoke !== 'function') throw Object.assign(new Error('BRIDGE_UNAVAILABLE'), { code: 'BRIDGE_UNAVAILABLE', step: key });
  const readOnly = ['sessionGet', 'projectGroupList', 'projectGroupMemoryGet', 'projectMemoryGet'].includes(key);
  for (let attempt = 0; ; attempt++) {
    guard();
    let value;
    // Timing is content-free: only the channel key and a duration leave this scope.
    const started = stats ? clock() : 0;
    let observed = false;
    const observe = ok => { if (!stats || observed) return; observed = true; try { stats.record({ key, ms: clock() - started, ok }); } catch { /* Diagnostics are advisory; never let them change a host call's result. */ } };
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(hostError({ code: 'IPC_TIMEOUT' }, key)), Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 5000);
        timer?.unref?.();
      });
      const response = await Promise.race([Promise.resolve().then(() => bridge.invoke(channel, input)), timeout]);
      guard();
      // A host error envelope is a failed call even though invoke resolved: mark it before throwing,
      // otherwise the most common failure form would be counted as a successful timing.
      if (response?.ok !== true || !Object.hasOwn(response, 'data')) { observe(false); throw hostError(response?.error, key); }
      observe(true);
      value = response.data;
    } catch (error) {
      observe(false);
      // Preserve our guards (expiry/unload) rather than disguising them as host errors.
      if (error?.step !== key && ['EXPIRED_OR_UNLOADED', 'UNLOADED'].includes(error?.code)) throw error;
      const safe = error?.step === key ? error : hostError(error, key);
      if (!readOnly || !safe.transient || attempt >= 1) throw safe;
      await delay(150); // One bounded retry of the same read; NEVER retry a save.
      continue;
    } finally { if (timer) clearTimeout(timer); }
    return value;
  }
}
