'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createJsonFileBackend } = require('../json-file-backend.js');
const { createService } = require('../memory-service.js');
const { createBasisStore } = require('../memory-bases.js');
const { createTimingLog } = require('../timing-log.js');
const { MAX_FILE_BYTES } = require('../memory-governance.js');
const context = { sessionId: 'review-session', turnId: 'turn' };
const owner = { ...context, projectPath: 'E:/alpha' };
const fact = { title: '构建入口', content: '构建使用 build.ps1。', evidence: '请记住：构建使用 build.ps1。' };
const original = { schemaVersion: 1, revision: 1, updatedAt: '2026-01-01', entries: [{ id: 'old', title: '发布窗口', content: '周五发布。' }] };
const tick = () => new Promise(resolve => setImmediate(resolve));
const gate = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function harness(t, options = {}) {
  const state = { raw: JSON.stringify(options.document ?? original), reads: 0, writes: 0, settings: 0, sessions: 0 };
  const config = { autoSave: true, autoDelete: true };
  const backend = createJsonFileBackend({ ...options.backend,
    readText: async file => { state.reads++; await options.beforeRead?.(state, file); return state.raw; },
    writeText: async (file, raw) => { state.writes++; await options.beforeWrite?.(state, file); state.raw = raw; },
  });
  const service = createService({ jsonFile: backend, forceBackend: 'json-file', routeCheckMs: 0, ...options.service,
    getSettings: async () => { state.settings++; await options.beforeSettings?.(state); return config; },
    setSettings: async patch => Object.assign(config, patch),
    getSession: async ({ sessionId }) => { state.sessions++; return { sessionId, projectPath: 'E:/alpha' }; },
    getLlmContext: async () => ({ sessionId: context.sessionId, messages: [{ role: 'user', content: fact.evidence }] }),
  });
  t.after(() => service.stop());
  return { state, config, backend, service, read: () => service.search({ query: '构建' }, context),
    remember: (basis, ctx = context) => service.remember({ readToken: basis.readToken, items: [fact] }, ctx) };
}

test('正文被外部改动但未修改元数据，旧凭证拒绝覆盖；排版变化保持凭证一致', async t => {
  const h = harness(t); const basis = await h.backend.read(owner);
  h.state.raw = JSON.stringify(original, null, 4);
  assert.equal((await h.backend.read(owner)).stamp, basis.stamp);
  h.state.raw = JSON.stringify({ ...original, entries: [{ ...original.entries[0], content: '外部保留的内容' }] });
  await assert.rejects(h.backend.replace(owner, basis, [{ ...original.entries[0], content: '旧草稿' }]), { code: 'JSON_FILE_CONFLICT' });
  assert.equal(h.state.writes, 0); assert.equal(JSON.parse(h.state.raw).entries[0].content, '外部保留的内容');
});

test('JSON 冲突后同轮新凭证可以重提；旧凭证不越过失败回执', async t => {
  const h = harness(t); const basis = await h.read();
  h.state.raw = JSON.stringify({ ...original, revision: 2 });
  const conflict = await h.remember(basis); assert.equal(conflict.errorCode, 'JSON_FILE_CONFLICT');
  assert.equal((await h.remember(basis)).batchId, conflict.batchId);
  const saved = await h.remember(await h.read()); assert.equal(saved.status, 'saved');
  assert.notEqual(saved.batchId, conflict.batchId); assert.equal(h.state.writes, 1);
  assert.equal((await h.remember(await h.read())).batchId, saved.batchId);
});

test('读取文件期间取消，未进入 writeText', async t => {
  const controller = new AbortController();
  const h = harness(t, { beforeRead: state => { if (state.reads === 2) controller.abort(); } });
  const result = await h.remember(await h.read(), { ...context, signal: controller.signal });
  assert.equal(result.status, 'failed'); assert.equal(result.errorCode, 'MEMORY_CANCELLED'); assert.equal(h.state.writes, 0);
});

test('最终设置检查挂起时停止服务，迟到响应不得发出写入', async t => {
  const reached = gate(), release = gate();
  const h = harness(t, { beforeSettings: async state => { if (state.reads >= 2) { reached.resolve(); await release.promise; } } });
  const pending = h.remember(await h.read());
  await reached.promise; await h.service.stop();
  assert.equal(h.state.writes, 0);
  const result = await pending; assert.equal(result.errorCode, 'PLUGIN_UNLOADED');
  release.resolve(); await tick(); assert.equal(h.state.writes, 0);
});

test('超限文件在解析前拒绝；stat 可在分配全文前拒绝', async t => {
  const h = harness(t, { document: { schemaVersion: 1, entries: [{ id: 'large', title: '旧记录', content: 'x'.repeat(MAX_FILE_BYTES) }] } });
  await assert.rejects(h.backend.read(owner), { code: 'MEMORY_STORAGE_LIMIT' });
  assert.equal(h.backend.diagnostics().parses, 0); assert.equal(h.state.writes, 0);
  let reads = 0;
  const backend = createJsonFileBackend({ stat: async () => ({ size: MAX_FILE_BYTES + 1 }), readText: async () => { reads++; return '{}'; }, writeText: async () => {} });
  await assert.rejects(backend.read(owner), { code: 'MEMORY_STORAGE_LIMIT' }); assert.equal(reads, 0);
});

test('超条数在映射无效条目前拒绝', async () => {
  const backend = createJsonFileBackend({ readText: async () => JSON.stringify({ entries: Array(2001).fill(null) }), writeText: async () => {} });
  await assert.rejects(backend.read(owner), { code: 'MEMORY_CAPACITY_EXCEEDED' });
});

test('同版快照共享不可变对象，文件变化使快照失效', async t => {
  const h = harness(t); const first = await h.backend.read(owner); const second = await h.backend.read(owner);
  assert.equal(first, second); assert.equal(first.entries[0], first.allEntries[0]);
  assert.ok(Object.isFrozen(first.allEntries[0].governance.history));
  assert.throws(() => { first.allEntries[0].content = '污染'; }, TypeError);
  assert.equal(h.backend.diagnostics().parses, 1);
  h.state.raw = JSON.stringify({ ...original, entries: [{ ...original.entries[0], content: '新快照' }] });
  const fresh = await h.backend.read(owner); assert.notEqual(first.stamp, fresh.stamp);
  assert.equal(first.entries[0].content, original.entries[0].content); assert.equal(fresh.entries[0].content, '新快照');
});

test('同文件并发读取共享在途 I/O，凭证仍各自属于当前调用', async t => {
  const release = gate();
  const h = harness(t, { beforeRead: () => release.promise });
  const first = h.read(), second = h.read(); await tick(); assert.equal(h.state.reads, 1);
  release.resolve(); const [a, b] = await Promise.all([first, second]);
  assert.equal(a.status, 'searched'); assert.notEqual(a.readToken, b.readToken);
});

test('多次检索只保留一份同版快照，固定路由只需一次设置读取', async t => {
  const h = harness(t);
  await h.read(); assert.equal(h.state.settings, 1); assert.equal(h.state.sessions, 3);
  for (let i = 0; i < 12; i++) await h.read();
  const stats = await h.service.renderer('stats', { lease: h.service.lease() });
  assert.equal(stats.snapshots.tokens, 13); assert.equal(stats.snapshots.snapshots, 1);
  assert.equal(stats.fileState.parses, 1); assert.ok(stats.fileState.cacheHits >= 12);
});

test('快照字节预算按不同版本计数，淘汰返回失效而不是空库', () => {
  const store = createBasisStore({ maxTokens: 5, maxBytes: 100 });
  const basis = { backend: 'json-file', binding: { identity: 'project' }, stamp: 'one', entries: [], snapshotBytes: 60 };
  store.set('a', basis); store.set('b', { ...basis }); assert.equal(store.status().bytes, 60);
  store.set('c', { ...basis, stamp: 'two' }); assert.equal(store.get('a'), undefined); assert.equal(store.get('b'), undefined);
  assert.equal(store.get('c').stamp, 'two'); assert.equal(store.status().bytes, 60);
  store.clear(); assert.equal(store.status().bytes, 0);
});

test('写入已发出后超时进入不确定状态，不重放同文件；其他文件可以继续写', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const release = gate(), reached = gate(); let writes = 0;
  const files = new Map();
  const backend = createJsonFileBackend({ timeoutMs: 20, queueTimeoutMs: 50,
    readText: async file => files.get(file) ?? JSON.stringify({ schemaVersion: 1, entries: [] }),
    writeText: async (file, raw) => { writes++; if (file.includes('alpha')) { reached.resolve(); await release.promise; } files.set(file, raw); },
  });
  const basis = await backend.read(owner);
  const pending = backend.replace(owner, basis, [{ id: 'new', title: '新规则', content: '新正文' }]);
  await reached.promise; t.mock.timers.tick(20);
  await assert.rejects(pending, error => error.code === 'JSON_FILE_TIMEOUT' && error.writeAttempted);
  const other = { ...owner, projectPath: 'E:/beta' };
  await backend.replace(other, await backend.read(other), [{ id: 'b', title: '另一文件', content: '不被拖住' }]);
  await assert.rejects(backend.replace(owner, basis, []), { code: 'PREVIOUS_WRITE_UNVERIFIED' });
  assert.equal(writes, 2); release.resolve(); await tick();
  await assert.rejects(backend.replace(owner, basis, []), { code: 'PREVIOUS_WRITE_UNVERIFIED' }); assert.equal(writes, 2);
});

test('排队超时的变更在前作业结束后不会迟到执行', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const release = gate(), reached = gate(); let raw = JSON.stringify({ schemaVersion: 1, entries: [] }), writes = 0;
  const backend = createJsonFileBackend({ timeoutMs: 100, queueTimeoutMs: 10,
    readText: async () => raw, writeText: async (_file, value) => { writes++; reached.resolve(); await release.promise; raw = value; },
  });
  const basis = await backend.read(owner); const first = backend.replace(owner, basis, []); await reached.promise;
  const queued = backend.replace(owner, basis, []); await tick(); t.mock.timers.tick(10);
  await assert.rejects(queued, { code: 'MEMORY_QUEUE_TIMEOUT' }); release.resolve(); await first; await tick(); assert.equal(writes, 1);
});

test('真实未结束 I/O 数量有界，超时等待不伪装为底层取消', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const release = gate(); let reads = 0;
  const backend = createJsonFileBackend({ timeoutMs: 10, maxPendingIo: 2, readText: async () => { reads++; await release.promise; return JSON.stringify(original); }, writeText: async () => {} });
  for (const projectPath of ['E:/one', 'E:/two']) {
    const pending = backend.read({ ...owner, projectPath }); await tick(); t.mock.timers.tick(10);
    await assert.rejects(pending, { code: 'JSON_FILE_TIMEOUT' });
  }
  assert.equal(backend.diagnostics().pendingIo, 2);
  await assert.rejects(backend.read({ ...owner, projectPath: 'E:/three' }), { code: 'JSON_FILE_BUSY' });
  assert.equal(reads, 2); release.resolve(); await tick(); assert.equal(backend.diagnostics().pendingIo, 0);
  assert.equal((await backend.read(owner)).status, 'read');
});

test('写入发出后取消返回 unverified，不能把底层迟到成功当作可重试', async t => {
  const controller = new AbortController(), reached = gate(), release = gate();
  const h = harness(t, { beforeWrite: async () => { reached.resolve(); await release.promise; } });
  const basis = await h.read(); const pending = h.remember(basis, { ...context, signal: controller.signal });
  await reached.promise; controller.abort();
  const result = await pending; assert.equal(result.status, 'unverified'); assert.equal(result.errorCode, 'MEMORY_CANCELLED');
  release.resolve(); await tick(); assert.equal(h.state.writes, 1);
  const second = await h.remember(basis); assert.equal(second.status, 'unverified'); assert.equal(h.state.writes, 1);
});

test('JSON 操作产生文件、检索与 total 阶段，日志不含身份、正文或令牌', async t => {
  const log = createTimingLog({ flushMs: 0 }); const h = harness(t, { service: { log } });
  const basis = await h.read(); await h.remember(basis);
  const stats = await h.service.renderer('stats', { lease: h.service.lease() });
  for (const phase of ['owner', 'settings', 'queue', 'file_read', 'parse_validate', 'recall', 'rank', 'fit', 'evidence', 'file_write', 'read_back', 'total']) {
    assert.ok(stats.operations.some(record => record.phase === phase), phase);
  }
  assert.equal(stats.operations.filter(record => record.phase === 'total').length, 2);
  assert.ok(log.records().some(record => record.kind === 'operation' && record.operation === 'append'));
  assert.doesNotMatch(JSON.stringify(log.records()), /review-session|E:\/alpha|build\.ps1|readToken|sessionId|projectPath/);
});

test('Renderer 编辑入口仍校验 lease，JSON 握手关闭原生 worker', async t => {
  const h = harness(t);
  const connected = await h.service.renderer('connect', { version: require('../manifest.json').version });
  assert.equal(connected.capabilities.nativeWorker, false);
  await assert.rejects(h.service.renderer('editor', { lease: 'wrong', action: 'read', sessionId: context.sessionId }), /lease/);
  assert.equal(h.state.reads, 0);
});

test('写前读取不得加入早于前次提交的只读 Promise', async () => {
  let raw = JSON.stringify(original), delayRead = false, writes = 0, guards = 0;
  const reachedGuard = gate(), releaseGuard = gate(), reachedRead = gate(), releaseRead = gate();
  const backend = createJsonFileBackend({ readText: async () => {
    const captured = raw;
    if (delayRead) { delayRead = false; reachedRead.resolve(); await releaseRead.promise; }
    return captured;
  }, writeText: async (_file, value) => { writes++; raw = value; } });
  const basis = await backend.read(owner);
  const first = backend.replace(owner, basis, [{ ...original.entries[0], content: '第一次提交' }], { guard: async () => {
    if (++guards === 2) { reachedGuard.resolve(); await releaseGuard.promise; }
  } });
  await reachedGuard.promise;
  delayRead = true; const oldRead = backend.read(owner); await reachedRead.promise;
  releaseGuard.resolve(); await first;
  const second = backend.replace(owner, basis, [{ ...original.entries[0], content: '旧版本第二次提交' }]);
  await assert.rejects(second, { code: 'JSON_FILE_CONFLICT' });
  releaseRead.resolve(); await oldRead;
  assert.equal(writes, 1); assert.equal(JSON.parse(raw).entries[0].content, '第一次提交');
});

test('保存阶段元数据挂起后超时，回执退出 saving 并释放 basis', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const release = gate(), reached = gate(); let raw = JSON.stringify(original), calls = 0, writes = 0;
  const backend = createJsonFileBackend({ readText: async () => raw, writeText: async (_file, value) => { writes++; raw = value; } });
  const service = createService({ jsonFile: backend, forceBackend: 'json-file', routeCheckMs: 0, operationTimeoutMs: 10,
    getSettings: async () => ({ autoSave: true }),
    getSession: async ({ sessionId }) => { if (++calls === 5) { reached.resolve(); await release.promise; } return { sessionId, projectPath: owner.projectPath }; },
    getLlmContext: async () => ({ sessionId: context.sessionId, messages: [{ role: 'user', content: fact.evidence }] }),
  });
  t.after(() => { release.resolve(); service.stop(); });
  const basis = await service.search({ query: '构建' }, context);
  const args = { readToken: basis.readToken, items: [fact] }, pending = service.remember(args, context);
  await reached.promise; t.mock.timers.tick(10); assert.equal((await pending).errorCode, 'JSON_FILE_TIMEOUT'); await tick();
  const receipt = [...service._records.values()][0]; assert.equal(receipt.status, 'failed'); assert.equal(receipt.basis, null);
  assert.equal((await service.remember(args, context)).status, 'failed'); assert.equal(writes, 0);
});

for (const editor of [false, true]) test(`并发淘汰读取凭证返回明确过期错误（${editor ? '编辑器' : '检索'}）`, async t => {
  const release = gate(), reached = gate(); let settingsCalls = 0;
  const raw = JSON.stringify(original);
  const backend = createJsonFileBackend({ readText: async () => raw, writeText: async () => {} });
  const size = (await backend.read(owner)).snapshotBytes;
  const service = createService({ jsonFile: backend, forceBackend: 'json-file', routeCheckMs: 0, snapshotBudgetBytes: size + 10,
    getSession: async ({ sessionId }) => ({ sessionId, projectPath: sessionId === 'b' ? 'E:/beta' : owner.projectPath }),
    getSettings: async () => { if (++settingsCalls === 1) { reached.resolve(); await release.promise; } return { autoSave: true }; },
  });
  t.after(() => { release.resolve(); service.stop(); });
  const first = editor ? service.editor({ action: 'read' }, context) : service.search({ query: '发布' }, context);
  await reached.promise;
  const second = service.search({ query: '发布' }, { sessionId: 'b', turnId: 'turn' }); await tick();
  release.resolve(); const result = await first;
  assert.equal(result.status, 'failed'); assert.equal(result.errorCode, 'READ_TOKEN_EXPIRED'); assert.equal((await second).status, 'searched');
});
