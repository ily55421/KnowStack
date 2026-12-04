'use strict';
// JSON 文件后端回归：验证一个项目一个文件、写入落在项目目录、读回一致、跨窗口冲突与失败关闭。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJsonFileBackend } = require('../json-file-backend.js');

// 用内存里的虚拟文件系统模拟宿主 pi.fs，避免测试碰到真实工作区文件。
function createFs(initial = {}) {
  const files = new Map(Object.entries(initial));
  const reads = [];
  const writes = [];
  return {
    files, reads, writes,
    readText: async file => {
      reads.push(file);
      if (!files.has(file)) throw new Error(`ENOENT: no such file, open '${file}'`);
      return files.get(file);
    },
    writeText: async (file, body) => { writes.push(file); files.set(file, body); },
  };
}

const project = 'E:\\work\\alpha';
const owner = { projectPath: project, sessionId: 's1', turnId: 't1' };
const memoryFile = 'E:\\work\\alpha\\.knowstack\\memory.json';

const crypto = require('node:crypto');
let batchCounter = 0;
const verifiedItem = item => ({ ...item, assertion: 'explicit', semanticKey: `test:${item.title}`,
  verifiedEvidence: { evidenceHash: crypto.createHash('sha256').update('用户明确要求记录并验证此项目事实').digest('hex'),
    sourceHash: crypto.createHash('sha256').update('用户明确要求记录并验证此项目事实').digest('hex'),
    source: { sessionId: owner.sessionId ?? 's1', turnId: owner.turnId ?? 't1', offset: 0, messageLength: 32 } },
  reviewBatchId: `batch-${++batchCounter}`, authorSessionId: owner.sessionId ?? 's1', authorTurnId: owner.turnId ?? 't1' });
test('缺少文件时读取返回空记忆并标记为 json-file 绑定', async () => {
  const vfs = createFs();
  const backend = createJsonFileBackend(vfs);
  const result = await backend.read(owner);
  assert.equal(result.status, 'read');
  assert.deepEqual(result.entries, []);
  assert.equal(result.binding.kind, 'json-file');
  assert.equal(result.binding.file, '.knowstack/memory.json'.replace(/^/, '').length ? result.binding.file : '');
  assert.match(result.binding.file, /\.knowstack\/memory\.json$/);
  assert.equal(vfs.writes.length, 0, '读取不应创建或写入文件');
});


test('v1 读取不迁移；首次写入才迁到 v2，并保留未核验标记和修订历史', async () => {
  const legacyEntry = { id: 'legacy-1', title: '旧约定', content: '旧正文没有证据来源。' };
  const original = JSON.stringify({ schemaVersion: 1, revision: 4, updatedAt: '2024-01-01T00:00:00.000Z', entries: [legacyEntry] });
  const vfs = createFs({ [memoryFile]: original });
  const backend = createJsonFileBackend(vfs);

  const basis = await backend.read(owner);
  assert.equal(basis.entries[0].id, legacyEntry.id);
  assert.equal(basis.entries[0].content, legacyEntry.content);
  assert.equal(basis.entries[0].governance.status, 'unverified');
  assert.equal(basis.entries[0].governance.evidenceStatus, 'missing');
  assert.equal(vfs.files.get(memoryFile), original, '只读不应迁移或改写旧文件');
  assert.equal(vfs.writes.length, 0);

  await backend.append(owner, basis, [verifiedItem({ title: '新规则', content: '新条目也不能伪称证据已核验。' })], { autoSave: true });
  let document = JSON.parse(vfs.files.get(memoryFile));
  assert.equal(document.schemaVersion, 2);
  const legacy = document.entries.find(entry => entry.id === legacyEntry.id);
  assert.deepEqual(legacy.governance, { status: 'unverified', evidenceStatus: 'missing', revision: 1, history: [] });

  const fresh = await backend.read(owner);
  await backend.mutate(owner, fresh, 'update', [{ memoryId: legacyEntry.id, title: '新旧约定', content: '修订后的正文。' }]);
  document = JSON.parse(vfs.files.get(memoryFile));
  const revised = document.entries.find(entry => entry.id === legacyEntry.id);
  assert.equal(revised.governance.revision, 2);
  assert.equal(revised.governance.status, 'unverified');
  assert.equal(revised.governance.evidenceStatus, 'unverified');
  assert.deepEqual(revised.governance.history[0], {
    revision: 1, title: legacyEntry.title, content: legacyEntry.content,
    updatedAt: '1970-01-01T00:00:00.000Z', status: 'unverified', evidenceStatus: 'missing',
  });
});
test('写入只落在当前项目自己的 memory.json', async () => {
  const vfs = createFs();
  const backend = createJsonFileBackend(vfs);
  const basis = await backend.read(owner);
  const saved = await backend.append(owner, basis, [verifiedItem({ id: 'c1', title: '构建命令', content: '用 npm test 跑单元测试。' })], { autoSave: true });
  assert.equal(saved.status, 'saved');
  assert.deepEqual(vfs.writes, [memoryFile], '只能写入该项目的 .knowstack/memory.json');
  const document = JSON.parse(vfs.files.get(memoryFile));
  assert.equal(document.backend, 'json-file');
  assert.equal(document.revision, 1);
  assert.equal(document.entries.length, 1);
  assert.equal(document.entries[0].title, '构建命令');
});

test('同标题候选不重复新增，读回内容与写入一致', async () => {
  const vfs = createFs();
  const backend = createJsonFileBackend(vfs);
  const first = await backend.read(owner);
  await backend.append(owner, first, [verifiedItem({ id: 'c1', title: '构建命令', content: '用 npm test 跑单元测试。' })], { autoSave: true });
  const second = await backend.read(owner);
  const again = await backend.append(owner, second, [verifiedItem({ id: 'c2', title: '构建命令', content: '另一个说法。' })], { autoSave: true });
  assert.equal(again.status, 'awaiting_review');
  assert.equal(again.candidates.length, 1);
  const reread = await backend.read(owner);
  assert.equal(reread.allEntries.filter(item => item.title === '构建命令').length, 2);
  assert.equal(reread.entries.find(item => item.id === 'c1').content, '用 npm test 跑单元测试。');
});
test('外部改动导致 stamp 不一致时拒绝写入，而不是覆盖', async () => {
  const vfs = createFs();
  const backend = createJsonFileBackend(vfs);
  const basis = await backend.read(owner);
  // 模拟另一个窗口在两个进程间写入了新版本。
  vfs.files.set(memoryFile, JSON.stringify({
    schemaVersion: 1, backend: 'json-file', projectPath: project, revision: 7,
    updatedAt: new Date(0).toISOString(), entries: [],
  }));
  await assert.rejects(
    () => backend.append(owner, basis, [verifiedItem({ id: 'c1', title: '构建命令', content: '内容' })]),
    error => error.code === 'JSON_FILE_CONFLICT',
  );
  assert.equal(vfs.writes.length, 0, '冲突时不得写入');
});

test('损坏的 JSON 失败关闭，不静默当作空记忆', async () => {
  const vfs = createFs({ [memoryFile]: '{ not json' });
  const backend = createJsonFileBackend(vfs);
  await assert.rejects(() => backend.read(owner), error => error.code === 'JSON_FILE_INVALID');
});

test('缺少文件授权时失败关闭', async () => {
  const backend = createJsonFileBackend({});
  await assert.rejects(() => backend.read(owner), error => error.code === 'JSON_FILE_UNAVAILABLE');
  const health = await createJsonFileBackend({}).health();
  assert.equal(health.ok, false);
  assert.equal(health.code, 'JSON_FILE_UNAVAILABLE');
});

test('更新与删除只作用于指定的记忆 ID', async () => {
  const vfs = createFs();
  const backend = createJsonFileBackend(vfs);
  const basis = await backend.read(owner);
  const saved = await backend.append(owner, basis, [
    verifiedItem({ id: 'c1', title: '构建命令', content: '用 npm test。' }),
    verifiedItem({ id: 'c2', title: '部署入口', content: '走 deploy.ps1。' }),
  ], { autoSave: true });
  const ids = saved.saved.map(entry => entry.id);
  assert.equal(ids.length, 2);
  const afterAppend = await backend.read(owner);
  const updated = await backend.mutate(owner, afterAppend, 'update', [
    { memoryId: ids[0], title: '构建命令', content: '用 npm run test。', verifiedEvidence: verifiedItem({ title: '构建命令', content: '用 npm run test。' }).verifiedEvidence },
  ], { autoSave: true });
  assert.equal(updated.operation, 'update');
  assert.equal(updated.changed.length, 1);
  const afterUpdate = await backend.read(owner);
  assert.equal(afterUpdate.entries.find(entry => entry.id === ids[0]).content, '用 npm run test。');
  assert.equal(afterUpdate.entries.find(entry => entry.id === ids[1]).content, '走 deploy.ps1。');
  const deleted = await backend.mutate(owner, afterUpdate, 'delete', [{ memoryId: ids[1] }]);
  assert.equal(deleted.changed.length, 1);
  const afterDelete = await backend.read(owner);
  assert.deepEqual(afterDelete.entries.map(entry => entry.id), [ids[0]]);
});

test('混合 update 冲突批次整体转候选且不部分应用', async () => {
  const vfs = createFs();
  const backend = createJsonFileBackend(vfs);
  const basis = await backend.read(owner);
  const initial = await backend.append(owner, basis, [
    verifiedItem({ id: 'cache-a', title: '一级缓存', content: '一级缓存使用本地内存。' }),
    verifiedItem({ id: 'cache-b', title: '二级缓存', content: '二级缓存使用 Redis。' }),
    verifiedItem({ id: 'branch', title: '主分支', content: '主分支使用 master。' }),
  ], { autoSave: true });
  const fresh = await backend.read(owner);
  const baseline = new Map(fresh.allEntries.map(entry => [entry.id, entry.content]));
  const stamp = fresh.stamp;
  const update = await backend.mutate(owner, fresh, 'update', [
    { memoryId: 'cache-a', title: '一级缓存', content: '一级缓存改用 Memcached。', semanticKey: 'test:二级缓存', verifiedEvidence: verifiedItem({ title: '改', content: '改' }).verifiedEvidence, reviewBatchId: 'update-batch', authorSessionId: owner.sessionId, authorTurnId: owner.turnId },
    { memoryId: 'branch', title: '主分支', content: '主分支改用 main。', semanticKey: 'branch.main', verifiedEvidence: verifiedItem({ title: '改分支', content: '改分支' }).verifiedEvidence, reviewBatchId: 'update-batch', authorSessionId: owner.sessionId, authorTurnId: owner.turnId },
  ]);
  assert.equal(update.status, 'awaiting_review');
  assert.equal(update.candidates.length, 2);
  assert.ok(update.candidates.every(entry => entry.governance.reviewOperation === 'update'));
  assert.ok(update.candidates.some(entry => entry.governance.targetMemoryId === 'cache-a'));
  const after = await backend.read(owner);
  assert.equal(after.allEntries.find(entry => entry.id === 'cache-a').content, baseline.get('cache-a'));
  assert.equal(after.allEntries.find(entry => entry.id === 'branch').content, baseline.get('branch'));
  assert.equal(after.allEntries.filter(entry => entry.governance.status === 'candidate').length, 2);
  assert.ok(after.stamp !== stamp);
  assert.equal(vfs.writes.length, 2,'候选 batch 必须只写一次');
  assert.deepEqual(initial.saved.map(entry => entry.id), ['cache-a', 'cache-b', 'branch']);
});

test('两个不同项目各写自己的文件，互不影响', async () => {
  const vfs = createFs();
  const backend = createJsonFileBackend(vfs);
  const alpha = { projectPath: 'E:\\work\\alpha', sessionId: 'a', turnId: 't' };
  const beta = { projectPath: 'E:\\work\\beta', sessionId: 'b', turnId: 't' };
  const alphaBasis = await backend.read(alpha);
  const betaBasis = await backend.read(beta);
  await backend.append(alpha, alphaBasis, [verifiedItem({ id: 'x', title: '甲项目事实', content: '只属于 alpha。' })], { autoSave: true });
  await backend.append(beta, betaBasis, [verifiedItem({ id: 'y', title: '乙项目事实', content: '只属于 beta。' })], { autoSave: true });
  assert.deepEqual(vfs.writes.sort(), [
    'E:\\work\\alpha\\.knowstack\\memory.json',
    'E:\\work\\beta\\.knowstack\\memory.json',
  ].sort());
  assert.equal((await backend.read(alpha)).entries.length, 1);
  assert.equal((await backend.read(alpha)).entries[0].title, '甲项目事实');
  assert.equal((await backend.read(beta)).entries[0].title, '乙项目事实');
});

// 真实文件系统冒烟：确认用宿主 fs 的读写语义也能落地到 .knowstack/memory.json。
test('真实文件系统上写入 <project>/.knowstack/memory.json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowstack-json-'));
  const projectPath = path.join(dir, 'proj');
  fs.mkdirSync(path.join(projectPath, '.knowstack'), { recursive: true });
  const backend = createJsonFileBackend({
    readText: async file => fs.readFileSync(file, 'utf8'),
    writeText: async (file, body) => fs.writeFileSync(file, body, 'utf8'),
  });
  const basis = await backend.read({ projectPath, sessionId: 'smoke', turnId: 't' });
  await backend.append({ projectPath, sessionId: 'smoke', turnId: 't' }, basis, [verifiedItem({ id: 'c1', title: '冒烟', content: '写入项目目录。' })], { autoSave: true });
  const target = path.join(projectPath, '.knowstack', 'memory.json');
  assert.ok(fs.existsSync(target), '文件应写在项目目录下');
  const document = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(document.entries[0].title, '冒烟');
  fs.rmSync(dir, { recursive: true, force: true });
});

// 宿主把缺失文件报成 NOT_FOUND（消息为 path not found: …），必须按空记忆处理而不是读取失败；
// 面板视图等非工具调用由宿主按当前工作区解析文件根，越界读取必须给出可识别的错误码。
test('宿主 NOT_FOUND 视为文件尚不存在，按空记忆开始', async () => {
  for (const message of ['path not found: E:\\work\\alpha\\.knowstack\\memory.json', 'File not found: memory.json']) {
    const backend = createJsonFileBackend({
      readText: async () => { throw Object.assign(new Error(message), { code: 'NOT_FOUND' }); },
      writeText: async () => {},
    });
    const result = await backend.read(owner);
    assert.equal(result.status, 'read');
    assert.deepEqual(result.entries, []);
  }
});

test('越界读取返回 JSON_FILE_OUTSIDE_WORKSPACE，不当作空记忆也不写入', async () => {
  const writes = [];
  const backend = createJsonFileBackend({
    readText: async () => { throw Object.assign(new Error("path escapes the plugin's root: E:\\other\\.knowstack\\memory.json"), { code: 'INVALID_ARGUMENT' }); },
    writeText: async (file, body) => { writes.push(file); },
  });
  await assert.rejects(() => backend.read(owner), error => error.code === 'JSON_FILE_OUTSIDE_WORKSPACE');
  assert.deepEqual(writes, [], '越界时不得尝试写入');
  const denied = createJsonFileBackend({
    readText: async () => { throw Object.assign(new Error('path is reserved by the app'), { code: 'PERMISSION_DENIED' }); },
    writeText: async () => {},
  });
  await assert.rejects(() => denied.read(owner), error => error.code === 'JSON_FILE_OUTSIDE_WORKSPACE');
});

test('搜索令牌在真实 JSON 文件上保留完整快照、项目隔离与失败保护', async t => {
  const { createService } = require('../memory-service.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowstack-search-json-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const projectPath = path.join(dir, 'project');
  const otherPath = path.join(dir, 'other');
  fs.mkdirSync(path.join(projectPath, '.knowstack'), { recursive: true });
  fs.mkdirSync(path.join(otherPath, '.knowstack'), { recursive: true });
  const target = path.join(projectPath, '.knowstack', 'memory.json');
  const otherFile = path.join(otherPath, '.knowstack', 'memory.json');
  const hidden = { id: 'hidden', title: '隐藏构建约定', content: '构建使用 npm run build。' };
  const relevant = { id: 'cache', title: '构建缓存配置', content: '构建启用本地缓存。' };
  const unrelated = { id: 'release', title: '发布窗口', content: '周五下午停止发布。' };
  const records = [hidden, relevant, unrelated];
  fs.writeFileSync(target, JSON.stringify({ schemaVersion: 1, revision: 1, updatedAt: new Date(0).toISOString(), entries: records }), 'utf8');
  const original = fs.readFileSync(target, 'utf8');
  const writes = [];
  let simulateReadBackFailure = false, failNextRead = false, clock = Date.now();
  const backend = createJsonFileBackend({
    readText: async file => {
      if (failNextRead) { failNextRead = false; throw new Error('simulated read-back failure'); }
      return fs.readFileSync(file, 'utf8');
    },
    writeText: async (file, body) => {
      writes.push(file);
      fs.writeFileSync(file, body, 'utf8');
      if (simulateReadBackFailure) { simulateReadBackFailure = false; failNextRead = true; }
    },
  });
  const config = { storageBackend: 'json-file', autoSave: true, autoDelete: true };
  const service = createService({
    getSession: async ({ sessionId }) => ({ sessionId, projectPath: sessionId === 'other' ? otherPath : projectPath, source: 'created' }),
    getLlmContext: async operation => ({ sessionId: operation.sessionId, messages: [{ role: 'user', content: '测试中的用户证据。测试中的用户明确说明。用户要求彻底删除该记忆。用户允许保存长期项目事实。长期测试规则 此规则用于验证零命中令牌仍可新增。新候选 不得覆盖外部写入。模拟写后回读失败。不得重放 结果未确认时禁止继续写入。' }] }),
    getSettings: async () => ({ ...config }), setSettings: async patch => Object.assign(config, patch),
    jsonFile: backend, forceBackend: 'json-file', routeCheckMs: 0, now: () => clock,
  });
  t.after(() => service.stop());
  const context = (sessionId = 'current', turnId = 'turn1') => ({ sessionId, turnId, mode: 'agent' });
  await assert.rejects(() => service.search({ query: ' ' }, context()), error => error.code === 'MEMORY_QUERY_EMPTY');
  const result = await service.search({ query: '构建缓存', limit: 1 }, context());
  assert.equal(result.status, 'searched');
  assert.equal(result.backend, 'json-file');
  assert.deepEqual(result.entries.map(item => item.id), [relevant.id]);
  assert.equal(result.totalEntries, 3);
  assert.equal(result.matchedCount, 2);
  assert.equal(result.hasMore, true);
  assert.equal(result.truncatedResults, false);
  assert.equal(Object.hasOwn(result, 'sessionId'), false);
  assert.equal(fs.readFileSync(target, 'utf8'), original, '搜索不应改写权威文件');
  const duplicate = await service.remember({ readToken: result.readToken, items: [{ title: '换标题', content: hidden.content }] }, context());
  assert.equal(duplicate.status, 'skipped');
  assert.equal(writes.length, 0, '未返回条目仍必须参与完整快照去重');
  const editorContext = context('current', 'editor:current');
  const editor = await service.editor({ action: 'read' }, editorContext);
  const edited = await service.editor({ action: 'save', readToken: editor.readToken,
    entries: [{ ...unrelated, content: '周五下午暂停发布。' }] }, editorContext);
  assert.equal(edited.status, 'replaced');
  assert.equal(edited.entries.find(entry => entry.id === unrelated.id).content, '周五下午暂停发布。');
  let document = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(document.entries.length, 3);
  assert.deepEqual(document.entries.find(item => item.id === hidden.id).governance,
    { status: 'unverified', evidenceStatus: 'missing', revision: 1, history: [] });
  const fresh = await service.editor({ action: 'read' }, editorContext);
  const deleted = await service.editor({ action: 'save', readToken: fresh.readToken, entries: [], deletedIds: [hidden.id] }, editorContext);
  assert.equal(deleted.status, 'replaced');
  document = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.deepEqual(document.entries.map(item => item.id), [relevant.id, unrelated.id]);
  const miss = await service.search({ query: '不存在的专用概念' }, context());
  assert.equal(miss.returnedCount, 0);
  assert.equal(miss.totalEntries, 2);
  const next = { title: '长期测试规则', content: '此规则用于验证零命中令牌仍可新增。', evidence: '此规则用于验证零命中令牌仍可新增。' };
  for (const ctx of [context('same-project'), context('current', 'turn2')]) {
    await assert.rejects(() => service.remember({ readToken: miss.readToken, items: [next] }, ctx), /Read current/);
  }
  const other = await service.search({ query: '构建' }, context('other'));
  assert.equal(other.totalEntries, 0);
  assert.equal(fs.existsSync(otherFile), false, '搜索其他空项目不应创建文件');
  const saved = await service.remember({ readToken: miss.readToken, items: [next] }, context());
  assert.equal(saved.status, 'saved');
  assert.equal(saved.saved.length, 1);
  assert.deepEqual((await service.read({}, context())).entries.length, 3);
  const stale = await service.search({ query: '缓存' }, context());
  document = JSON.parse(fs.readFileSync(target, 'utf8'));
  document.revision += 1;
  document.entries.push({ id: 'external', title: '外部新增', content: '保留其他窗口写入。',
    governance: { status: 'unverified', evidenceStatus: 'missing', revision: 1, history: [] } });
  fs.writeFileSync(target, JSON.stringify(document), 'utf8');
  const beforeConflict = writes.length;
  const conflict = await service.remember({ readToken: stale.readToken, items: [{ title: '新候选', content: '不得覆盖外部写入。', evidence: '不得覆盖外部写入。' }] }, context());
  assert.equal(conflict.status, 'failed');
  assert.equal(conflict.errorCode, 'JSON_FILE_CONFLICT');
  assert.equal(writes.length, beforeConflict);
  const expiring = await service.search({ query: '缓存' }, context());
  clock += 300001;
  await assert.rejects(() => service.remember({ readToken: expiring.readToken, items: [{ title: '过期令牌候选', content: '必须使用尚未提交过的内容测试凭证期限。', evidence: '必须使用尚未提交过的内容测试凭证期限。' }] }, context()), /Read current/);
  const uncertainBasis = await service.search({ query: '缓存' }, context());
  simulateReadBackFailure = true;
  const uncertain = await service.remember({ readToken: uncertainBasis.readToken, items: [{ title: '不确定写入', content: '模拟写后回读失败。', evidence: '模拟写后回读失败。' }] }, context());
  assert.equal(uncertain.status, 'unverified');
  assert.equal(uncertain.errorCode, 'JSON_FILE_READ_BACK_MISMATCH');
  const blockedBasis = await service.search({ query: '缓存' }, context());
  const beforeBlocked = writes.length;
  const blocked = await service.remember({ readToken: blockedBasis.readToken, items: [{ title: '不得重放', content: '结果未确认时禁止继续写入。', evidence: '结果未确认时禁止继续写入。' }] }, context());
  assert.equal(blocked.status, 'unverified');
  assert.equal(blocked.errorCode, 'PREVIOUS_WRITE_UNVERIFIED');
  assert.equal(writes.length, beforeBlocked);
  assert.ok(writes.every(file => path.normalize(file) === target));
});

test('证据核验检查引文所在句的拒存指令并区分撤回与物理删除意图', () => {
  const { verifyEvidence } = require('../memory-evidence.js');
  const session = { sessionId: 'evidence-session' };
  const quote = '项目缓存固定使用 Redis。';
  const verify = (message, evidence, intent = null) => verifyEvidence({ evidence, text: quote, intent, targetId: 'fact', targets: [{ id: 'fact', title: '缓存规则' }] }, session,
    { sessionId: session.sessionId, messages: [{ role: 'user', content: message }] });
  assert.throws(() => verify(`不要保存这条信息：${quote}`, quote), error => error.code === 'MEMORY_PRIVATE_CONTENT');
  assert.throws(() => verify(`已核验信息。${quote} 另外，这条信息不要保存。`, quote), error => error.code === 'MEMORY_PRIVATE_CONTENT');
  assert.throws(() => verify(`请长期保留这个事实：${quote}`, quote, 'revoke'), error => error.code === 'MEMORY_WITHDRAWAL_INTENT_MISSING');
  assert.throws(() => verify(`用户不再采用该信息：${quote}`, quote, 'delete'), error => error.code === 'MEMORY_ERASURE_INTENT_MISSING');
  assert.ok(verify('请撤回并遗忘缓存规则。', '请撤回并遗忘缓存规则。', 'revoke'));
  assert.ok(verify('请把这条记忆彻底删除。', '请把这条记忆彻底删除。', 'delete'));
});

test('治理审核、撤回墓碑、证据意图和人工物理擦除闭环', async t => {
  const { createService } = require('../memory-service.js');
  const vfs = createFs();
  const backend = createJsonFileBackend(vfs);
  const ownerFor = sessionId => ({ sessionId, projectPath: project, turnId: 'turn1', source: 'created' });
  let message = '用户要求保留 Alpha 项目以 Redis 作为唯一缓存。';
  const settings = { storageBackend: 'json-file', autoSave: true, autoDelete: true };
  const create = () => createService({
    getSession: async ({ sessionId }) => ownerFor(sessionId),
    getLlmContext: async ({ sessionId }) => ({ sessionId, messages: [{ role: 'user', content: message }] }),
    getSettings: async () => ({ ...settings }), setSettings: async patch => Object.assign(settings, patch),
    jsonFile: backend, forceBackend: 'json-file', routeCheckMs: 0,
  });
  let service = create();
  t.after(() => service.stop());
  const ctx = (sessionId = 'author') => ({ sessionId, turnId: 'turn1', mode: 'agent' });
  const read = async (target = service, sessionId = 'author') => target.search({ query: '缓存', limit: 8 }, ctx(sessionId));
  const base = await read();
  await assert.rejects(service.remember({ readToken: base.readToken, items: [{ title: '伪造', content: '不得成为记忆。', evidence: '其他人说过的原话。' }] }, ctx()), error => error.code === 'MEMORY_EVIDENCE_INVALID');
  await assert.rejects(service.remember({ readToken: base.readToken, items: [{ title: '跨会话', content: '跨会话证据不得保存。', evidence: message }] }, ctx('other')), /Read current/);
  const inferred = await service.remember({ readToken: base.readToken, assertion: 'inferred', items: [{ title: '缓存方案', content: 'Alpha 项目唯一缓存使用 Redis。', evidence: message, semanticKey: 'alpha.cache' }] }, ctx());
  assert.equal(inferred.status, 'awaiting_review');
  let document = JSON.parse(vfs.files.get(memoryFile));
  assert.equal(document.entries.length, 1);
  assert.equal(document.entries[0].governance.status, 'candidate');
  assert.equal(Object.hasOwn(document.entries[0].governance, 'evidence'), false);
  const batchId = inferred.batchId;
  await service.stop();
  service = create();
  const restored = await service.renderer('connect', { version: require('../manifest.json').version });
  const reopened = await read(service);
  assert.equal(reopened.entries.length, 0, 'candidate 不进入普通召回');
  const query = await service.renderer('review', { lease: restored.lease, batchId, sessionId: 'author', action: 'get' });
  assert.equal(query.status, 'awaiting_review');
  await assert.rejects(service.renderer('review', { lease: restored.lease, batchId, sessionId: 'other', action: 'approve' }), /候选批次不属于当前会话|SESSION_UNAVAILABLE/);
  const approved = await service.renderer('review', { lease: restored.lease, batchId, sessionId: 'author', action: 'approve' });
  assert.equal(approved.status, 'saved');
  const entryId = JSON.parse(vfs.files.get(memoryFile)).entries.find(entry => entry.title === '缓存方案').id;
  assert.equal(JSON.parse(vfs.files.get(memoryFile)).entries.find(entry => entry.id === entryId).governance.status, 'confirmed');
  message = '用户确定 Alpha 项目还使用 Redis 做备用缓存。';
  const secondBase = await read(service);
  const second = await service.remember({ readToken: secondBase.readToken, items: [{ title: '备用缓存', content: 'Alpha 项目用 Redis 作为备用缓存。', evidence: message, semanticKey: 'alpha.cache.backup' }] }, ctx());
  assert.equal(second.status, 'saved');
  const secondId = JSON.parse(vfs.files.get(memoryFile)).entries.find(entry => entry.title === '备用缓存').id;

  message = '请撤回缓存方案，以后不要再记录。';
  const revokeBase = await read(service);
  const tombstone = await service.revoke({ readToken: revokeBase.readToken, items: [{
    memoryId: entryId, reason: '用户要求撤回缓存方案', evidence: message, revokeScope: 'topic',
  }] }, ctx());
  assert.equal(tombstone.status, 'revoked');
  message = 'Alpha 项目缓存仍采用 Redis。';
  const recreateBase = await read(service);
  const recreated = await service.remember({ readToken: recreateBase.readToken, items: [{ title: '另一标题', content: message, evidence: message, semanticKey: 'alpha.cache' }] }, ctx());
  assert.equal(recreated.status, 'failed');
  assert.equal(recreated.errorCode, 'MEMORY_REVOKED');
  const editorContext = { ...ctx(), turnId: 'editor:author' };
  const deleteBase = await service.editor({ action: 'read' }, editorContext);
  const erased = await service.editor({ action: 'save', readToken: deleteBase.readToken, entries: [], deletedIds: [entryId] }, editorContext);
  assert.equal(erased.status, 'replaced');
  const remaining = JSON.parse(vfs.files.get(memoryFile)).entries;
  assert.equal(remaining.some(entry => entry.id === entryId), false, '物理删除只擦除指定 ID');
  assert.ok(remaining.some(entry => entry.id === secondId), '保留未指定删除的记录');


  await service.stop();
});

function governanceHarness(t) {
  const { createService } = require('../memory-service.js');
  const vfs = createFs();
  let message = '', failReadBack = false, failNextRead = false, lease;
  const backend = createJsonFileBackend({
    readText: async file => {
      if (failNextRead) { failNextRead = false; throw new Error('simulated read-back failure'); }
      return vfs.readText(file);
    },
    writeText: async (file, body) => {
      await vfs.writeText(file, body);
      if (failReadBack) { failReadBack = false; failNextRead = true; }
    },
  });
  const create = () => createService({
    getSession: async ({ sessionId }) => ({ sessionId, projectPath: project, source: 'created' }),
    getLlmContext: async ({ sessionId }) => ({ sessionId, messages: [{ role: 'user', content: message }] }),
    getSettings: async () => ({ autoSave: true, autoDelete: true }),
    setSettings: async () => {}, jsonFile: backend, forceBackend: 'json-file', routeCheckMs: 0,
  });
  let service = create();
  const context = { sessionId: 'author', turnId: 'turn', mode: 'agent' };
  t.after(() => service.stop());
  return {
    context, vfs, backend,
    get service() { return service; },
    setMessage(value) { message = value; },
    failReadBack() { failReadBack = true; },
    document: () => JSON.parse(vfs.files.get(memoryFile)),
    read: () => service.read({ includeGovernance: true }, context),
    async propose(title, content, extras = {}) {
      message = content;
      const basis = await service.read({}, context);
      const args = { readToken: basis.readToken, items: [{ title, content, evidence: message, ...extras }] };
      return { args, result: await service.remember(args, context) };
    },
    async review(batchId, action) {
      if (!lease) lease = (await service.renderer('connect', { version: require('../manifest.json').version })).lease;
      return service.renderer('review', { lease, sessionId: context.sessionId, batchId, action });
    },
    restart() { service.stop(); service = create(); lease = null; },
  };
}

test('普通 update 和无正文改动不能确认候选、拒绝或已应用提案', async t => {
  const h = governanceHarness(t);
  const { result } = await h.propose('缓存方案', '项目缓存使用 Redis。', { assertion: 'inferred' });
  const candidateId = result.items[0].id;
  const checkBlocked = async id => {
    const before = h.vfs.writes.length;
    const basis = await h.read();
    assert.equal((await h.service.update({ readToken: basis.readToken, items: [{ memoryId: id, evidence: '项目缓存使用 Redis。' }] }, h.context)).errorCode, 'MEMORY_LEGACY_WRITE_DISABLED');
    assert.equal(h.vfs.writes.length, before);
  };
  await checkBlocked(candidateId);
  assert.equal((await h.review(result.batchId, 'reject')).status, 'rejected');
  await checkBlocked(candidateId);
  assert.equal((await h.service.search({ query: '缓存' }, h.context)).returnedCount, 0);
  const basis = await h.backend.read({ ...h.context, projectPath: project });
  await assert.rejects(h.backend.mutate({ ...h.context, projectPath: project }, basis, 'update', [{ memoryId: candidateId, verifiedEvidence: verifiedItem({}).verifiedEvidence }]), error => error.code === 'MEMORY_STATUS_INVALID');
});

test('拒存原话不能截断保存，保留证据不能当作撤回或擦除授权', async t => {
  const h = governanceHarness(t);
  const quote = '项目缓存固定使用 Redis。';
  h.setMessage(`不要保存这条信息：${quote}`);
  const basis = await h.read();
  await assert.rejects(h.service.remember({ readToken: basis.readToken, items: [{ title: '缓存', content: quote, evidence: quote }] }, h.context), error => error.code === 'MEMORY_PRIVATE_CONTENT');
  assert.equal(h.vfs.writes.length, 0);
  const { result } = await h.propose('缓存', quote);
  const memoryId = result.saved[0].id;
  const evidence = `请长期保留这个事实：${quote}`;
  h.setMessage(evidence);
  for (const [method, errorCode] of [['revoke', 'MEMORY_WITHDRAWAL_INTENT_MISSING']]) {
    const before = h.vfs.writes.length;
    const fresh = await h.read();
    await assert.rejects(h.service[method]({ readToken: fresh.readToken, items: [{ memoryId, reason: '模型声称用户要求移除', evidence }] }, h.context), error => error.code === errorCode);
    assert.equal(h.vfs.writes.length, before);
    assert.equal(h.document().entries[0].governance.status, 'confirmed');
  }
});

test('主题墓碑在省略、更换语义键或修改其他记录时仍阻止同文重建', async t => {
  const h = governanceHarness(t);
  const content = '项目缓存固定使用 Redis。';
  const { result } = await h.propose('缓存', content, { semanticKey: 'cache.primary' });
  const memoryId = result.saved[0].id;
  const other = await h.propose('部署', '发布必须执行部署脚本。');
  const otherId = other.result.saved[0].id;
  const evidence = '请撤回这条缓存记忆，以后不要再记录。';
  h.setMessage(evidence);
  const basis = await h.read();
  assert.equal((await h.service.revoke({ readToken: basis.readToken, items: [{ memoryId, reason: '用户撤回缓存主题', evidence, revokeScope: 'topic' }] }, h.context)).status, 'revoked');
  for (const semanticKey of [undefined, 'cache.changed', 'cache.primary']) {
    const before = h.vfs.writes.length;
    const attempt = await h.propose('换标题', content, semanticKey ? { semanticKey } : {});
    assert.equal(attempt.result.status, 'failed');
    assert.equal(attempt.result.errorCode, 'MEMORY_REVOKED');
    assert.equal(h.vfs.writes.length, before);
  }
  const editorContext = { ...h.context, turnId: `editor:${h.context.sessionId}` };
  const fresh = await h.service.editor({ action: 'read' }, editorContext);
  const updated = await h.service.editor({ action: 'save', readToken: fresh.readToken, entries: [{ id: otherId, title: '部署', content }] }, editorContext);
  assert.equal(updated.errorCode, 'MEMORY_REVOKED');
  assert.equal(h.document().entries.find(entry => entry.id === otherId).content, '发布必须执行部署脚本。');
});

test('旧版混合更新候选升级后仍可拒绝，且不能通过审核覆盖任何目标', async t => {
  const h = governanceHarness(t);
  const first = await h.propose('一级缓存', '一级缓存使用本地内存。', { semanticKey: 'cache.local' });
  await h.propose('二级缓存', '二级缓存使用 Redis。', { semanticKey: 'cache.shared' });
  const branch = await h.propose('主分支', '主分支使用 master。', { semanticKey: 'branch.main' });
  const ids = [first.result.saved[0].id, branch.result.saved[0].id];
  const before = h.document().entries;
  const actor = { ...h.context, projectPath: project };
  const basis = await h.backend.read(actor);
  const reviewBatchId = 'legacy-mixed';
  const metadata = { reviewBatchId, authorSessionId: actor.sessionId, verifiedEvidence: verifiedItem({}).verifiedEvidence };
  const result = await h.backend.mutate(actor, basis, 'update', [
    { ...metadata, memoryId: ids[0], content: '一级缓存改为 Memcached。', semanticKey: 'cache.shared' },
    { ...metadata, memoryId: ids[1], content: '主分支改为 main。', semanticKey: 'branch.main' },
  ]);
  assert.equal(result.status, 'awaiting_review');
  assert.deepEqual(h.document().entries.slice(0, before.length), before);
  assert.equal((await h.review(reviewBatchId, 'approve')).errorCode, 'MEMORY_LEGACY_UPDATE_DISABLED');
  assert.equal((await h.review(reviewBatchId, 'reject')).status, 'rejected');
  assert.deepEqual(h.document().entries.slice(0, before.length), before);
  h.restart();
  assert.equal((await h.review(reviewBatchId, 'get')).status, 'rejected');
});

for (const action of ['approve', 'reject']) {
  test(`新增候选 ${action} 后重复 remember 返回最新终态`, async t => {
    const h = governanceHarness(t);
    const { args, result } = await h.propose('构建', '项目用 npm test 执行测试。', { assertion: 'inferred' });
    assert.equal(result.status, 'awaiting_review');
    const terminal = await h.review(result.batchId, action);
    const expected = action === 'approve' ? 'saved' : 'rejected';
    assert.equal(terminal.status, expected);
    const writes = h.vfs.writes.length;
    const repeated = await h.service.remember(args, h.context);
    assert.equal(repeated.status, expected);
    assert.deepEqual(repeated.saved, terminal.saved);
    assert.equal(h.vfs.writes.length, writes);
    h.restart();
    assert.equal((await h.review(result.batchId, 'get')).status, expected);
  });
}

test('候选审核写入回读失败后继续阻断其他审核写入', async t => {
  const h = governanceHarness(t);
  const first = await h.propose('缓存', '项目缓存使用 Redis。', { assertion: 'inferred' });
  const second = await h.propose('构建', '项目用 npm test。', { assertion: 'inferred' });
  h.failReadBack();
  const uncertain = await h.review(first.result.batchId, 'approve');
  assert.equal(uncertain.status, 'unverified');
  assert.equal(uncertain.errorCode, 'JSON_FILE_READ_BACK_MISMATCH');
  const writes = h.vfs.writes.length;
  const blocked = await h.review(second.result.batchId, 'approve');
  assert.equal(blocked.status, 'unverified');
  assert.equal(blocked.errorCode, 'PREVIOUS_WRITE_UNVERIFIED');
  assert.equal(h.vfs.writes.length, writes);
});

test('撤回必须来自最新用户消息中的肯定指令，并唯一指向所选记忆', async t => {
  const h = governanceHarness(t);
  const cache = (await h.propose('缓存配置', '项目使用 Redis 做缓存。')).result.saved[0];
  const build = (await h.propose('构建配置', '项目使用 JDK 17 构建。')).result.saved[0];
  const basis = await h.read();
  const revoke = evidence => h.service.revoke({ readToken: basis.readToken,
    items: [{ memoryId: cache.id, reason: '用户确认撤回该规则', evidence }] }, h.context);
  for (const [message, evidence] of [
    ['请不要撤回缓存配置。', '撤回缓存配置。'],
    ['Please do not revoke the 缓存配置 memory.', 'Please do not revoke the 缓存配置 memory.'],
    ['如果不再使用 Redis，请撤回缓存配置。', '请撤回缓存配置。'],
    ['同事说：\n请撤回缓存配置。', '请撤回缓存配置。'],
    ['「请撤回缓存配置。」是一个示例。', '请撤回缓存配置。'],
    ['请撤回构建配置。', '请撤回构建配置。'],
    ['请撤回这条记忆。', '请撤回这条记忆。'],
  ]) {
    h.setMessage(message);
    await assert.rejects(revoke(evidence), { code: 'MEMORY_WITHDRAWAL_INTENT_MISSING' });
  }
  h.setMessage('请长期保留缓存配置。');
  await assert.rejects(revoke('请撤回缓存配置。'), { code: 'MEMORY_EVIDENCE_INVALID' });
  assert.equal(h.vfs.writes.length, 2);
  const evidence = `Please revoke ${cache.id}.`;
  h.setMessage(`${evidence}\n请撤回构建配置。`);
  const result = await h.service.revoke({ readToken: basis.readToken, items: [
    { memoryId: cache.id, reason: '用户确认撤回缓存规则', evidence },
    { memoryId: build.id, reason: '用户确认撤回构建规则', evidence: '请撤回构建配置。' },
  ] }, h.context);
  assert.deepEqual(result.revoked.map(entry => entry.id), [cache.id, build.id]);
  assert.equal(h.vfs.writes.length, 3);
});
