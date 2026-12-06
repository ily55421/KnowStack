'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const stats = import('../renderer/ipc-stats.mjs');
const native = import('../renderer/native-memory.mjs');
const hostCall = import('../renderer/host-call.mjs');
const { createService } = require('../memory-service.js');
const manifest = require('../manifest.json');
const clone = x => JSON.parse(JSON.stringify(x));
const tick = () => new Promise(resolve => setImmediate(resolve));

test('ipc stats aggregate per channel and bound only the recent window', async () => {
  const { createIpcStats } = await stats;
  let clock = 1000;
  const s = createIpcStats({ limit: 3, now: () => clock });
  s.record({ key: 'sessionGet', ms: 4 });
  s.record({ key: 'sessionGet', ms: 6, ok: false });
  clock = 2000;
  s.record({ key: 'projectGroupList', ms: 10 });
  const snap = s.snapshot();
  assert.equal(snap.count, 3);
  assert.equal(snap.failures, 1);
  assert.equal(snap.totalMs, 20);
  assert.equal(snap.avgMs, 6.67);
  assert.equal(snap.recent.length, 3);
  assert.equal(snap.since, 1000);
  assert.equal(snap.until, 2000);
  assert.deepEqual(snap.byKey.map(a => a.key), ['projectGroupList', 'sessionGet']);
  assert.deepEqual(snap.byKey.find(a => a.key === 'sessionGet'), { key: 'sessionGet', count: 2, totalMs: 10, maxMs: 6, failures: 1, avgMs: 5 });
  assert.equal(s.size(), 3);
});

test('ipc stats reject invalid records and never store anything but key and duration', async () => {
  const { createIpcStats } = await stats;
  const s = createIpcStats();
  for (const bad of [{}, { key: '', ms: 1 }, { key: 'k', ms: -1 }, { key: 'k', ms: 'x' }, { key: 'k', ms: Number.NaN }]) {
    assert.throws(() => s.record(bad));
  }
  s.record({ key: 'sessionGet', ms: 2.3456 });
  const serialized = JSON.stringify(s.snapshot());
  assert.match(serialized, /sessionGet/);
  assert.doesNotMatch(serialized, /projectPath|sessionId|D:\/|knowstack-/);
  assert.equal(s.snapshot().recent[0].ms, 2.35);
  s.reset();
  assert.equal(s.snapshot().count, 0);
  assert.equal(s.snapshot().since, null);
});

test('mergeSnapshots and mergeWaits are pure and ignore malformed entries', async () => {
  const { mergeSnapshots, mergeWaits } = await stats;
  const input = [
    { count: 2, totalMs: 9, failures: 1, byKey: [{ key: 'a', count: 2, totalMs: 9, maxMs: 5, failures: 1 }], since: 10, until: 20 },
    { count: 1, totalMs: 4, failures: 0, byKey: [{ key: 'a', count: 1, totalMs: 4, maxMs: 4, failures: 0 }, { key: 'b', count: 1, totalMs: 0, maxMs: 0, failures: 0 }], since: 5, until: 30 },
  ];
  const frozen = clone(input);
  const merged = mergeSnapshots(input);
  assert.deepEqual(input, frozen, 'input must not be mutated');
  assert.equal(merged.count, 3);
  assert.equal(merged.totalMs, 13);
  assert.equal(merged.failures, 1);
  assert.equal(merged.since, 5);
  assert.equal(merged.until, 30);
  assert.deepEqual(merged.byKey.map(a => a.key), ['a', 'b']);
  assert.deepEqual(mergeSnapshots([null, {}, { byKey: 'x' }]), { count: 0, totalMs: 0, failures: 0, avgMs: 0, byKey: [], since: null, until: null });
  const waits = mergeWaits([{ operation: 'read', ms: 300 }, { operation: 'read', ms: 100 }, { operation: 'append', ms: 5 }, null, { operation: 'x' }, { operation: 'y', ms: -1 }]);
  assert.equal(waits.count, 3);
  assert.equal(waits.totalMs, 405);
  assert.equal(waits.maxMs, 300);
  assert.deepEqual(waits.byOperation.map(a => a.operation), ['read', 'append']);
  // Records without a queue/run pair count as pure queue time: an execution figure was never measured.
  assert.deepEqual(waits.byOperation[0], { operation: 'read', count: 2, totalMs: 400, queueMs: 400, runMs: 0, maxMs: 300, maxQueueMs: 300, maxRunMs: 0, failures: 0, avgMs: 200, avgQueueMs: 200, avgRunMs: 0 });
  // A split record reports the two halves separately instead of collapsing them into one average.
  const split = mergeWaits([{ operation: 'session', ms: 320, queueMs: 300, runMs: 20, status: 'session' }, { operation: 'read', ms: 40, queueMs: 35, runMs: 5, status: 'read' }]);
  assert.equal(split.count, 2); assert.equal(split.queueMs, 335); assert.equal(split.runMs, 25);
  assert.equal(split.avgQueueMs, 167.5); assert.equal(split.avgRunMs, 12.5);
  assert.equal(split.maxQueueMs, 300); assert.equal(split.maxRunMs, 20);
  assert.throws(() => mergeWaits('x'));
});

test('callHost timing is opt-in and never changes host-call behaviour', async () => {
  const { callHost } = await hostCall;
  const { createIpcStats } = await stats;
  const s = createIpcStats({ now: () => 0 });
  const bridge = { channels: { invoke: { sessionGet: 's' } }, async invoke() { return { ok: true, data: { session: { id: 'a' } } }; } };
  // Without stats the signature and result are unchanged.
  assert.deepEqual(await callHost(bridge, 'sessionGet', { id: 'a' }), { session: { id: 'a' } });
  assert.equal(s.snapshot().count, 0);
  let clock = 0;
  const timed = createIpcStats({ now: () => clock });
  assert.deepEqual(await callHost(bridge, 'sessionGet', { id: 'a' }, { stats: timed, clock: () => (clock += 7) }), { session: { id: 'a' } });
  assert.equal(timed.snapshot().count, 1);
  assert.equal(timed.snapshot().byKey[0].key, 'sessionGet');
  // A rejected call is still recorded, once, as a failure.
  const failing = { channels: { invoke: { projectGroupMemoryGet: 'g' } }, async invoke() { throw { code: 'NOT_FOUND' }; } };
  await assert.rejects(callHost(failing, 'projectGroupMemoryGet', {}, { stats: s }));
  assert.equal(s.snapshot().count, 1);
  assert.equal(s.snapshot().failures, 1);
});

test('every runNativeJob result carries content-free timings', async () => {
  const { runNativeJob } = await native;
  const sessions = { a: 'D:/alpha' };
  const groups = [{ id: 'ga', legacy: false, roots: [{ path: 'D:/alpha' }] }];
  const entries = [{ id: 'knowstack-' + 'a'.repeat(32), title: '标题', content: '正文内容。' }];
  const bridge = {
    channels: { invoke: { sessionGet: 'sessionGet', projectGroupList: 'projectGroupList', projectGroupMemoryGet: 'projectGroupMemoryGet', projectGroupMemorySave: 'projectGroupMemorySave' } },
    async invoke(key) {
      if (key === 'sessionGet') return { ok: true, data: { session: { id: 'a', projectPath: sessions.a, source: 'desktop' } } };
      if (key === 'projectGroupList') return { ok: true, data: { groups: clone(groups) } };
      if (key.endsWith('Save')) return { ok: true, data: {} };
      return { ok: true, data: { memory: { entries: clone(entries), content: 'x', updatedAt: '1' } } };
    },
  };
  const job = { operation: 'read', sessionId: 'a', projectPath: 'D:/alpha', expiresAt: Date.now() + 5000 };
  const result = await runNativeJob(bridge, job);
  assert.equal(result.status, 'read');
  assert.ok(result.timings && Array.isArray(result.timings.byKey), 'timings missing');
  assert.equal(result.timings.count, 3, 'a read job resolves session, project group and the memory list');
  assert.deepEqual(result.timings.byKey.map(a => a.key).sort(), ['projectGroupList', 'projectGroupMemoryGet', 'sessionGet']);
  assert.doesNotMatch(JSON.stringify(result.timings), /D:|alpha|正文|knowstack-/);
  // Failures also report timings so a slow failing call is still measurable.
  const broken = { channels: bridge.channels, async invoke() { throw { code: 'NOT_FOUND' }; } };
  const failed = await runNativeJob(broken, job);
  assert.equal(failed.status, 'failed');
  assert.ok(failed.timings && failed.timings.count >= 1);
});

test('service records bridge timings and queue waits, and stats returns raw bounded data', async t => {
  const sessions = { a: 'D:/alpha' };
  const groups = [{ id: 'ga', legacy: false, roots: [{ path: 'D:/alpha' }] }];
  const entries = [{ id: 'knowstack-' + 'a'.repeat(32), title: '标题', content: '正文内容。' }];
  const config = { autoSave: true, projectModes: '{}' };
  const service = createService({
    getSettings: async () => clone(config),
    setSettings: async partial => Object.assign(config, partial),
    rpcTimeout: 1000,
  });
  t.after(() => service.stop());
  const { runNativeJob } = await native;
  const bridge = {
    channels: { invoke: { sessionGet: 'sessionGet', projectGroupList: 'projectGroupList', projectGroupMemoryGet: 'projectGroupMemoryGet', projectGroupMemorySave: 'projectGroupMemorySave' } },
    async invoke(key) {
      if (key === 'sessionGet') return { ok: true, data: { session: { id: 'a', projectPath: sessions.a, source: 'desktop' } } };
      if (key === 'projectGroupList') return { ok: true, data: { groups: clone(groups) } };
      if (key.endsWith('Save')) return { ok: true, data: {} };
      return { ok: true, data: { memory: { entries: clone(entries), content: 'x', updatedAt: '1' } } };
    },
  };
  const { lease } = await service.renderer('connect', { version: manifest.version });
  const pump = async promise => {
    let done = false, value, error;
    Promise.resolve(promise).then(x => { done = true; value = x; }, e => { done = true; error = e; });
    for (let i = 0; i < 500 && !done; i++) {
      await tick();
      const job = await service.renderer('next', { lease });
      if (job) await service.renderer('report', { lease, id: job.id, result: await runNativeJob(bridge, job) });
    }
    if (error) throw error;
    return value;
  };
  const basis = await pump(service.read({}, { sessionId: 'a', turnId: 'turn1' }));
  assert.equal(basis.status, 'read');
  const statsNow = await service.renderer('stats', { lease });
  assert.ok(Array.isArray(statsNow.timings) && statsNow.timings.length >= 1);
  assert.ok(Array.isArray(statsNow.waits) && statsNow.waits.length >= 2, 'session and read each queue one job');
  for (const wait of statsNow.waits) {
    assert.ok(['read', 'session'].includes(wait.operation));
    assert.equal(typeof wait.ms, 'number');
    assert.ok(wait.ms >= 0);
  }
  assert.doesNotMatch(JSON.stringify(statsNow), /D:|alpha|正文|knowstack-/);
  // The store is bounded and keeps working after the cap.
  for (let i = 0; i < 260; i++) await pump(service.read({}, { sessionId: 'a', turnId: 'turn1' }));
  const capped = await service.renderer('stats', { lease });
  assert.equal(capped.timings.length, 200);
  assert.equal(capped.waits.length, 200);
});

test('timings are recorded for the panel but stripped from every tool and editor receipt', async t => {
  const sessions = { a: 'D:/alpha' };
  const groups = [{ id: 'ga', legacy: false, roots: [{ path: 'D:/alpha' }] }];
  const entries = [{ id: 'knowstack-' + 'a'.repeat(32), title: '标题', content: '正文内容。' }];
  const config = { autoSave: true, projectModes: '{}' };
  const service = createService({
    getSettings: async () => clone(config),
    setSettings: async partial => Object.assign(config, partial),
    rpcTimeout: 1000,
  });
  t.after(() => service.stop());
  const { runNativeJob } = await native;
  const bridge = {
    channels: { invoke: { sessionGet: 'sessionGet', projectGroupList: 'projectGroupList', projectGroupMemoryGet: 'projectGroupMemoryGet', projectGroupMemorySave: 'projectGroupMemorySave' } },
    async invoke(key, input) {
      if (key === 'sessionGet') return { ok: true, data: { session: { id: 'a', projectPath: sessions.a, source: 'desktop' } } };
      if (key === 'projectGroupList') return { ok: true, data: { groups: clone(groups) } };
      if (key.endsWith('Save')) { entries.length = 0; entries.push(...clone(input.entries)); return { ok: true, data: {} }; }
      return { ok: true, data: { memory: { entries: clone(entries), content: 'x', updatedAt: '1' } } };
    },
  };
  const { lease } = await service.renderer('connect', { version: manifest.version });
  const pump = async p => {
    let done = false, value, error;
    Promise.resolve(p).then(x => { done = true; value = x; }, e => { done = true; error = e; });
    for (let i = 0; i < 500 && !done; i++) {
      await tick();
      const job = await service.renderer('next', { lease });
      if (job) await service.renderer('report', { lease, id: job.id, result: await runNativeJob(bridge, job) });
    }
    if (error) throw error;
    return value;
  };
  const basis = await pump(service.read({}, { sessionId: 'a', turnId: 'turn1' }));
  const saved = await pump(service.remember({ readToken: basis.readToken, items: [{ title: '新结论', content: '新的结论内容。' }] }, { sessionId: 'a', turnId: 'turn1' }));
  assert.equal(saved.status, 'saved');
  // The model-visible receipt must stay exactly as before: no timing field, no channel names.
  assert.equal('timings' in saved, false, 'timings leaked into a tool receipt');
  assert.doesNotMatch(JSON.stringify(saved), /sessionGet|projectGroup|totalMs|byKey/);
  // The panel still sees them.
  const after = await service.renderer('stats', { lease });
  assert.ok(after.timings.length >= 2, 'read and append each contribute a snapshot');
  assert.ok(after.timings.some(s => s.byKey.some(a => a.key === 'projectGroupMemorySave')));
});

// A host error envelope resolves normally, so it must be marked explicitly: otherwise the most
// common failure form is counted as a successful timing and the panel shows a clean bill of health.
test('host error envelopes count as failed timings, and thrown errors too', async () => {
  const { callHost } = await hostCall;
  const { createIpcStats } = await stats;
  const channels = { invoke: { projectGroupMemoryGet: 'g', projectGroupMemorySave: 's' } };
  const stats_ = createIpcStats({ now: () => 0 });
  await assert.rejects(callHost({ channels, async invoke() { return { ok: false, error: { code: 'NOT_FOUND', message: 'PRIVATE' } }; } },
    'projectGroupMemoryGet', {}, { stats: stats_ }), e => e.code === 'HOST_NOT_FOUND');
  assert.equal(stats_.snapshot().count, 1);
  assert.equal(stats_.snapshot().failures, 1, 'error envelope must not count as a success');
  const thrown = createIpcStats({ now: () => 0 });
  await assert.rejects(callHost({ channels, async invoke() { throw { code: 'TIMEOUT', message: 'PRIVATE' }; } },
    'projectGroupMemorySave', {}, { stats: thrown }), e => e.code === 'HOST_TIMEOUT');
  assert.equal(thrown.snapshot().failures, 1);
  // A successful call still records exactly once, as a success.
  const good = createIpcStats({ now: () => 0 });
  await callHost({ channels, async invoke() { return { ok: true, data: { memory: {} } }; } }, 'projectGroupMemoryGet', {}, { stats: good });
  assert.equal(good.snapshot().failures, 0);
  assert.equal(good.snapshot().count, 1);
  // Private host text never reaches a timing record.
  assert.doesNotMatch(JSON.stringify(good.snapshot()) + JSON.stringify(stats_.snapshot()), /PRIVATE/);
});

test('mergeWaits surfaces failed and unverified outcomes with their safe error codes', async () => {
  const { mergeWaits } = await stats;
  const merged = mergeWaits([
    { operation: 'read', ms: 20, status: 'read' },
    { operation: 'append', ms: 200, status: 'unverified', errorCode: 'READ_BACK_MISMATCH' },
    { operation: 'append', ms: 180, status: 'failed', errorCode: 'HOST_NOT_FOUND' },
    { operation: 'append', ms: 5, status: 'skipped' },
    { operation: 'session', ms: 1, status: 'session' },
    { operation: 'append', ms: 9, status: 'failed', errorCode: 'not a safe code!' },
    { operation: 'append', ms: 9, status: 'failed' },
  ]);
  assert.equal(merged.count, 7);
  assert.equal(merged.failures, 4, 'failed and unverified both count; skipped does not');
  assert.deepEqual(merged.byStatus, [
    { status: 'failed', count: 3 }, { status: 'read', count: 1 },
    { status: 'session', count: 1 }, { status: 'skipped', count: 1 }, { status: 'unverified', count: 1 },
  ]);
  assert.deepEqual(merged.byErrorCode, [{ errorCode: 'HOST_NOT_FOUND', count: 1 }, { errorCode: 'READ_BACK_MISMATCH', count: 1 }]);
  // The most failing operation sorts first so the panel leads with it.
  assert.equal(merged.byOperation[0].operation, 'append');
  assert.deepEqual(merged.byOperation[0], { operation: 'append', count: 5, totalMs: 403, queueMs: 403, runMs: 0, maxMs: 200, maxQueueMs: 200, maxRunMs: 0, failures: 4, avgMs: 80.6, avgQueueMs: 80.6, avgRunMs: 0 });
  assert.equal(mergeWaits([]).failures, 0);
});

// Both of these settle as BRIDGE_TIMEOUT and, before the split, produced byte-identical records.
// The queue/run halves are the only thing that says one never ran at all.
test('mergeWaits separates an unclaimed timeout from a claimed-but-unreported one', async () => {
  const { mergeWaits } = await stats;
  const merged = mergeWaits([
    { operation: 'session', ms: 5000, queueMs: 5000, runMs: 0, status: 'failed', errorCode: 'BRIDGE_TIMEOUT' },
    { operation: 'session', ms: 5000, queueMs: 300, runMs: 4700, status: 'failed', errorCode: 'BRIDGE_TIMEOUT' },
  ]);
  assert.equal(merged.count, 2);
  assert.equal(merged.failures, 2);
  assert.equal(merged.queueMs, 5300);
  assert.equal(merged.runMs, 4700);
  assert.equal(merged.byOperation[0].maxQueueMs, 5000);
  assert.equal(merged.byOperation[0].maxRunMs, 4700);
});

// The whole point of the split: one tool call queues two jobs, and the second one used to wait a
// full 300ms tick on top of the first. Queue time is the polling interval; run time is real work.
test('service records queue and run separately, counts idle polls, and draws the read budget', async t => {
  const sessions = { a: 'D:/alpha' };
  const groups = [{ id: 'ga', legacy: false, roots: [{ path: 'D:/alpha' }] }];
  const entries = [{ id: 'knowstack-' + 'a'.repeat(32), title: '标题', content: '正文内容。' }];
  const config = { autoSave: true, projectModes: '{}' };
  let clock = Date.now();
  const service = createService({
    getSettings: async () => clone(config), setSettings: async partial => Object.assign(config, partial),
    now: () => clock, rpcTimeout: 30000, readTimeout: 5000,
  });
  t.after(() => service.stop());
  const { runNativeJob } = await native;
  const bridge = {
    channels: { invoke: { sessionGet: 'sessionGet', projectGroupList: 'projectGroupList', projectGroupMemoryGet: 'projectGroupMemoryGet', projectGroupMemorySave: 'projectGroupMemorySave' } },
    async invoke(key) {
      if (key === 'sessionGet') return { ok: true, data: { session: { id: 'a', projectPath: sessions.a, source: 'desktop' } } };
      if (key === 'projectGroupList') return { ok: true, data: { groups: clone(groups) } };
      if (key.endsWith('Save')) return { ok: true, data: {} };
      return { ok: true, data: { memory: { entries: clone(entries), content: 'x', updatedAt: '1' } } };
    },
  };
  const { lease } = await service.renderer('connect', { version: manifest.version });
  const pending = service.read({}, { sessionId: 'a', turnId: 'turn1' });
  await tick();
  clock += 120; // pure queue time: the renderer has not looked at the queue yet
  const session = await service.renderer('next', { lease });
  assert.equal(session.operation, 'session');
  assert.equal(session.expiresAt - clock, 5000, '读取执行预算从领取时开始，不包含排队时间');
  clock += 40; // host work inside the job
  await service.renderer('report', { lease, id: session.id, result: await runNativeJob(bridge, session) });
  await tick(); // the read job is only queued once the session check resolves
  clock += 90;
  const read = await service.renderer('next', { lease });
  assert.equal(read.operation, 'read');
  assert.equal(read.expiresAt - clock, 5000, '读取执行预算从领取时开始，不包含排队时间');
  clock += 30;
  await service.renderer('report', { lease, id: read.id, result: await runNativeJob(bridge, read) });
  assert.equal((await pending).status, 'read');
  const stats = await service.renderer('stats', { lease });
  assert.deepEqual(stats.waits.map(w => [w.operation, w.queueMs, w.runMs]), [['session', 120, 40], ['read', 90, 30]]);
  // An idle poll costs a call, hands over nothing, and is visible as such — that is the 93% figure.
  await service.renderer('next', { lease });
  const after = await service.renderer('stats', { lease });
  assert.equal(after.poll.claimed, 2);
  assert.ok(after.poll.idle >= 1);
  assert.equal(after.poll.calls, after.poll.claimed + after.poll.idle);
  assert.equal(after.log, null, 'no log was injected, so the panel is told persistence is off');
});

test('reads time out in the queue while a write job keeps the long total budget', async t => {
  const sessions = { a: 'D:/alpha' };
  const groups = [{ id: 'ga', legacy: false, roots: [{ path: 'D:/alpha' }] }];
  const entries = [{ id: 'knowstack-' + 'a'.repeat(32), title: '标题', content: '正文内容。' }];
  const config = { autoSave: true, projectModes: '{}' };
  const service = createService({
    getSettings: async () => clone(config), setSettings: async partial => Object.assign(config, partial),
    rpcTimeout: 30000, readTimeout: 300, queueTimeout: 300,
  });
  t.after(() => service.stop());
  const { runNativeJob } = await native;
  const bridge = {
    channels: { invoke: { sessionGet: 'sessionGet', projectGroupList: 'projectGroupList', projectGroupMemoryGet: 'projectGroupMemoryGet', projectGroupMemorySave: 'projectGroupMemorySave' } },
    async invoke(key, input) {
      if (key === 'sessionGet') return { ok: true, data: { session: { id: 'a', projectPath: sessions.a, source: 'desktop' } } };
      if (key === 'projectGroupList') return { ok: true, data: { groups: clone(groups) } };
      if (key.endsWith('Save')) { entries.length = 0; entries.push(...clone(input.entries)); return { ok: true, data: {} }; }
      return { ok: true, data: { memory: { entries: clone(entries), content: 'x', updatedAt: '1' } } };
    },
  };
  const { lease } = await service.renderer('connect', { version: manifest.version });
  // Nobody pumps: the session job times out on the queue budget instead of stalling for 30 seconds.
  const timedOut = await service.read({}, { sessionId: 'a', turnId: 'turn1' });
  assert.equal(timedOut.errorCode, 'BRIDGE_TIMEOUT');
  assert.equal(timedOut.status, 'failed', 'a timed-out read is not a write outcome, so never `unverified`');
  const afterTimeout = await service.renderer('stats', { lease });
  assert.equal(afterTimeout.waits.length, 1);
  assert.ok(afterTimeout.waits[0].ms >= 200, `expected a real timeout, got ${afterTimeout.waits[0].ms}`);
  assert.equal(afterTimeout.waits[0].queueMs, afterTimeout.waits[0].ms, 'nobody claimed it, so it all queued');
  assert.equal(afterTimeout.waits[0].runMs, 0);
  // A write still draws the long budget: a timed-out write must remain possible to mark unverified.
  const pump = async p => {
    let done = false, value, error;
    Promise.resolve(p).then(x => { done = true; value = x; }, e => { done = true; error = e; });
    for (let i = 0; i < 500 && !done; i++) {
      await tick();
      const job = await service.renderer('next', { lease });
      if (job) await service.renderer('report', { lease, id: job.id, result: await runNativeJob(bridge, job) });
    }
    if (error) throw error;
    return value;
  };
  const basis = await pump(service.read({}, { sessionId: 'a', turnId: 'turn2' }));
  assert.equal(basis.status, 'read');
  const before = Date.now();
  const pending = service.remember({ readToken: basis.readToken, items: [{ title: '新结论', content: '新的结论内容。' }] }, { sessionId: 'a', turnId: 'turn2' });
  await tick();
  // `remember` re-checks the session inside `save`, so the write job is not the first one queued.
  let append = null;
  for (let i = 0; i < 10 && !append; i++) {
    await tick();
    const job = await service.renderer('next', { lease });
    if (!job) continue;
    if (job.operation === 'append') { append = job; break; }
    await service.renderer('report', { lease, id: job.id, result: await runNativeJob(bridge, job) });
  }
  assert.ok(append, 'the write job must eventually be queued');
  assert.ok(append.expiresAt - before >= 29000, 'a write job must draw the long budget');
  await service.renderer('report', { lease, id: append.id, result: await runNativeJob(bridge, append) });
  assert.equal((await pending).status, 'saved');
});

// Persistence is wired in, not assumed: a log that swallows every write must not change any result.
test('service keeps working when the injected log cannot persist', async t => {
  const sessions = { a: 'D:/alpha' };
  const groups = [{ id: 'ga', legacy: false, roots: [{ path: 'D:/alpha' }] }];
  const entries = [{ id: 'knowstack-' + 'a'.repeat(32), title: '标题', content: '正文内容。' }];
  const config = { autoSave: true, projectModes: '{}' };
  const service = createService({
    getSettings: async () => clone(config), setSettings: async partial => Object.assign(config, partial),
    rpcTimeout: 1000, log: { records: () => [], append: () => { throw new Error('log exploded'); }, status: () => ({ enabled: false }), stop: () => Promise.resolve(false) },
  });
  t.after(() => service.stop());
  const { runNativeJob } = await native;
  const bridge = {
    channels: { invoke: { sessionGet: 'sessionGet', projectGroupList: 'projectGroupList', projectGroupMemoryGet: 'projectGroupMemoryGet', projectGroupMemorySave: 'projectGroupMemorySave' } },
    async invoke(key, input) {
      if (key === 'sessionGet') return { ok: true, data: { session: { id: 'a', projectPath: sessions.a, source: 'desktop' } } };
      if (key === 'projectGroupList') return { ok: true, data: { groups: clone(groups) } };
      // The store must actually change, otherwise the read-back check legitimately fails.
      if (key.endsWith('Save')) { entries.length = 0; entries.push(...clone(input.entries)); return { ok: true, data: {} }; }
      return { ok: true, data: { memory: { entries: clone(entries), content: 'x', updatedAt: '1' } } };
    },
  };
  const { lease } = await service.renderer('connect', { version: manifest.version });
  const pump = async p => {
    let done = false, value, error;
    Promise.resolve(p).then(x => { done = true; value = x; }, e => { done = true; error = e; });
    for (let i = 0; i < 500 && !done; i++) {
      await tick();
      const job = await service.renderer('next', { lease });
      if (job) await service.renderer('report', { lease, id: job.id, result: await runNativeJob(bridge, job) });
    }
    if (error) throw error;
    return value;
  };
  const basis = await pump(service.read({}, { sessionId: 'a', turnId: 'turn1' }));
  assert.equal(basis.status, 'read');
  const saved = await pump(service.remember({ readToken: basis.readToken, items: [{ title: '新结论', content: '新的结论内容。' }] }, { sessionId: 'a', turnId: 'turn1' }));
  assert.equal(saved.status, 'saved');
  const stats = await service.renderer('stats', { lease });
  assert.ok(stats.waits.length >= 2);
  assert.equal(stats.log.enabled, false);
});

// `Date.now()` follows the system clock; an NTP step backwards used to turn a successful host call
// into a failure because the stats module rejects a negative duration.
test('a clock that runs backwards can never change a host call result', async () => {
  const { callHost } = await hostCall;
  const { createIpcStats } = await stats;
  const bridge = { channels: { invoke: { sessionGet: 's' } }, async invoke() { return { ok: true, data: { session: { id: 'a' } } }; } };
  const ticks = [10, 9, 8, 7];
  const stats_ = createIpcStats();
  assert.deepEqual(await callHost(bridge, 'sessionGet', {}, { stats: stats_, clock: () => ticks.shift() }), { session: { id: 'a' } });
  // The unusable record is dropped rather than written, and the call itself still succeeded.
  assert.equal(stats_.snapshot().count, 0);
  // Without stats the behaviour is byte-for-byte the old one.
  assert.deepEqual(await callHost(bridge, 'sessionGet', {}), { session: { id: 'a' } });
});

const operationRecord = (over = {}) => ({ kind: 'operation', at: 1000, backend: 'json-file', operation: 'search', phase: 'total', ms: 10, status: 'searched', ...over });

test('mergeOperations counts only total outcomes and uses successful nearest-rank percentiles', async () => {
  const { mergeOperations } = await stats;
  const records = Array.from({ length: 20 }, (_, i) => operationRecord({ at: i, ms: i + 1 }));
  records.push(operationRecord({ status: 'failed', ms: 10000, errorCode: 'JSON_FILE_CONFLICT' }),
    operationRecord({ status: 'unverified', ms: 20000, errorCode: 'READ_BACK_MISMATCH' }),
    operationRecord({ status: 'cancelled', ms: 30000, errorCode: 'OPERATION_CANCELLED' }),
    operationRecord({ phase: 'file_read', status: 'failed', ms: 40000, errorCode: 'JSON_FILE_READ_FAILED' }),
    operationRecord({ phase: 'file_read', status: 'ok', ms: 40 }),
    operationRecord({ phase: 'parse_validate', status: 'ok', ms: 50 }));
  const before = clone(records); const result = mergeOperations(records);
  assert.deepEqual(records, before, '聚合不能修改原始数组或记录');
  assert.equal(result.recordCount, 26); assert.equal(result.count, 23); assert.equal(result.successes, 20);
  assert.equal(result.failed, 1); assert.equal(result.unverified, 1); assert.equal(result.cancelled, 1);
  assert.equal(result.failureRate, 1 / 23, '未知与取消保留在完整操作分母内');
  assert.equal(result.totalMs, 210); assert.equal(result.avgMs, 10.5); assert.equal(result.maxMs, 20);
  assert.equal(result.p50Ms, 10); assert.equal(result.p95Ms, 19, '阶段与失败时延不能混入成功分位数');
  assert.equal(result.byOperation.length, 1); assert.equal(result.byOperation[0].phase, 'total');
  assert.equal(result.byOperation[0].count, 23); assert.equal(result.byPhase.length, 2);
  const read = result.byPhase.find(a => a.phase === 'file_read');
  assert.equal(read.count, 2); assert.equal(read.failed, 1); assert.equal(read.avgMs, 40);
  assert.equal('p95Ms' in read, false, '阶段表不提供完整操作分位数');
  assert.deepEqual(result.byStatus.map(a => [a.status, a.count]), [['searched', 20], ['cancelled', 1], ['failed', 1], ['unverified', 1]]);
  assert.equal(result.byErrorCode.some(a => a.errorCode === 'JSON_FILE_READ_FAILED'), false, '同一失败的阶段码不能重复计入完整操作');
});

test('mergeOperations separates operation groups, empty success samples and settled business outcomes', async () => {
  const { mergeOperations } = await stats;
  const result = mergeOperations([
    operationRecord({ operation: 'append', status: 'unverified' }),
    operationRecord({ operation: 'append', status: 'failed' }),
    operationRecord({ operation: 'append', status: 'cancelled' }),
    operationRecord({ operation: 'read', status: 'read', ms: 5 }),
    operationRecord({ operation: 'review', status: 'rejected', ms: 8 }),
    operationRecord({ operation: 'review', status: 'approved', ms: 12 }),
    operationRecord({ operation: 'append', phase: 'queue', status: 'ok', ms: 70 }),
    operationRecord({ operation: 'review', phase: 'queue', status: 'ok', ms: 80 }),
  ]);
  const append = result.byOperation.find(a => a.operation === 'append');
  assert.equal(append.count, 3); assert.equal(append.successes, 0);
  assert.equal(append.p50Ms, null); assert.equal(append.p95Ms, null); assert.equal(append.avgMs, 0);
  assert.equal(append.failureRate, 1 / 3);
  assert.equal(result.byOperation.find(a => a.operation === 'review').successes, 2, '已完成的拒绝审批是明确业务结果');
  assert.deepEqual(result.byPhase.map(a => a.operation).sort(), ['append', 'review']);
  for (const input of [undefined, null, 'PRIVATE', {}, []]) {
    const empty = mergeOperations(input);
    assert.equal(empty.count, 0); assert.equal(empty.recordCount, 0); assert.equal(empty.failureRate, 0);
    assert.equal(empty.p50Ms, null); assert.equal(empty.p95Ms, null); assert.deepEqual(empty.records, []);
  }
});

test('operation aggregation rejects unsafe values and bounds validation and export work', async () => {
  const { mergeOperations, sanitizeOperation, DEFAULT_OPERATION_LIMIT } = await stats;
  const bad = [null, [], 'PRIVATE', operationRecord({ kind: 'bridge' }), operationRecord({ backend: 'PRIVATE' }),
    ...[{ operation: 'PRIVATE' }, { phase: 'PRIVATE' }, { status: 'PRIVATE' }, { at: NaN }, { at: -1 }, { ms: Infinity },
      { ms: '2' }, { bytes: -1 }, { bytes: 2.5 }, { entries: Number.MAX_SAFE_INTEGER + 1 }, { cacheHit: 'PRIVATE' }].map(operationRecord)];
  assert.equal(mergeOperations(bad).recordCount, 0);
  const input = operationRecord({ content: 'PRIVATE_BODY', projectPath: 'PRIVATE_PATH', sessionId: 'PRIVATE_SESSION', token: 'PRIVATE_TOKEN',
    extra: 'PRIVATE_EXTRA', errorCode: 'unsafe PRIVATE message', bytes: 0, entries: 0, cacheHit: false });
  const result = mergeOperations([input]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|content|projectPath|sessionId|token|extra|errorCode/);
  assert.deepEqual(sanitizeOperation(input), operationRecord({ bytes: 0, entries: 0, cacheHit: false }));
  const records = Array.from({ length: DEFAULT_OPERATION_LIMIT + 10 }, (_, at) => operationRecord({ at }));
  const bounded = mergeOperations(records, { limit: Number.MAX_SAFE_INTEGER });
  assert.equal(bounded.records.length, DEFAULT_OPERATION_LIMIT); assert.equal(bounded.since, 10);
  assert.equal(bounded.count, DEFAULT_OPERATION_LIMIT);
  assert.deepEqual(mergeOperations(records, { limit: 2 }).records.map(r => r.at), [DEFAULT_OPERATION_LIMIT + 8, DEFAULT_OPERATION_LIMIT + 9]);
  assert.equal(mergeOperations(records, { limit: -1 }).limit, DEFAULT_OPERATION_LIMIT);
  assert.deepEqual(mergeOperations(records), mergeOperations(records), '刷新不能累积上一次聚合结果');
  const huge = mergeOperations([operationRecord({ ms: Number.MAX_VALUE }), operationRecord({ ms: Number.MAX_VALUE })]);
  for (const key of ['totalMs', 'avgMs', 'maxMs', 'p50Ms', 'p95Ms']) assert.equal(Number.isFinite(huge[key]), true, key);
});
