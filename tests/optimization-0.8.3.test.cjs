'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createService } = require('../memory-service.js');
const { createTimingLog } = require('../timing-log.js');
const manifest = require('../manifest.json');
const tick = () => new Promise(resolve => setImmediate(resolve));

function modeRig(t, read) {
  let reads = 0;
  const config = { autoSave: true, autoDelete: false };
  const service = createService({
    getSession: async ({ sessionId }) => ({ sessionId, projectPath: sessionId === 'b' ? 'D:/Beta' : 'D:/Alpha', source: 'desktop' }),
    getSettings: async () => { reads++; return read ? read(reads, config) : { ...config }; },
    setSettings: async patch => Object.assign(config, patch),
  });
  t.after(() => service.stop());
  return { service, config, reads: () => reads, get: (sessionId = 'a') => service.mode({ action: 'get', sessionId }) };
}

test('mode lookups share an in-flight project read but never cache a settled result', async t => {
  let release;
  const r = modeRig(t, async (count, config) => {
    if (count === 1) await new Promise(resolve => { release = resolve; });
    return { ...config };
  });
  const pending = Array.from({ length: 16 }, (_, index) => r.get(index % 2 ? 'a' : 'c'));
  await tick();
  assert.equal(r.reads(), 1);
  release();
  assert.ok((await Promise.all(pending)).every(value => value.autoSave === true));
  r.config.autoSave = false;
  assert.equal((await r.get()).autoSave, false);
  assert.equal(r.reads(), 2);
});

test('mode lookup failures are shared only while pending and a later lookup recovers', async t => {
  let reject;
  const r = modeRig(t, async (count, config) => {
    if (count === 1) await new Promise((_resolve, fail) => { reject = fail; });
    return { ...config };
  });
  const failed = Promise.allSettled([r.get(), r.get(), r.get()]);
  await tick();
  assert.equal(r.reads(), 1);
  reject(new Error('PRIVATE'));
  assert.ok((await failed).every(value => value.status === 'rejected'));
  assert.equal((await r.get()).autoSave, true);
  assert.equal(r.reads(), 2);
});

test('different project mode lookups remain separate and queued setting writes invalidate old reads', async t => {
  let release;
  const r = modeRig(t, async (count, config) => {
    const snapshot = { ...config };
    if (count === 1) await new Promise(resolve => { release = resolve; });
    return snapshot;
  });
  const old = r.get();
  await tick();
  const change = r.service.mode({ action: 'set', sessionId: 'a', autoSave: false });
  await tick();
  const afterChange = r.get();
  const otherProject = r.get('b');
  release();
  assert.equal((await old).autoSave, true);
  assert.equal((await change).autoSave, false);
  assert.equal((await afterChange).autoSave, false);
  assert.equal((await otherProject).autoSave, true);
  assert.equal((await r.get()).autoSave, false);
});

test('timeout diagnostics distinguish queue and claimed stages without changing tool receipts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const log = createTimingLog({ flushMs: 0, pluginVersion: manifest.version, instanceId: '12345678-1234-4234-8234-123456789abc' });
  const service = createService({
    getSession: async ({ sessionId }) => ({ sessionId, projectPath: 'D:/PRIVATE', source: 'desktop' }),
    getSettings: async () => ({}), setSettings: async () => {}, readTimeout: 100, queueTimeout: 100, log,
  });
  t.after(() => service.stop());
  const { lease } = await service.renderer('connect', { version: manifest.version });
  const queued = service.read({}, { sessionId: 'PRIVATE', turnId: 'PRIVATE' });
  await tick();
  t.mock.timers.tick(100);
  assert.equal((await queued).errorCode, 'BRIDGE_TIMEOUT');
  const claimed = service.read({}, { sessionId: 'PRIVATE', turnId: 'PRIVATE' });
  await tick();
  const job = await service.renderer('next', { lease });
  t.mock.timers.tick(100);
  const receipt = await claimed;
  assert.equal(receipt.status, 'failed');
  assert.equal('timings' in receipt, false);
  assert.equal('phase' in receipt, false);
  const statistics = await service.renderer('stats', { lease });
  assert.deepEqual(statistics.waits.map(record => record.phase), ['queue_timeout', 'claimed_timeout']);
  assert.equal(statistics.poll.lastClaimAt, 1100);
  assert.deepEqual(await service.renderer('report', { lease, id: job.id, result: { status: 'failed', errorCode: 'EXPIRED_OR_UNLOADED' } }), { accepted: false });
  for (const record of log.records()) {
    assert.equal(record.pluginVersion, manifest.version);
    assert.equal(record.schemaVersion, 1);
  }
  assert.doesNotMatch(JSON.stringify(log.records()), /PRIVATE|sessionId|turnId|projectPath/);
});

test('native read jobs get a 30s default execution budget', async t => {
  const service = createService({
    getSession: async ({ sessionId }) => ({ sessionId, projectPath: 'D:/alpha', source: 'desktop' }),
    getSettings: async () => ({ storageBackend: 'native' }),
    setSettings: async () => {},
    now: () => 1000,
  });
  t.after(() => service.stop());
  const { lease } = await service.renderer('connect', { version: manifest.version });
  const pending = service.read({}, { sessionId: 'a', turnId: 'turn1' });
  await tick();
  const job = await service.renderer('next', { lease });
  assert.equal(job.operation, 'read');
  assert.equal(job.expiresAt - 1000, 30000);
  await service.stop();
  assert.equal((await pending).errorCode, 'PLUGIN_UNLOADED');
});

test('native read diagnostics retain up to four timed-out slots until the underlying IPC settles', async t => {
  const { runNativeJob } = await import('../renderer/native-memory.mjs');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const releases = [];
  const bridge = { channels: { invoke: { sessionGet: 'sessionGet' } }, invoke: () => new Promise(resolve => { releases.push(resolve); }) };
  const timedOut = [];
  for (const sessionId of ['first', 'second', 'third', 'fourth']) {
    const job = runNativeJob(bridge, { operation: 'session', sessionId, expiresAt: Date.now() + 100 });
    await tick();
    t.mock.timers.tick(100);
    timedOut.push(await job);
  }
  assert.ok(timedOut.every(result => result.errorCode === 'EXPIRED_OR_UNLOADED'));
  assert.deepEqual(timedOut.map(result => result.timings.pendingReadJobs), [1, 2, 3, 4]);
  assert.deepEqual(timedOut.map(result => result.timings.lastReadStartedAt), [1000, 1100, 1200, 1300]);
  const blocked = await runNativeJob(bridge, { operation: 'session', sessionId: 'blocked', expiresAt: Date.now() + 100 });
  assert.equal(blocked.errorCode, 'HOST_BUSY');
  assert.equal(blocked.timings.pendingReadJobs, 4);
  for (const release of releases) release({ ok: true, data: {} });
  await tick();
  bridge.invoke = async () => ({ ok: true, data: { session: { id: 'PRIVATE', projectPath: 'D:/PRIVATE', source: 'desktop' } } });
  const recovered = await runNativeJob(bridge, { operation: 'session', sessionId: 'PRIVATE', expiresAt: Date.now() + 100 });
  assert.equal(recovered.status, 'session');
  assert.equal(recovered.timings.pendingReadJobs, 0);
  assert.doesNotMatch(JSON.stringify(recovered.timings), /PRIVATE|sessionId|projectPath/);
});

test('read-state metadata is available only to statistics and persists through the log sanitizer', async t => {
  const log = createTimingLog({ flushMs: 0, pluginVersion: manifest.version });
  const service = createService({ getSettings: async () => ({}), setSettings: async () => {}, log });
  t.after(() => service.stop());
  const { lease } = await service.renderer('connect', { version: manifest.version });
  const pending = service.read({}, { sessionId: 'PRIVATE', turnId: 'PRIVATE' });
  await tick();
  const job = await service.renderer('next', { lease });
  const timings = { count: 1, totalMs: 5, failures: 0, since: 1000, until: 1005, pendingReadJobs: 1, lastReadStartedAt: 1000,
    byKey: [{ key: 'sessionGet', count: 1, totalMs: 5, maxMs: 5, failures: 0 }] };
  await service.renderer('report', { lease, id: job.id, result: { status: 'failed', errorCode: 'HOST_BUSY', timings } });
  const receipt = await pending;
  assert.equal(receipt.errorCode, 'HOST_BUSY');
  assert.equal('timings' in receipt, false);
  const statistics = await service.renderer('stats', { lease });
  assert.equal(statistics.readState.pendingReadJobs, 1);
  assert.equal(log.records().find(record => record.kind === 'bridge').pendingReadJobs, 1);
  assert.doesNotMatch(JSON.stringify(log.records()), /PRIVATE|sessionId|projectPath/);
});
