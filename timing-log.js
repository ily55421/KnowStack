'use strict';
// Content-free, disk-backed timing log.
//
// Timing diagnostics used to live only in memory, so a reload erased every
// measurement and no failure could be reviewed after the fact. This module keeps
// the same records in one workspace file with a hard line cap, and never lets a
// storage failure reach memory reads or writes.
//
// Content safety is enforced here rather than by callers: a record is accepted
// only when every field matches the narrow shape already used across this plugin.
// Channel keys, operations and statuses use narrow whitelists; error codes must
// match /^[A-Z_]{1,64}$/. Memory titles,
// content, entry IDs, project paths, session IDs and host messages therefore
// cannot reach the file even if a caller passes them.
const DEFAULT_PATH = '.knowstack/timings.jsonl';
const DEFAULT_MAX_LINES = 2000;
const DEFAULT_FLUSH_MS = 15000;
const DEFAULT_WRITE_TIMEOUT_MS = 1000;
const FILE_OPERATIONS = new Set(['read', 'search', 'append', 'review', 'replace', 'deprecate', 'restore', 'revoke']);
const FILE_PHASES = new Set(['owner', 'settings', 'queue', 'file_read', 'parse_validate', 'recall', 'rank', 'fit', 'evidence', 'file_write', 'read_back', 'total']);
const FILE_STATUSES = new Set(['ok', 'read', 'searched', 'saved', 'skipped', 'awaiting_review', 'approved', 'rejected', 'replaced', 'deprecated', 'superseded', 'restored', 'revoked', 'failed', 'unverified', 'cancelled']);
const OPERATIONS = new Set(['session', 'read', 'append', 'update', 'delete', 'replace']);
const STATUSES = new Set(['session', 'read', 'saved', 'skipped', 'updated', 'deleted', 'replaced',
  'failed', 'unverified', 'expired', 'rejected', 'reported']);
const CHANNEL_KEY = /^[a-zA-Z0-9]{1,64}$/;
const SAFE_CODE = /^[A-Z_]{1,64}$/;
const num = value => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const rounded = Math.round(value * 100) / 100;
  return Number.isFinite(rounded) ? rounded : value;
};
const LOG_SCHEMA_VERSION = 1;
const PLUGIN_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const INSTANCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WAIT_PHASES = new Set(['settled', 'queue_timeout', 'claimed_timeout']);
function safeMetadata(record) {
  const metadata = {};
  if (record.schemaVersion !== undefined) {
    if (record.schemaVersion !== LOG_SCHEMA_VERSION) return null;
    metadata.schemaVersion = LOG_SCHEMA_VERSION;
  }
  if (record.pluginVersion !== undefined) {
    if (typeof record.pluginVersion !== 'string' || !PLUGIN_VERSION.test(record.pluginVersion)) return null;
    metadata.pluginVersion = record.pluginVersion;
  }
  if (record.instanceId !== undefined) {
    if (typeof record.instanceId !== 'string' || !INSTANCE_ID.test(record.instanceId)) return null;
    metadata.instanceId = record.instanceId;
  }
  return metadata;
}

function sanitize(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const at = num(record.at);
  if (at === null) return null;
  if (record.kind === 'operation') {
    if (record.backend !== 'json-file' || !FILE_OPERATIONS.has(record.operation) ||
        !FILE_PHASES.has(record.phase) || !FILE_STATUSES.has(record.status)) return null;
    const ms = num(record.ms);
    if (ms === null) return null;
    for (const key of ['bytes', 'entries']) {
      if (record[key] !== undefined && (!Number.isSafeInteger(record[key]) || record[key] < 0)) return null;
    }
    if (record.cacheHit !== undefined && typeof record.cacheHit !== 'boolean') return null;
    // 固定形状：包括旧日志元数据在内的额外字段均不会进入文件操作记录。
    return { kind: 'operation', at, backend: 'json-file', operation: record.operation, phase: record.phase, ms, status: record.status,
      ...(typeof record.errorCode === 'string' && SAFE_CODE.test(record.errorCode) ? { errorCode: record.errorCode } : {}),
      ...(record.bytes !== undefined ? { bytes: record.bytes } : {}),
      ...(record.entries !== undefined ? { entries: record.entries } : {}),
      ...(record.cacheHit !== undefined ? { cacheHit: record.cacheHit } : {}) };
  }
  const metadata = safeMetadata(record);
  if (!metadata) return null;
  if (record.kind === 'timing') {
    // One host bridge call: channel key, duration and success flag, nothing else.
    if (typeof record.key !== 'string' || !CHANNEL_KEY.test(record.key)) return null;
    const ms = num(record.ms);
    return ms === null ? null : { kind: 'timing', at, key: record.key, ms, ok: record.ok === true, ...metadata };
  }
  if (record.kind === 'wait') {
    if (typeof record.operation !== 'string' || !OPERATIONS.has(record.operation)) return null;
    if (typeof record.status !== 'string' || !STATUSES.has(record.status)) return null;
    if (record.phase !== undefined && !WAIT_PHASES.has(record.phase)) return null;
    const ms = num(record.ms); const queueMs = num(record.queueMs); const runMs = num(record.runMs);
    if (ms === null || queueMs === null || runMs === null) return null;
    return { kind: 'wait', at, operation: record.operation, queueMs, runMs, ms, status: record.status,
      ...(record.phase ? { phase: record.phase } : {}),
      ...(typeof record.errorCode === 'string' && SAFE_CODE.test(record.errorCode) ? { errorCode: record.errorCode } : {}), ...metadata };
  }
  if (record.kind === 'bridge') {
    // One job's host-call snapshot: aggregates and bounded outstanding-read diagnostics only.
    if (!Array.isArray(record.byKey) || !record.byKey.length) return null;
    const byKey = [];
    for (const aggregate of record.byKey) {
      if (!aggregate || typeof aggregate.key !== 'string' || !CHANNEL_KEY.test(aggregate.key)) return null;
      const count = num(aggregate.count); const totalMs = num(aggregate.totalMs);
      const maxMs = num(aggregate.maxMs); const failures = num(aggregate.failures);
      if (count === null || totalMs === null || maxMs === null || failures === null) return null;
      byKey.push({ key: aggregate.key, count, totalMs, maxMs, failures });
    }
    const count = num(record.count); const totalMs = num(record.totalMs); const failures = num(record.failures);
    const since = num(record.since); const until = num(record.until);
    const lastReadStartedAt = record.lastReadStartedAt === undefined ? undefined : num(record.lastReadStartedAt);
    if (count === null || totalMs === null || failures === null || since === null || until === null ||
        (record.pendingReadJobs !== undefined && (!Number.isSafeInteger(record.pendingReadJobs) || record.pendingReadJobs < 0)) ||
        (record.lastReadStartedAt !== undefined && lastReadStartedAt === null)) return null;
    return { kind: 'bridge', at, count, totalMs, failures, since, until, byKey,
      ...(record.pendingReadJobs !== undefined ? { pendingReadJobs: record.pendingReadJobs } : {}),
      ...(lastReadStartedAt !== undefined ? { lastReadStartedAt } : {}), ...metadata };
  }
  return null;
}

function parse(text, maxLines) {
  const kept = [];
  for (const line of String(text ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let value;
    try { value = sanitize(JSON.parse(trimmed)); } catch { continue; }
    if (value) kept.push(value);
  }
  return kept.length > maxLines ? kept.slice(-maxLines) : kept;
}

function createTimingLog(options = {}) {
  const fs = options.fs ?? null;
  const path = options.path ?? DEFAULT_PATH;
  const tagInput = {
    ...(options.pluginVersion !== undefined ? { schemaVersion: LOG_SCHEMA_VERSION, pluginVersion: options.pluginVersion } : {}),
    ...(options.instanceId !== undefined ? { schemaVersion: LOG_SCHEMA_VERSION, instanceId: options.instanceId } : {}),
  };
  const tagMetadata = safeMetadata(tagInput) ?? {};
  const loadTimeoutMs = Number.isFinite(options.loadTimeoutMs) && options.loadTimeoutMs > 0 ? options.loadTimeoutMs : 500;
  const writeTimeoutMs = Number.isFinite(options.writeTimeoutMs) && options.writeTimeoutMs > 0 ? options.writeTimeoutMs : DEFAULT_WRITE_TIMEOUT_MS;
  const maxLines = Number.isInteger(options.maxLines) && options.maxLines > 0 ? options.maxLines : DEFAULT_MAX_LINES;
  const flushMs = Number.isFinite(options.flushMs) && options.flushMs >= 0 ? options.flushMs : DEFAULT_FLUSH_MS;
  const schedule = options.setTimeout ?? setTimeout;
  const cancel = options.clearTimeout ?? clearTimeout;
  let entries = [];
  let loading = null;
  let loaded = false;
  let dirty = false;
  let unavailable = null;
  // writing 是有期限的调用方等待；inflight 独立持有尚未真正结算的底层写入。
  // 超时只结束等待，不会取消 fs.writeText，也不会允许另一次写入越过它。
  let writing = null;
  let inflight = null;
  let stopped = false;
  let timer = null;
  // How many leading entries came from disk. This session's own records are appended after
  // them, so a consumer can fold in the restored history without double-counting.
  let restoredCount = 0;
  // Monotonic count of appended records: lets a write detect that new records arrived while
  // it was running, which is the only case where one more flush is required.
  let appended = 0;

  const load = () => {
    if (loaded) return Promise.resolve();
    if (loading) return loading;
    if (!fs) { loaded = true; return Promise.resolve(); }
    loading = (async () => {
      let loadTimer;
      const deadline = new Promise(resolve => { loadTimer = setTimeout(() => resolve({ timedOut: true }), loadTimeoutMs); });
      const read = Promise.resolve().then(() => fs.readText(path)).then(text => ({ text }), () => ({ text: '' }));
      const result = await Promise.race([read, deadline]);
      clearTimeout(loadTimer);
      if (result.timedOut) {
        // 历史读取未完成时绝不覆盖磁盘；迟到响应不再修改内存或触发写入。
        unavailable = 'read_timeout';
      } else {
        const parsed = parse(result.text, maxLines);
        const room = Math.max(0, maxLines - entries.length);
        const restored = parsed.slice(Math.max(0, parsed.length - room));
        entries = [...restored, ...entries].slice(-maxLines);
        restoredCount = restored.length;
      }
      loaded = true;
    })();
    return loading;
  };

  // The actual write. Deliberately free of the `stopped` guard: `stop()` has to flush through the
  // very flag that would otherwise refuse it, or the last records never reach disk.
  const persist = () => {
    if (!dirty || !fs || unavailable) return Promise.resolve(false);
    // 启动、手动刷新、周期写入和卸载共用同一道历史加载门控。
    if (!loaded) return load().then(() => persist());
    if (writing) return writing;
    if (inflight) return Promise.resolve(false);
    const mark = appended;
    const payload = `${entries.map(entry => JSON.stringify(entry)).join('\n')}\n`;
    let writeTimer;
    const pending = Promise.resolve().then(() => fs.writeText(path, payload));
    inflight = pending;
    const settled = pending.then(() => ({ ok: true }), () => ({ ok: false })).finally(() => {
      if (inflight === pending) inflight = null;
    });
    const deadline = new Promise(resolve => {
      writeTimer = setTimeout(() => resolve({ timedOut: true }), writeTimeoutMs);
    });
    const done = Promise.race([settled, deadline]).then(result => {
      if (result.timedOut) { unavailable = unavailable ?? 'write_timeout'; return false; }
      if (!result.ok) { unavailable = unavailable ?? 'write_failed'; return false; }
      // 新记录到达时保持 dirty；stop 在本次等待解除后补刷一次，避免自等待。
      if (appended === mark) dirty = false;
      return true;
    }).finally(() => {
      clearTimeout(writeTimer);
      if (writing === done) writing = null;
    });
    writing = done;
    return done;
  };

  const write = () => (stopped ? Promise.resolve(false) : persist());

  const repeat = () => {
    if (stopped || flushMs <= 0) return;
    timer = schedule(() => {
      // A stop that landed between arming and firing must leave nothing behind.
      if (stopped) { timer = null; return; }
      void persist();
      repeat();
    }, flushMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
  };

  return {
    load,
    append: record => {
      const safe = sanitize(record && typeof record === 'object' ? { ...record, ...tagMetadata } : record);
      if (!safe) return null;
      // 文件操作记录全为标量；返回值与内部记录隔离，防止调用方后续附加正文。
      entries.push(safe.kind === 'operation' ? { ...safe } : safe);
      appended += 1;
      if (entries.length > maxLines) {
        const dropped = entries.length - maxLines;
        entries.splice(0, dropped);
        // What falls off the front may be all restored history, or this session's own records.
        restoredCount = Math.max(0, restoredCount - dropped);
      }
      dirty = true;
      return safe;
    },
    flush: () => (stopped ? Promise.resolve(false) : write()),
    records: () => entries.map(entry => ({ ...entry })),
    // Only the history restored from disk. This session's records live in the caller's own
    // arrays, so a consumer adding the two never counts the same job twice.
    restored: () => entries.slice(0, restoredCount).map(entry => ({ ...entry })),
    // Diagnostics only: a panel may show whether persistence is actually working.
    status: () => ({ enabled: !!fs && !unavailable, path, lines: entries.length, ...tagMetadata, ...(unavailable ? { reason: unavailable } : {}) }),
    start() {
      if (stopped) return;
      void load().then(() => { if (dirty) void write(); });
      if (!timer) repeat();
    },
    stop() {
      stopped = true;
      if (timer) { cancel(timer); timer = null; }
      // persist 穿过 stopped 标记；仅在成功的在途写完成后补刷一次。
      // writing 的 finally 先解除等待，补刷不会自等待；超时后 unavailable 阻止补刷。
      // 最多等待历史读取期限，以及当前写入和一次补刷各自的 writeTimeoutMs。
      return persist().then(wrote => (dirty ? persist() : wrote));
    },
  };
}

module.exports = { createTimingLog, sanitize, parse, DEFAULT_PATH, DEFAULT_MAX_LINES, DEFAULT_WRITE_TIMEOUT_MS };
