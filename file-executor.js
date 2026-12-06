'use strict';
// 文件执行边界：等待超时不等于取消底层 I/O，未知写入按文件隔离。
const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const failure = code => Object.assign(new Error(code), { code });
function createFileExecutor({ timeoutMs = 30000, queueTimeoutMs = 30000, maxPendingIo = 4, maxQueued = 64 } = {}) {
  const storage = new AsyncLocalStorage();
  const tails = new Map(), blocked = new Set(), pendingIo = new Set();
  let waiting = 0;
  const current = () => storage.getStore();
  function check() {
    const scope = current();
    if (!scope) return;
    if (scope.failure) throw scope.failure;
    if (scope.options.signal?.aborted) throw failure(scope.options.signal.reason?.code || 'MEMORY_CANCELLED');
    scope.options.check?.();
  }
  const measure = (phase, work, extra) => current()?.options.measure ? current().options.measure(phase, work, extra) : work();
  async function io(phase, work) {
    check();
    const scope = current();
    return measure(phase, async () => {
      check();
      if (pendingIo.size >= maxPendingIo) throw failure('JSON_FILE_BUSY');
      if (phase === 'file_write' && scope) {
        scope.writeAttempted = true;
        scope.options.onWrite?.();
      }
      let started;
      try { started = Promise.resolve(work()); } catch (error) { started = Promise.reject(error); }
      pendingIo.add(started);
      const clear = () => pendingIo.delete(started);
      void started.then(clear, clear);
      const result = scope ? await Promise.race([started, scope.interrupted]) : await started;
      check();
      return result;
    });
  }
  function run(key, options, write, work) {
    if (write && blocked.has(key)) return Promise.reject(Object.assign(failure('PREVIOUS_WRITE_UNVERIFIED'), { writeAttempted: true }));
    if (waiting >= maxQueued) return Promise.reject(failure('MEMORY_QUEUE_FULL'));
    waiting++;
    const scope = { options, write, writeAttempted: false, failure: null };
    let rejectInterrupted, timer, abort;
    scope.interrupted = new Promise((_, reject) => { rejectInterrupted = reject; });
    // 此 Promise 也可能在工作启动前拒绝，始终安装处理器。
    void scope.interrupted.catch(() => {});
    const fail = error => {
      if (scope.failure) return;
      scope.failure = Object.assign(error, scope.writeAttempted ? { writeAttempted: true } : {});
      if (scope.writeAttempted) blocked.add(key);
      rejectInterrupted(scope.failure);
    };
    const arm = (ms, code) => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(failure(code)), Math.max(1, ms));
    };
    arm(queueTimeoutMs, 'MEMORY_QUEUE_TIMEOUT');
    if (options.signal) {
      abort = () => fail(failure(options.signal.reason?.code || 'MEMORY_CANCELLED'));
      options.signal.addEventListener('abort', abort, { once: true });
      if (options.signal.aborted) abort();
    }
    const queuedAt = performance.now();
    const prior = write ? tails.get(key) ?? Promise.resolve() : Promise.resolve();
    let leftQueue = false;
    const leaveQueue = () => { if (!leftQueue) { leftQueue = true; waiting--; } };
    const executing = prior.then(() => storage.run(scope, async () => {
      leaveQueue();
      check();
      if (write && blocked.has(key)) throw Object.assign(failure('PREVIOUS_WRITE_UNVERIFIED'), { writeAttempted: true });
      options.record?.('queue', performance.now() - queuedAt);
      arm(timeoutMs, 'JSON_FILE_TIMEOUT');
      return work();
    }));
    const pending = Promise.race([executing, scope.interrupted]).catch(error => {
      if (scope.writeAttempted) { blocked.add(key); error.writeAttempted = true; }
      throw error;
    }).finally(() => {
      leaveQueue(); clearTimeout(timer);
      if (abort) options.signal.removeEventListener('abort', abort);
    });
    if (write) {
      const tail = pending.catch(() => {});
      tails.set(key, tail);
      void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    }
    return pending;
  }
  return { run, check, io, measure, writing: () => current()?.write === true, options: () => current()?.options ?? {},
    // 诊断只公开数量，不暴露路径或原文。
    status: () => ({ queued: waiting, pendingIo: pendingIo.size, blocked: blocked.size }) };
}
module.exports = { createFileExecutor };
