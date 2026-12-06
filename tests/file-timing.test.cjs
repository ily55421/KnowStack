'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTimingLog, sanitize, parse, DEFAULT_PATH } = require('../timing-log.js');
const stats = import('../renderer/ipc-stats.mjs');
const operation = (over = {}) => ({ kind: 'operation', at: 100, backend: 'json-file', operation: 'search', phase: 'total', ms: 15, status: 'searched', ...over });

test('disk and renderer agree on every allowed operation, phase and status', async () => {
  const { sanitizeOperation, mergeOperations } = await stats;
  const operations = ['read', 'search', 'append', 'review', 'replace', 'deprecate', 'restore', 'revoke'];
  const phases = ['owner', 'settings', 'queue', 'file_read', 'parse_validate', 'recall', 'rank', 'fit', 'evidence', 'file_write', 'read_back', 'total'];
  const statuses = ['ok', 'read', 'searched', 'saved', 'skipped', 'awaiting_review', 'approved', 'rejected', 'replaced', 'deprecated', 'superseded', 'restored', 'revoked', 'failed', 'unverified', 'cancelled'];
  for (const op of operations) for (const phase of phases) for (const status of statuses) {
    const record = operation({ operation: op, phase, status, ms: 1.234, bytes: 0, entries: 0, cacheHit: false });
    const disk = sanitize(record);
    assert.ok(disk, `${op}/${phase}/${status}`);
    assert.deepEqual(sanitizeOperation(record), disk);
    assert.deepEqual(parse(JSON.stringify(record), 1), [disk]);
  }
  for (const patch of [{ backend: 'native' }, { operation: 'delete' }, { phase: 'PRIVATE_PATH' }, { status: 'unknown' },
    { at: Infinity }, { ms: -1 }, { bytes: Number.MAX_SAFE_INTEGER + 1 }, { entries: 0.5 }, { cacheHit: 1 }]) {
    const record = operation(patch);
    assert.equal(sanitize(record), null); assert.equal(sanitizeOperation(record), null);
    assert.deepEqual(parse(JSON.stringify(record), 1), []);
  }
  const noSuccess = mergeOperations(['failed', 'unverified', 'cancelled'].map(status => operation({ status })));
  assert.equal(noSuccess.count, 3); assert.equal(noSuccess.successes, 0);
  assert.equal(noSuccess.failed, 1); assert.equal(noSuccess.unverified, 1); assert.equal(noSuccess.cancelled, 1);
  assert.equal(noSuccess.failureRate, 1 / 3); assert.equal(noSuccess.p95Ms, null);
});

test('restored operation history and current records merge once per snapshot without leaking content', async () => {
  const { mergeOperations } = await stats;
  const historical = operation({ at: 10, content: 'PRIVATE_BODY', sessionId: 'PRIVATE_SESSION', token: 'PRIVATE_TOKEN', path: 'PRIVATE_PATH' });
  const oldWait = { kind: 'wait', at: 11, operation: 'read', queueMs: 1, runMs: 2, ms: 3, status: 'read' };
  const files = new Map([[DEFAULT_PATH, [historical, oldWait].map(record => JSON.stringify(record)).join('\n')]]);
  const log = createTimingLog({ fs: { readText: async path => files.get(path), writeText: async (path, text) => files.set(path, text) }, flushMs: 0 });
  await log.load();
  const current = [log.append(operation({ at: 20, operation: 'append', status: 'saved', ms: 30 })),
    log.append(operation({ at: 19, operation: 'append', phase: 'file_write', status: 'ok', ms: 8 }))];
  // 主服务仅拼接 restored 历史与本次会话窗口；不能再次使用包含当前会话的 records()。
  const snapshot = () => [...log.restored().filter(record => record.kind === 'operation'), ...current];
  const first = mergeOperations(snapshot());
  assert.equal(first.recordCount, 3); assert.equal(first.count, 2); assert.equal(first.totalMs, 45);
  assert.equal(first.byPhase[0].avgMs, 8);
  assert.deepEqual(mergeOperations(snapshot()), first, '再次请求同一 stats 回包不能翻倍');
  await log.flush();
  assert.deepEqual(mergeOperations(snapshot()), first, '落盘不会把会话记录标记为恢复历史');
  await log.stop();
  assert.doesNotMatch(files.get(DEFAULT_PATH) + JSON.stringify(first), /PRIVATE|content|sessionId|token/);
  const restored = parse(files.get(DEFAULT_PATH), 2000);
  const afterReload = mergeOperations(restored.filter(record => record.kind === 'operation'));
  assert.equal(afterReload.count, first.count); assert.equal(afterReload.recordCount, first.recordCount);
  assert.deepEqual(afterReload.byOperation, first.byOperation);
});
