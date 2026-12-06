'use strict';
// 可重复的 CPU/快照基准。仅合成数据与内存文件系统，无真实项目读写。
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const { createJsonFileBackend } = require(path.join(root, 'json-file-backend.js'));
const { createService } = require(path.join(root, 'memory-service.js'));
const owner = { projectPath: 'E:/synthetic-benchmark', sessionId: 'synthetic', turnId: 'turn' };
function fixture(n, histories = 0) {
  return JSON.stringify({ schemaVersion: 2, revision: 1, updatedAt: '2026-01-01T00:00:00.000Z', entries: Array.from({ length: n }, (_, i) => ({
    id: `memory-${i}`, title: `构建约定${i}`, content: `使用 build.ps1 构建项目 ${i}。${'性能与执行边界记录。'.repeat(6)}`,
    governance: { status: 'unverified', evidenceStatus: 'missing', revision: histories + 1,
      history: Array.from({ length: histories }, (_, h) => ({ revision: h + 1, title: `历史约定${i}`,
        content: `历史 ${h}：${'项目使用隔离构建目录。'.repeat(6)}`, updatedAt: '2025-01-01T00:00:00.000Z', status: 'unverified', evidenceStatus: 'missing' })) },
  })) });
}
const quantiles = values => {
  const sorted = values.slice().sort((a, b) => a - b), at = p => +sorted[Math.ceil(sorted.length * p) - 1].toFixed(3);
  return { samples: values.length, p50Ms: at(0.5), p95Ms: at(0.95) };
};
function backend(raw) { return createJsonFileBackend({ readText: async () => raw, writeText: async () => { throw new Error('基准禁止写入'); } }); }
function service(jsonFile, counts = {}) {
  return createService({ jsonFile, forceBackend: 'json-file', routeCheckMs: 0,
    getSession: async ({ sessionId }) => { counts.sessions = (counts.sessions ?? 0) + 1; return { sessionId, projectPath: owner.projectPath }; },
    getSettings: async () => { counts.settings = (counts.settings ?? 0) + 1; return { autoSave: true }; },
  });
}
async function measure(work, warmups, count) {
  for (let i = 0; i < warmups; i++) await work(i);
  global.gc?.(); const values = [];
  for (let i = 0; i < count; i++) { const started = performance.now(); await work(i); values.push(performance.now() - started); }
  return quantiles(values);
}
(async () => {
  const result = { version: require(path.join(root, 'manifest.json')).version, node: process.version, gc: !!global.gc,
    environment: '内存 VFS；不含真实磁盘、宿主 IPC 和最终工具封装序列化', benchmarks: [] };
  for (const [count, histories] of [[18, 0], [200, 0], [2000, 0], [2000, 5]]) {
    const raw = fixture(count, histories), instance = backend(raw), config = { count, histories, bytes: Buffer.byteLength(raw) };
    result.benchmarks.push({ stage: 'backend.read warm', ...config, ...await measure(() => instance.read(owner), 8, 50) });
    result.benchmarks.push({ stage: 'backend.read cold', ...config, ...await measure(() => backend(raw).read(owner), 3, 12) });
    const counts = {}, read = service(instance, counts);
    try {
      await read.search({ query: '构建' }, owner);
      result.benchmarks.push({ stage: 'single search metadata', ...config, settings: counts.settings, sessions: counts.sessions });
    } finally { await read.stop(); }
    let s = service(instance), used = 0;
    try {
      const work = async () => {
        if (used && used % 6 === 0) { await s.stop(); s = service(instance); }
        used++;
        const found = await s.search({ query: '构建 build.ps1', limit: 5 }, owner);
        assert.equal(found.status, 'searched'); assert.equal(found.returnedCount, 5); assert.ok(Buffer.byteLength(JSON.stringify(found)) < 12288);
      };
      result.benchmarks.push({ stage: 'service.search warm; service reset every 6', ...config, ...await measure(work, 5, 30) });
    } finally { await s.stop(); }
  }
  // 128 次稳定快照检索单独采样；只在支持字节预算的新版本运行，避免旧版基准分配上百份大历史。
  {
    const raw = fixture(2000, 5), instance = backend(raw), s = service(instance);
    try {
      await s.search({ query: '构建' }, owner);
      let stats = await s.renderer('stats', { lease: s.lease() });
      if (stats.snapshots) {
        global.gc?.(); const startHeap = process.memoryUsage().heapUsed;
        for (let i = 0; i < 127; i++) await s.search({ query: '构建' }, owner);
        global.gc?.(); stats = await s.renderer('stats', { lease: s.lease() });
        result.steadySnapshot = { ...stats.snapshots, fileState: stats.fileState,
          heapGrowthBytes: process.memoryUsage().heapUsed - startHeap };
        assert.equal(stats.snapshots.tokens, 128); assert.equal(stats.snapshots.snapshots, 1); assert.equal(stats.fileState.parses, 1);
      }
    } finally { await s.stop(); }
  }
  console.log(JSON.stringify(result, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
