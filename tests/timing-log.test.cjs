'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTimingLog, sanitize, parse, DEFAULT_PATH, DEFAULT_MAX_LINES, DEFAULT_WRITE_TIMEOUT_MS } = require('../timing-log.js');

// An in-memory stand-in for the host's `pi.fs`: read throws when the file is absent, exactly like a
// first run or a workspace that was never opened.
function memoryFs() {
  const files = new Map();
  return {
    files,
    readText: async path => { if (!files.has(path)) throw new Error('ENOENT'); return files.get(path); },
    writeText: async (path, content) => { files.set(path, content); },
  };
}
const wait = (over = {}) => ({ kind: 'wait', at: 1000, operation: 'read', queueMs: 300, runMs: 12.5, ms: 312.5, status: 'read', ...over });
const timing = (over = {}) => ({ kind: 'timing', at: 1000, key: 'sessionGet', ms: 4.2, ok: true, ...over });
const bridge = (over = {}) => ({ kind: 'bridge', at: 1000, count: 2, totalMs: 9, failures: 1, since: 10, until: 20,
  byKey: [{ key: 'sessionGet', count: 2, totalMs: 9, maxMs: 5, failures: 1 }], ...over });
const operation = (over = {}) => ({ kind: 'operation', at: 1000, backend: 'json-file', operation: 'search', phase: 'total', ms: 12.5, status: 'searched', ...over });

test('timing log persists records, reloads them across instances and bounds the file', async () => {
  const fs = memoryFs();
  const log = createTimingLog({ fs, maxLines: 3, flushMs: 0 });
  assert.equal(log.status().enabled, true);
  assert.equal(log.status().path, DEFAULT_PATH);
  assert.equal(log.status().lines, 0);
  assert.deepEqual(log.append(timing()), { kind: 'timing', at: 1000, key: 'sessionGet', ms: 4.2, ok: true });
  log.append(wait()); log.append(bridge());
  assert.equal(log.status().lines, 3);
  assert.equal(await log.flush(), true);
  assert.equal(fs.files.get(DEFAULT_PATH).split('\n').filter(Boolean).length, 3);
  // Nothing dirty means nothing written twice.
  assert.equal(await log.flush(), false);
  // A fresh instance over the same file sees the history: persistence survives a reload.
  const reloaded = createTimingLog({ fs, maxLines: 3, flushMs: 0 });
  await reloaded.load();
  assert.deepEqual(reloaded.records().map(r => r.kind), ['timing', 'wait', 'bridge']);
  assert.equal(reloaded.records()[1].queueMs, 300);
  assert.equal(reloaded.records()[2].byKey[0].key, 'sessionGet');
  // Bounded: only the most recent lines survive, and the file never grows past the cap.
  for (let i = 0; i < 4; i++) reloaded.append(timing({ at: 2000 + i }));
  await reloaded.flush();
  const third = createTimingLog({ fs, maxLines: 3, flushMs: 0 });
  await third.load();
  assert.equal(third.records().length, 3);
  assert.equal(third.records().at(-1).at, 2003);
  assert.equal(third.status().lines, 3);
  assert.ok(fs.files.get(DEFAULT_PATH).split('\n').filter(Boolean).length <= 3);
});

test('timing log refuses anything that is not a content-free record', () => {
  // Memory content, project paths, session ids and host messages cannot be written at all, even if a
  // caller passes them: the shape is the only gate, and it is checked here rather than upstream.
  for (const bad of [
    null, undefined, 'x', {}, { kind: 'other', at: 1 },
    { kind: 'timing', at: 1, key: 'D:/alpha', ms: 1 },
    { kind: 'timing', at: 1, key: 'sessionGet' },
    { kind: 'timing', at: 1, key: 'sessionGet', ms: -1 },
    { kind: 'timing', at: 1, key: 'sessionGet', ms: Number.NaN },
    { kind: 'timing', at: -5, key: 'sessionGet', ms: 1 },
    { kind: 'timing', at: 1, key: '正文内容', ms: 1 },
    wait({ operation: 'invented' }), wait({ status: 'private host message' }),
    wait({ ms: -1 }), wait({ runMs: '5' }), wait({ queueMs: undefined }),
    bridge({ byKey: [] }), bridge({ byKey: [{ key: 'sessionGet', count: 1 }] }),
    bridge({ byKey: [{ key: 'D:/alpha', count: 1, totalMs: 1, maxMs: 1, failures: 0 }] }),
    bridge({ since: null }), bridge({ totalMs: 'x' }),
  ]) assert.equal(sanitize(bad), null, JSON.stringify(bad));
  // A safe error code survives; an unsafe one is dropped from the record rather than written.
  assert.equal(sanitize(wait({ status: 'failed', errorCode: 'HOST_NOT_FOUND' })).errorCode, 'HOST_NOT_FOUND');
  const stripped = sanitize(wait({ status: 'failed', errorCode: 'not a safe code!' }));
  assert.equal(stripped.status, 'failed');
  assert.equal('errorCode' in stripped, false);
  assert.equal(stripped.queueMs, 300);
  assert.doesNotMatch(JSON.stringify(stripped), /not a safe code/);
  // Corrupt and blank lines are skipped instead of failing the load.
  assert.deepEqual(parse(`not json\n\n${JSON.stringify(wait())}\n`, 10), [wait()]);
  assert.deepEqual(parse('', 10), []);
  // parse keeps only the newest lines once the cap is reached.
  assert.deepEqual(parse([timing({ at: 1 }), timing({ at: 2 }), timing({ at: 3 })].map(r => JSON.stringify(r)).join('\n'), 2).map(r => r.at), [2, 3]);
});

test('timing log degrades silently and never throws into memory work', async () => {
  const broken = { readText: async () => { throw new Error('PERMISSION_DENIED'); }, writeText: async () => { throw new Error('EROFS'); } };
  const log = createTimingLog({ fs: broken, flushMs: 0 });
  log.start();
  await log.load();
  assert.equal(log.status().enabled, true, 'a read failure is not yet a persistence failure');
  assert.ok(log.append(timing()) !== null, 'recording keeps working');
  assert.equal(await log.flush(), false);
  assert.equal(log.status().enabled, false);
  assert.equal(log.status().reason, 'write_failed');
  assert.equal(await log.stop(), false);
  // Once persistence is known impossible, further writes are skipped rather than retried forever.
  assert.equal(await log.flush(), false);
  // No fs at all: memory-only, still fully usable, and the panel can say so.
  const none = createTimingLog({ flushMs: 0 });
  none.start();
  assert.equal(none.status().enabled, false);
  assert.equal(none.records().length, 0);
  await none.stop();
  // A rejected read must not leave a half-loaded state behind.
  const rejecting = createTimingLog({ fs: { readText: async () => { throw new Error('x'); }, writeText: async () => {} }, flushMs: 0 });
  await rejecting.load();
  assert.deepEqual(rejecting.records(), []);
});

test('timing log flushes on a timer and writes the last records on stop', async () => {
  const fs = memoryFs();
  let scheduled = null;
  const log = createTimingLog({ fs, flushMs: 50, setTimeout: fn => { scheduled = fn; return { unref() {} }; }, clearTimeout: () => { scheduled = null; } });
  log.start();
  await log.load();
  log.append(timing());
  assert.equal(typeof scheduled, 'function', 'the periodic flush must be armed');
  scheduled();
  // A macrotask boundary lets the whole flush chain settle, not just two of its microtasks.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fs.files.has(DEFAULT_PATH), true);
  // Whatever arrived after the last periodic flush is written by the final one, even though `stop`
  // has already flipped the flag that would otherwise refuse a write.
  log.append(timing({ at: 2000 }));
  assert.equal(await log.stop(), true);
  assert.equal(scheduled, null, 'the timer must be cleared');
  const back = createTimingLog({ fs, flushMs: 0 });
  await back.load();
  assert.deepEqual(back.records().map(r => r.at), [1000, 2000]);
});

test('timing log defaults are safe for a real workspace', () => {
  assert.equal(DEFAULT_PATH, '.knowstack/timings.jsonl');
  assert.equal(DEFAULT_MAX_LINES, 2000);
  assert.equal(DEFAULT_WRITE_TIMEOUT_MS, 1000);
  const log = createTimingLog();
  assert.equal(log.status().path, DEFAULT_PATH);
  assert.equal(log.status().enabled, false);
});

test('stop flushes records appended while a write is already in flight', async () => {
  const files = new Map();
  // Each write settles only when the test releases it. A record that arrives while one is
  // running would previously be dropped: the final flush saw "already flushing" and gave up.
  const releases = [];
  const fs = {
    readText: async () => { throw new Error('ENOENT'); },
    writeText: async (path, content) => { await new Promise(resolve => releases.push(resolve)); files.set(path, content); },
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const log = createTimingLog({ fs, flushMs: 0 });
  log.start();
  await log.load();
  log.append(wait());
  const inFlight = log.flush();
  await settle();
  assert.equal(releases.length, 1, 'the first write must be in flight');
  log.append(wait({ at: 2000 }));
  const stopped = log.stop();
  await settle();
  assert.equal(releases.length, 1, 'stop waits for the in-flight write instead of queueing a second');
  releases.shift()();
  await inFlight;
  await settle();
  assert.equal(releases.length, 1, 'records appended during the write trigger exactly one follow-up');
  releases.shift()();
  assert.equal(await stopped, true);
  const reloaded = createTimingLog({ fs: { readText: async () => files.get(DEFAULT_PATH), writeText: async () => {} }, flushMs: 0 });
  await reloaded.load();
  assert.deepEqual(reloaded.records().map(r => r.at), [1000, 2000]);
  // `restored` reports only what came from disk, never this session's own records.
  assert.deepEqual(reloaded.restored().map(r => r.at), [1000, 2000]);
});

test('startup load keeps records appended while the history read is still pending', async () => {
  const files = new Map([[DEFAULT_PATH, JSON.stringify(wait({ at: 500 }))]]);
  let release;
  const fs = {
    readText: async () => { await new Promise(resolve => { release = resolve; }); return files.get(DEFAULT_PATH); },
    writeText: async () => {},
  };
  const log = createTimingLog({ fs, flushMs: 0 });
  log.start();
  await Promise.resolve();
  // Appended before the history read resolves: it must survive the merge, not be replaced by it.
  log.append(wait({ at: 1500 }));
  release();
  await log.load();
  assert.deepEqual(log.records().map(r => r.at), [500, 1500]);
  assert.deepEqual(log.restored().map(r => r.at), [500]);
});

test('startup flush, timer and stop wait for history before writing once', async () => {
  const history = JSON.stringify(wait({ at: 500 }));
  let releaseRead, scheduled;
  const writes = [];
  const log = createTimingLog({
    fs: { readText: () => new Promise(resolve => { releaseRead = resolve; }), writeText: async (_path, text) => writes.push(text) },
    flushMs: 50, setTimeout: fn => { scheduled = fn; return 1; }, clearTimeout: () => { scheduled = null; },
  });
  log.start();
  await new Promise(resolve => setImmediate(resolve));
  log.append(wait({ at: 1500 }));
  const flushing = log.flush();
  scheduled();
  const stopping = log.stop();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 0);
  releaseRead(history);
  await Promise.all([flushing, stopping]);
  assert.equal(writes.length, 1);
  assert.deepEqual(parse(writes[0], 10).map(record => record.at), [500, 1500]);
  assert.deepEqual(log.restored().map(record => record.at), [500]);
  assert.equal(scheduled, null);
});

test('history read deadline preserves disk and ignores late data on shutdown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let releaseRead;
  const writes = [];
  const log = createTimingLog({ fs: { readText: () => new Promise(resolve => { releaseRead = resolve; }), writeText: async (_path, text) => writes.push(text) }, flushMs: 0, loadTimeoutMs: 100 });
  log.start();
  await Promise.resolve();
  log.append(wait({ at: 1500 }));
  const stopped = log.stop();
  t.mock.timers.tick(100);
  assert.equal(await stopped, false);
  assert.equal(log.status().reason, 'read_timeout');
  releaseRead(JSON.stringify(wait({ at: 500 })));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(log.records().map(record => record.at), [1500]);
  assert.equal(writes.length, 0);
});

test('diagnostic metadata is validated, tagged per load and preserved across reload', async () => {
  const metadata = { schemaVersion: 1, pluginVersion: '0.9.0', instanceId: '12345678-1234-4234-8234-123456789abc' };
  const fs = memoryFs();
  const log = createTimingLog({ fs, flushMs: 0, ...metadata });
  await log.load();
  log.append(wait({ phase: 'queue_timeout', status: 'failed', errorCode: 'BRIDGE_TIMEOUT', projectPath: 'PRIVATE', sessionId: 'PRIVATE', content: 'PRIVATE' }));
  log.append(bridge({ pendingReadJobs: 2, lastReadStartedAt: 1000 }));
  await log.stop();
  const restored = createTimingLog({ fs, flushMs: 0 });
  await restored.load();
  assert.equal(restored.records()[0].phase, 'queue_timeout');
  for (const record of restored.records()) for (const [key, value] of Object.entries(metadata)) assert.equal(record[key], value);
  assert.equal(restored.records()[1].pendingReadJobs, 2);
  assert.doesNotMatch(fs.files.get(DEFAULT_PATH), /PRIVATE|projectPath|sessionId|content/);
  for (const patch of [{ schemaVersion: 99 }, { pluginVersion: 'PRIVATE' }, { instanceId: 'PRIVATE' }, { phase: 'PRIVATE' }]) assert.equal(sanitize(wait(patch)), null);
  for (const patch of [{ pendingReadJobs: -1 }, { pendingReadJobs: 0.5 }, { pendingReadJobs: Number.MAX_SAFE_INTEGER + 1 }, { lastReadStartedAt: 'PRIVATE' }]) assert.equal(sanitize(bridge(patch)), null);
  for (const pendingReadJobs of [3, 4, 5]) assert.equal(sanitize(bridge({ pendingReadJobs })).pendingReadJobs, pendingReadJobs);
  assert.deepEqual(sanitize(wait()), wait());
});

test('file operation log validates its fixed shape and strips content and arbitrary strings', async () => {
  const fs = memoryFs();
  const log = createTimingLog({ fs, flushMs: 0, pluginVersion: '0.9.25', instanceId: '12345678-1234-4234-8234-123456789abc' });
  const safe = operation({ bytes: 256, entries: 3, cacheHit: false, errorCode: 'JSON_FILE_CONFLICT' });
  const returned = log.append({ ...safe, content: 'PRIVATE_BODY', projectPath: 'PRIVATE_PATH', sessionId: 'PRIVATE_SESSION',
    token: 'PRIVATE_TOKEN', title: 'PRIVATE_TITLE', arbitrary: 'PRIVATE_OTHER' });
  assert.deepEqual(returned, safe);
  returned.content = 'PRIVATE_MUTATION'; returned.operation = 'PRIVATE_OPERATION';
  assert.deepEqual(log.records()[0], safe, 'append 返回值不能用于污染内部记录');
  const stripped = sanitize(operation({ errorCode: 'PRIVATE unsafe error' }));
  assert.equal(stripped.errorCode, undefined);
  for (const patch of [{ backend: 'PRIVATE' }, { operation: 'PRIVATE' }, { phase: 'PRIVATE' }, { status: 'PRIVATE' },
    { at: -1 }, { at: Infinity }, { at: '1' }, { ms: NaN }, { ms: -1 }, { ms: '1' },
    { bytes: -1 }, { bytes: 1.1 }, { entries: Number.MAX_SAFE_INTEGER + 1 }, { entries: null }, { cacheHit: 'true' }]) {
    assert.equal(sanitize(operation(patch)), null, JSON.stringify(patch));
  }
  assert.equal(sanitize(operation({ ms: Number.MAX_VALUE })).ms, Number.MAX_VALUE, '有限输入不能在舍入时溢出');
  assert.deepEqual(sanitize(operation({ bytes: 0, entries: 0, cacheHit: true })), operation({ bytes: 0, entries: 0, cacheHit: true }));
  log.append(wait()); log.append(timing()); log.append(bridge());
  await log.stop();
  const disk = fs.files.get(DEFAULT_PATH);
  assert.doesNotMatch(disk, /PRIVATE|content|projectPath|sessionId|token|title|arbitrary/);
  const restored = createTimingLog({ fs, flushMs: 0 });
  await restored.load();
  assert.deepEqual(restored.restored().map(r => r.kind), ['operation', 'wait', 'timing', 'bridge']);
  assert.deepEqual(restored.records()[0], safe, '文件操作保持固定形状，旧 kind 的元数据兼容保留');
});

test('stop bounds a hanging write and never replays a late successful write', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const files = new Map(); let release, calls = 0;
  const log = createTimingLog({ fs: { readText: async () => '', writeText: async (path, text) => {
    calls += 1; await new Promise(resolve => { release = resolve; }); files.set(path, text);
  } }, flushMs: 0, writeTimeoutMs: 100 });
  await log.load(); log.append(operation());
  const flushing = log.flush();
  await new Promise(resolve => setImmediate(resolve));
  log.append(operation({ at: 2000 }));
  let finished = false;
  const stopping = log.stop().then(result => { finished = true; return result; });
  t.mock.timers.tick(99); await Promise.resolve();
  assert.equal(finished, false);
  t.mock.timers.tick(1);
  assert.deepEqual(await Promise.all([flushing, stopping]), [false, false]);
  assert.equal(log.status().enabled, false); assert.equal(log.status().reason, 'write_timeout');
  assert.equal(log.records().length, 2, '未落盘记录仍可诊断');
  assert.equal(calls, 1); assert.equal(files.size, 0, '超时结束等待，底层写入仍在途');
  release(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(parse(files.get(DEFAULT_PATH), 10).length, 1, '迟到写入只持有原始快照');
  assert.equal(await log.stop(), false); assert.equal(await log.flush(), false);
  assert.equal(calls, 1, '迟到结算不能补刷或重放');
  assert.equal(log.status().reason, 'write_timeout');
});

test('timed-out persistence stays unavailable before and after a late rejection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let rejectWrite, calls = 0;
  const log = createTimingLog({ fs: { readText: async () => '', writeText: () => {
    calls += 1; return new Promise((_resolve, reject) => { rejectWrite = reject; });
  } }, flushMs: 0, writeTimeoutMs: 25 });
  await log.load(); log.append(operation());
  const pending = log.flush();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(25); assert.equal(await pending, false);
  log.append(operation({ at: 2000 })); log.start();
  assert.equal(await log.flush(), false); assert.equal(calls, 1, '底层在途时禁止并发重写');
  rejectWrite(Error('PRIVATE_HOST_MESSAGE'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await log.flush(), false); assert.equal(await log.stop(), false);
  assert.equal(calls, 1); assert.equal(log.status().reason, 'write_timeout');
  assert.doesNotMatch(JSON.stringify(log.status()) + JSON.stringify(log.records()), /PRIVATE_HOST_MESSAGE/);
});

test('stop follow-up flush has its own bounded wait without waiting on itself', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const releases = [];
  const log = createTimingLog({ fs: { readText: async () => '', writeText: () => new Promise(resolve => releases.push(resolve)) },
    flushMs: 0, writeTimeoutMs: 40 });
  await log.load(); log.append(operation());
  const pending = log.flush();
  await new Promise(resolve => setImmediate(resolve));
  log.append(operation({ at: 2000 }));
  const stopped = log.stop(); releases.shift()();
  assert.equal(await pending, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(releases.length, 1, '成功在途写完成后补刷一次');
  t.mock.timers.tick(40); assert.equal(await stopped, false);
  assert.equal(log.status().reason, 'write_timeout');
  releases.shift()(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(releases.length, 0); assert.equal(await log.stop(), false);
});
