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
// Channel keys are host API names, operations come from six fixed strings, statuses
// from a fixed set, and error codes must match /^[A-Z_]{1,64}$/. Memory titles,
// content, entry IDs, project paths, session IDs and host messages therefore
// cannot reach the file even if a caller passes them.
const DEFAULT_PATH = '.knowstack/timings.jsonl';
const DEFAULT_MAX_LINES = 2000;
const DEFAULT_FLUSH_MS = 15000;
const OPERATIONS = new Set(['session', 'read', 'append', 'update', 'delete', 'replace']);
const STATUSES = new Set(['session', 'read', 'saved', 'skipped', 'updated', 'deleted', 'replaced',
  'failed', 'unverified', 'expired', 'rejected', 'reported']);
const CHANNEL_KEY = /^[a-zA-Z0-9]{1,64}$/;
const SAFE_CODE = /^[A-Z_]{1,64}$/;
const num = value => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : null);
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
  if (!record || typeof record !== 'object') return null;
  const metadata = safeMetadata(record);
  if (!metadata) return null;
  const at = num(record.at);
  if (at === null) return null;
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
        (record.pendingReadJobs !== undefined && (!Number.isInteger(record.pendingReadJobs) || record.pendingReadJobs < 0 || record.pendingReadJobs > 2)) ||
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
  const maxLines = Number.isInteger(options.maxLines) && options.maxLines > 0 ? options.maxLines : DEFAULT_MAX_LINES;
  const flushMs = Number.isFinite(options.flushMs) && options.flushMs >= 0 ? options.flushMs : DEFAULT_FLUSH_MS;
  const schedule = options.setTimeout ?? setTimeout;
  const cancel = options.clearTimeout ?? clearTimeout;
  let entries = [];
  let loading = null;
  let loaded = false;
  let dirty = false;
  let unavailable = null;
  // Serialises writes and hands every waiter the same in-flight result. A caller that
  // arrives while a write is running must wait for THAT write, not be told "nothing to do".
  let writing = null;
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
    const mark = appended;
    const payload = `${entries.map(entry => JSON.stringify(entry)).join('\n')}\n`;
    const done = Promise.resolve()
      .then(() => fs.writeText(path, payload))
      // Only a write that saw no new record leaves the log clean. If one arrived meanwhile,
      // `dirty` stays set so `stop()` performs exactly one follow-up flush.
      .then(() => { if (appended === mark) dirty = false; return true; })
      // Persistence is best-effort: a read-only or missing workspace must never
      // turn a diagnostics failure into a memory failure.
      .catch(() => { unavailable = unavailable ?? 'write_failed'; return false; })
      .finally(() => { writing = null; });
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
      entries.push(safe);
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
      // `persist`, not `write`: this must flush through the `stopped` flag set one line above.
      // Wait for an in-flight write to finish, then flush whatever arrived during it.
      // The follow-up runs only after `writing` has been cleared, so it can never wait on
      // the very write it is meant to continue from.
      return persist().then(wrote => (dirty ? persist() : wrote));
    },
  };
}

module.exports = { createTimingLog, sanitize, parse, DEFAULT_PATH, DEFAULT_MAX_LINES };
