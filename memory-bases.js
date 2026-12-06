'use strict';
// 凭证只引用不可变快照；容量同时受 token 数与不同快照字节数约束。
function createBasisStore({ maxTokens = 128, maxBytes = 32 * 1024 * 1024 } = {}) {
  const values = new Map(), snapshots = new Map();
  let bytes = 0;
  const keyOf = basis => `${basis.backend}:${basis.binding?.identity ?? basis.projectPath}:${basis.stamp}`;
  function remove(token) {
    const old = values.get(token);
    if (!old) return false;
    values.delete(token);
    const key = keyOf(old), snapshot = snapshots.get(key);
    if (snapshot && --snapshot.refs === 0) { bytes -= snapshot.bytes; snapshots.delete(key); }
    return true;
  }
  function set(token, basis) {
    remove(token);
    const key = keyOf(basis);
    let snapshot = snapshots.get(key);
    const size = Number.isSafeInteger(basis.snapshotBytes) ? basis.snapshotBytes : Buffer.byteLength(JSON.stringify(basis.entries ?? []));
    if (size > maxBytes) throw Object.assign(new Error('快照超过内存预算'), { code: 'MEMORY_STORAGE_LIMIT' });
    while (values.size >= maxTokens || (!snapshot && bytes + size > maxBytes)) {
      remove(values.keys().next().value);
      snapshot = snapshots.get(key);
    }
    if (!snapshot) {
      snapshot = { refs: 0, bytes: size, entries: basis.entries, recallEntries: basis.recallEntries };
      snapshots.set(key, snapshot); bytes += size;
    }
    basis.entries = snapshot.entries; basis.recallEntries = snapshot.recallEntries;
    snapshot.refs++; values.set(token, basis);
    return api;
  }
  const api = { set, get: token => values.get(token), has: token => values.has(token), delete: remove,
    clear() { values.clear(); snapshots.clear(); bytes = 0; }, keys: () => values.keys(), values: () => values.values(),
    [Symbol.iterator]: () => values[Symbol.iterator](), get size() { return values.size; },
    status: () => ({ tokens: values.size, snapshots: snapshots.size, bytes, maxBytes }) };
  return api;
}
module.exports = { createBasisStore };
