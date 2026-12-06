// Bounded, content-free IPC timing records.
//
// Only the host channel key and a duration are ever stored. Request inputs, responses,
// session IDs, project paths and memory content are deliberately excluded so a timing
// record can never become a second copy of project data or leak a private host message.
export const DEFAULT_LIMIT = 400;
const round = value => Math.round(value * 100) / 100;

export function createIpcStats({ limit = DEFAULT_LIMIT, now = () => Date.now() } = {}) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('limit must be a positive integer');
  const records = [];
  const byKey = new Map();
  let count = 0;
  let totalMs = 0;
  let failures = 0;

  const record = ({ key, ms, ok = true, at = now() }) => {
    if (typeof key !== 'string' || !key.trim()) throw new Error('key is required');
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) throw new Error('ms must be a non-negative number');
    const value = round(ms);
    const entry = { key, ms: value, ok: ok === true, at };
    records.push(entry);
    // Bound the recent window only; lifetime aggregates keep counting.
    while (records.length > limit) records.shift();
    count += 1;
    totalMs += value;
    const aggregate = byKey.get(key) ?? { key, count: 0, totalMs: 0, maxMs: 0, failures: 0 };
    aggregate.count += 1;
    aggregate.totalMs = round(aggregate.totalMs + value);
    aggregate.maxMs = Math.max(aggregate.maxMs, value);
    if (!entry.ok) { aggregate.failures += 1; failures += 1; }
    byKey.set(key, aggregate);
    return entry;
  };

  const snapshot = () => ({
    count,
    totalMs: round(totalMs),
    failures,
    avgMs: count ? round(totalMs / count) : 0,
    byKey: [...byKey.values()]
      .map(aggregate => ({ ...aggregate, avgMs: round(aggregate.totalMs / aggregate.count) }))
      .sort((a, b) => b.totalMs - a.totalMs || a.key.localeCompare(b.key)),
    recent: records.slice(-25).map(entry => ({ ...entry })),
    since: records.length ? records[0].at : null,
    until: records.length ? records[records.length - 1].at : null,
  });

  const reset = () => { records.length = 0; byKey.clear(); count = 0; totalMs = 0; failures = 0; };
  return { record, snapshot, reset, size: () => records.length };
}

// Lifetime aggregates over an ordered list of snapshots. Pure: never mutates its input.
export function mergeSnapshots(snapshots) {
  if (!Array.isArray(snapshots)) throw new Error('snapshots must be an array');
  const byKey = new Map();
  let count = 0;
  let totalMs = 0;
  let failures = 0;
  let since = null;
  let until = null;
  for (const snapshot of snapshots) {
    if (!snapshot || !Array.isArray(snapshot.byKey)) continue;
    for (const aggregate of snapshot.byKey) {
      const current = byKey.get(aggregate.key) ?? { key: aggregate.key, count: 0, totalMs: 0, maxMs: 0, failures: 0 };
      current.count += aggregate.count;
      current.totalMs = round(current.totalMs + aggregate.totalMs);
      current.maxMs = Math.max(current.maxMs, aggregate.maxMs);
      current.failures += aggregate.failures;
      byKey.set(aggregate.key, current);
    }
    count += snapshot.count ?? 0;
    totalMs += snapshot.totalMs ?? 0;
    failures += snapshot.failures ?? 0;
    if (typeof snapshot.since === 'number') since = since === null ? snapshot.since : Math.min(since, snapshot.since);
    if (typeof snapshot.until === 'number') until = until === null ? snapshot.until : Math.max(until, snapshot.until);
  }
  return {
    count,
    totalMs: round(totalMs),
    failures,
    avgMs: count ? round(totalMs / count) : 0,
    byKey: [...byKey.values()]
      .map(aggregate => ({ ...aggregate, avgMs: round(aggregate.totalMs / aggregate.count) }))
      .sort((a, b) => b.totalMs - a.totalMs || a.key.localeCompare(b.key)),
    since,
    until,
  };
}

// Lifetime aggregates over raw queue-wait records. Pure: never mutates its input.
// A wait is a failure when the settled status is `failed` or `unverified`; both mean the write did
// not reach a verified outcome, which is exactly what an operator needs to see.
const WAIT_FAILURES = new Set(['failed', 'unverified']);
// The aggregator is shared and renders straight into the panel, so it must not trust its input:
// only the safe uppercase code shape used across this plugin may reach a diagnostic row.
const SAFE_CODE = /^[A-Z_]{1,64}$/;
export function mergeWaits(records) {
  if (!Array.isArray(records)) throw new Error('records must be an array');
  const byOperation = new Map();
  const byStatus = new Map();
  const byErrorCode = new Map();
  let count = 0;
  let totalMs = 0; let queueMs = 0; let runMs = 0;
  let maxMs = 0; let maxQueueMs = 0; let maxRunMs = 0;
  let failures = 0;
  for (const record of records) {
    if (!record || typeof record.operation !== 'string' || typeof record.ms !== 'number' || !Number.isFinite(record.ms) || record.ms < 0) continue;
    const value = round(record.ms);
    // Records written before the split carry no queue/run pair: treat the whole wait as queue time
    // rather than inventing an execution figure that was never measured.
    const queue = round(typeof record.queueMs === 'number' && Number.isFinite(record.queueMs) && record.queueMs >= 0 ? record.queueMs : value);
    const run = round(typeof record.runMs === 'number' && Number.isFinite(record.runMs) && record.runMs >= 0 ? record.runMs : Math.max(0, value - queue));
    const failed = WAIT_FAILURES.has(record.status);
    const aggregate = byOperation.get(record.operation) ?? { operation: record.operation, count: 0, totalMs: 0, queueMs: 0, runMs: 0,
      maxMs: 0, maxQueueMs: 0, maxRunMs: 0, failures: 0 };
    aggregate.count += 1;
    aggregate.totalMs = round(aggregate.totalMs + value);
    aggregate.queueMs = round(aggregate.queueMs + queue);
    aggregate.runMs = round(aggregate.runMs + run);
    aggregate.maxMs = Math.max(aggregate.maxMs, value);
    aggregate.maxQueueMs = Math.max(aggregate.maxQueueMs, queue);
    aggregate.maxRunMs = Math.max(aggregate.maxRunMs, run);
    if (failed) aggregate.failures += 1;
    byOperation.set(record.operation, aggregate);
    if (typeof record.status === 'string' && record.status) byStatus.set(record.status, (byStatus.get(record.status) ?? 0) + 1);
    if (failed && SAFE_CODE.test(record.errorCode)) byErrorCode.set(record.errorCode, (byErrorCode.get(record.errorCode) ?? 0) + 1);
    count += 1;
    totalMs = round(totalMs + value);
    queueMs = round(queueMs + queue);
    runMs = round(runMs + run);
    maxMs = Math.max(maxMs, value);
    maxQueueMs = Math.max(maxQueueMs, queue);
    maxRunMs = Math.max(maxRunMs, run);
    if (failed) failures += 1;
  }
  const mean = (total, n) => (n ? round(total / n) : 0);
  return {
    count,
    totalMs: round(totalMs),
    queueMs: round(queueMs),
    runMs: round(runMs),
    avgMs: mean(totalMs, count),
    avgQueueMs: mean(queueMs, count),
    avgRunMs: mean(runMs, count),
    maxMs,
    maxQueueMs,
    maxRunMs,
    failures,
    byStatus: [...byStatus.entries()].map(([status, n]) => ({ status, count: n })).sort((a, b) => b.count - a.count || a.status.localeCompare(b.status)),
    byErrorCode: [...byErrorCode.entries()].map(([errorCode, n]) => ({ errorCode, count: n })).sort((a, b) => b.count - a.count || a.errorCode.localeCompare(b.errorCode)),
    byOperation: [...byOperation.values()]
      .map(aggregate => ({ ...aggregate, avgMs: mean(aggregate.totalMs, aggregate.count),
        avgQueueMs: mean(aggregate.queueMs, aggregate.count), avgRunMs: mean(aggregate.runMs, aggregate.count) }))
      .sort((a, b) => b.failures - a.failures || b.totalMs - a.totalMs || a.operation.localeCompare(b.operation)),
  };
}

// 当前 JSON 操作窗口；每次只聚合一次 stats 回包，不累积或再次拼接日志历史。
export const DEFAULT_OPERATION_LIMIT = 2000;
const FILE_OPERATIONS = new Set(['read', 'search', 'append', 'review', 'replace', 'deprecate', 'restore', 'revoke']);
const FILE_PHASES = new Set(['owner', 'settings', 'queue', 'file_read', 'parse_validate', 'recall', 'rank', 'fit', 'evidence', 'file_write', 'read_back', 'total']);
const FILE_STATUSES = new Set(['ok', 'read', 'searched', 'saved', 'skipped', 'awaiting_review', 'approved', 'rejected', 'replaced', 'deprecated', 'superseded', 'restored', 'revoked', 'failed', 'unverified', 'cancelled']);
const NON_SUCCESS = new Set(['failed', 'unverified', 'cancelled']);
const finiteRound = value => { const result = round(value); return Number.isFinite(result) ? result : value; };
const nonNegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function sanitizeOperation(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.kind !== 'operation' ||
      record.backend !== 'json-file' || !FILE_OPERATIONS.has(record.operation) || !FILE_PHASES.has(record.phase) ||
      !FILE_STATUSES.has(record.status) || !nonNegative(record.at) || !nonNegative(record.ms)) return null;
  for (const key of ['bytes', 'entries']) {
    if (record[key] !== undefined && (!Number.isSafeInteger(record[key]) || record[key] < 0)) return null;
  }
  if (record.cacheHit !== undefined && typeof record.cacheHit !== 'boolean') return null;
  return { kind: 'operation', at: finiteRound(record.at), backend: 'json-file', operation: record.operation,
    phase: record.phase, ms: finiteRound(record.ms), status: record.status,
    ...(typeof record.errorCode === 'string' && SAFE_CODE.test(record.errorCode) ? { errorCode: record.errorCode } : {}),
    ...(record.bytes !== undefined ? { bytes: record.bytes } : {}),
    ...(record.entries !== undefined ? { entries: record.entries } : {}),
    ...(record.cacheHit !== undefined ? { cacheHit: record.cacheHit } : {}) };
}

// count 的分母包含所有明确终态：failed、unverified、cancelled 分开计数。
// 成功时延只取成功记录；P50/P95 使用最近秩法且仅用于 total，阶段不与 total 相加。
export function mergeOperations(input, { limit = DEFAULT_OPERATION_LIMIT } = {}) {
  const windowLimit = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, DEFAULT_OPERATION_LIMIT) : DEFAULT_OPERATION_LIMIT;
  const records = [];
  if (Array.isArray(input)) {
    // 先截断输入窗口，限制验证、排序及导出的工作量；畸形记录不会扩张窗口。
    for (let i = Math.max(0, input.length - windowLimit); i < input.length; i += 1) {
      const safe = sanitizeOperation(input[i]);
      if (safe) records.push(safe);
    }
  }
  const totals = new Map(), phases = new Map(), statuses = new Map(), codes = new Map();
  const group = fields => ({ ...fields, count: 0, successes: 0, failed: 0, unverified: 0, cancelled: 0,
    totalMs: 0, avgMs: 0, maxMs: 0, samples: [] });
  const summary = group({});
  let since = null, until = null;
  const add = (aggregate, record, sample) => {
    aggregate.count += 1;
    if (NON_SUCCESS.has(record.status)) aggregate[record.status] += 1;
    else {
      aggregate.successes += 1;
      aggregate.totalMs = Math.min(Number.MAX_VALUE, aggregate.totalMs + record.ms);
      aggregate.avgMs += (record.ms - aggregate.avgMs) / aggregate.successes;
      aggregate.maxMs = Math.max(aggregate.maxMs, record.ms);
      if (sample) aggregate.samples.push(record.ms);
    }
  };
  for (const record of records) {
    const total = record.phase === 'total';
    const map = total ? totals : phases;
    const key = `${record.backend}/${record.operation}/${record.phase}`;
    const aggregate = map.get(key) ?? group({ backend: record.backend, operation: record.operation, phase: record.phase });
    add(aggregate, record, total); map.set(key, aggregate);
    since = since === null ? record.at : Math.min(since, record.at);
    until = until === null ? record.at : Math.max(until, record.at);
    if (!total) continue;
    add(summary, record, true);
    statuses.set(record.status, (statuses.get(record.status) ?? 0) + 1);
    if (NON_SUCCESS.has(record.status) && record.errorCode) codes.set(record.errorCode, (codes.get(record.errorCode) ?? 0) + 1);
  }
  const finish = (aggregate, percentiles) => {
    const { samples, ...result } = aggregate;
    result.totalMs = finiteRound(result.totalMs); result.avgMs = finiteRound(result.avgMs);
    result.failureRate = result.count ? result.failed / result.count : 0;
    if (percentiles) {
      samples.sort((a, b) => a - b);
      const percentile = p => samples.length ? samples[Math.ceil(samples.length * p) - 1] : null;
      result.p50Ms = percentile(0.5); result.p95Ms = percentile(0.95);
    }
    return result;
  };
  const order = (a, b) => b.failed - a.failed || b.unverified - a.unverified || b.totalMs - a.totalMs ||
    a.operation.localeCompare(b.operation) || a.phase.localeCompare(b.phase) || a.backend.localeCompare(b.backend);
  return { ...finish(summary, true), recordCount: records.length, records, limit: windowLimit, since, until,
    byOperation: [...totals.values()].map(value => finish(value, true)).sort(order),
    byPhase: [...phases.values()].map(value => finish(value, false)).sort(order),
    byStatus: [...statuses].map(([status, count]) => ({ status, count })).sort((a, b) => b.count - a.count || a.status.localeCompare(b.status)),
    byErrorCode: [...codes].map(([errorCode, count]) => ({ errorCode, count })).sort((a, b) => b.count - a.count || a.errorCode.localeCompare(b.errorCode)) };
}
