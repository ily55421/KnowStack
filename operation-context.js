'use strict';
// 调用身份保留在异步上下文中，遥测仅输出固定枚举和无内容计数。
const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const failure = code => Object.assign(new Error(code), { code });
const safeCode = error => /^[A-Z_]{1,64}$/.test(error?.code) ? error.code : 'MEMORY_OPERATION_FAILED';
function createOperationContext({ now = Date.now, timeoutMs = 60000, record = () => {} } = {}) {
  const storage = new AsyncLocalStorage(), pending = new Set();
  let stopped = false;
  const current = () => storage.getStore();
  const check = () => {
    if (stopped) throw failure('PLUGIN_UNLOADED');
    const scope = current();
    if (scope?.controller.signal.aborted) throw scope.controller.signal.reason;
  };
  function note(phase, ms, status = 'ok', error, extra = {}) {
    const scope = current();
    if (!scope || scope.finished) return;
    const item = { kind: 'operation', at: now(), backend: 'json-file', operation: scope.operation,
      phase, ms: Math.max(0, Math.round(ms * 1000) / 1000), status,
      ...(error ? { errorCode: safeCode(error) } : {}) };
    for (const key of ['bytes', 'entries']) if (Number.isSafeInteger(extra[key]) && extra[key] >= 0) item[key] = extra[key];
    if (typeof extra.cacheHit === 'boolean') item.cacheHit = extra.cacheHit;
    try { record(item); } catch { /* 统计不得影响业务 */ }
  }
  function phase(name, work, extra) {
    if (!current()) return work();
    const started = performance.now();
    let result;
    try { check(); result = work(); }
    catch (error) { note(name, performance.now() - started, error.writeAttempted ? 'unverified' : 'failed', error, extra); throw error; }
    const done = value => { check(); note(name, performance.now() - started, 'ok', null, extra); return value; };
    const fail = error => { note(name, performance.now() - started, error.writeAttempted ? 'unverified' : 'failed', error, extra); throw error; };
    return result && typeof result.then === 'function' ? Promise.race([result, current().interrupted]).then(done, fail) : done(result);
  }
  function run(operation, context, work) {
    if (current()) return work();
    if (stopped) return Promise.reject(failure('PLUGIN_UNLOADED'));
    const scope = { operation, controller: new AbortController(), writeAttempted: false };
    let timer, abort, rejectInterrupted;
    const interrupted = new Promise((_, reject) => { rejectInterrupted = reject; });
    scope.interrupted = interrupted;
    void interrupted.catch(() => {});
    const cancel = code => {
      if (scope.controller.signal.aborted) return;
      const error = Object.assign(failure(code), scope.writeAttempted ? { writeAttempted: true } : {});
      scope.controller.abort(error); rejectInterrupted(error);
    };
    scope.cancel = cancel; pending.add(scope);
    if (context?.signal) {
      abort = () => cancel('MEMORY_CANCELLED');
      context.signal.addEventListener('abort', abort, { once: true });
      if (context.signal.aborted) abort();
    }
    timer = setTimeout(() => cancel('JSON_FILE_TIMEOUT'), Math.max(1, timeoutMs));
    const started = performance.now();
    return storage.run(scope, async () => {
      try {
        const task = Promise.resolve().then(() => { check(); return work(); });
        const result = await Promise.race([task, interrupted]);
        note('total', performance.now() - started, result?.status ?? 'ok', result?.errorCode ? { code: result.errorCode } : null);
        return result;
      } catch (error) {
        note('total', performance.now() - started, error.writeAttempted ? 'unverified' : error.code === 'MEMORY_CANCELLED' ? 'cancelled' : 'failed', error);
        throw error;
      } finally {
        scope.finished = true; clearTimeout(timer); pending.delete(scope);
        if (abort) context.signal.removeEventListener('abort', abort);
      }
    });
  }
  const options = () => ({ signal: current()?.controller.signal, check, measure: phase,
    record: (name, ms, extra) => note(name, ms, 'ok', null, extra),
    onWrite: () => { if (current()) current().writeAttempted = true; } });
  return { run, phase, check, options, current,
    stop() { stopped = true; for (const scope of pending) scope.cancel('PLUGIN_UNLOADED'); } };
}
module.exports = { createOperationContext };
