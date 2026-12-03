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

test('写入只落在当前项目自己的 memory.json', async () => {
  const vfs = createFs();
  const backend = createJsonFileBackend(vfs);
  const basis = await backend.read(owner);
  const saved = await backend.append(owner, basis, [
    { id: 'c1', title: '构建命令', content: '用 npm test 跑单元测试。' },
  ]);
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
  await backend.append(owner, first, [{ id: 'c1', title: '构建命令', content: '用 npm test 跑单元测试。' }]);
  const second = await backend.read(owner);
  const again = await backend.append(owner, second, [{ id: 'c2', title: '构建命令', content: '另一个说法。' }]);
  assert.equal(again.saved.length, 0, '同标题不应再新增');
  const reread = await backend.read(owner);
  assert.equal(reread.entries.length, 1);
  assert.equal(reread.entries[0].content, '用 npm test 跑单元测试。');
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
    () => backend.append(owner, basis, [{ id: 'c1', title: '构建命令', content: '内容' }]),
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
    { id: 'c1', title: '构建命令', content: '用 npm test。' },
    { id: 'c2', title: '部署入口', content: '走 deploy.ps1。' },
  ]);
  const ids = saved.saved.map(entry => entry.id);
  assert.equal(ids.length, 2);
  const afterAppend = await backend.read(owner);
  const updated = await backend.mutate(owner, afterAppend, 'update', [
    { memoryId: ids[0], title: '构建命令', content: '用 npm run test。' },
  ]);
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

test('两个不同项目各写自己的文件，互不影响', async () => {
  const vfs = createFs();
  const backend = createJsonFileBackend(vfs);
  const alpha = { projectPath: 'E:\\work\\alpha', sessionId: 'a', turnId: 't' };
  const beta = { projectPath: 'E:\\work\\beta', sessionId: 'b', turnId: 't' };
  const alphaBasis = await backend.read(alpha);
  const betaBasis = await backend.read(beta);
  await backend.append(alpha, alphaBasis, [{ id: 'x', title: '甲项目事实', content: '只属于 alpha。' }]);
  await backend.append(beta, betaBasis, [{ id: 'y', title: '乙项目事实', content: '只属于 beta。' }]);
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
  const basis = await backend.read({ projectPath });
  await backend.append({ projectPath }, basis, [{ id: 'c1', title: '冒烟', content: '写入项目目录。' }]);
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
  let simulateReadBackFailure = false, failNextRead = false;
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
  let clock = Date.now();
  const config = { storageBackend: 'json-file', autoSave: true, autoDelete: true };
  const service = createService({
    getSession: async ({ sessionId }) => ({ sessionId, projectPath: sessionId === 'other' ? otherPath : projectPath, source: 'created' }),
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
  const edited = await service.update({ readToken: result.readToken, items: [{
    memoryId: unrelated.id, title: unrelated.title, content: '周五下午暂停发布。', evidence: '测试中的用户证据',
  }] }, context());
  assert.equal(edited.status, 'updated');
  assert.equal(edited.updated[0].id, unrelated.id);
  let document = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.equal(document.entries.length, 3);
  assert.deepEqual(document.entries.find(item => item.id === hidden.id), hidden);
  const fresh = await service.search({ query: '构建缓存', limit: 1 }, context());
  const deleted = await service.delete({ readToken: fresh.readToken, items: [{
    memoryId: hidden.id, reason: '约定已废弃', evidence: '测试中的用户明确说明',
  }] }, context());
  assert.equal(deleted.status, 'deleted', '删除 ID 也按完整快照校验');
  document = JSON.parse(fs.readFileSync(target, 'utf8'));
  assert.deepEqual(document.entries.map(item => item.id), [relevant.id, unrelated.id]);
  const miss = await service.search({ query: '不存在的专用概念' }, context());
  assert.equal(miss.returnedCount, 0);
  assert.equal(miss.totalEntries, 2);
  const next = { title: '长期测试规则', content: '此规则用于验证零命中令牌仍可新增。' };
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
  document.entries.push({ id: 'external', title: '外部新增', content: '保留其他窗口写入。' });
  fs.writeFileSync(target, JSON.stringify(document), 'utf8');
  const beforeConflict = writes.length;
  const conflict = await service.remember({ readToken: stale.readToken, items: [{ title: '新候选', content: '不得覆盖外部写入。' }] }, context());
  assert.equal(conflict.status, 'failed');
  assert.equal(conflict.errorCode, 'JSON_FILE_CONFLICT');
  assert.equal(writes.length, beforeConflict);
  const expiring = await service.search({ query: '缓存' }, context());
  clock += 300001;
  await assert.rejects(() => service.remember({ readToken: expiring.readToken, items: [{ title: '过期令牌候选', content: '必须使用尚未提交过的内容测试凭证期限。' }] }, context()), /Read current/);
  const uncertainBasis = await service.search({ query: '缓存' }, context());
  simulateReadBackFailure = true;
  const uncertain = await service.remember({ readToken: uncertainBasis.readToken, items: [{ title: '不确定写入', content: '模拟写后回读失败。' }] }, context());
  assert.equal(uncertain.status, 'unverified');
  assert.equal(uncertain.errorCode, 'JSON_FILE_READ_BACK_MISMATCH');
  const blockedBasis = await service.search({ query: '缓存' }, context());
  const beforeBlocked = writes.length;
  const blocked = await service.remember({ readToken: blockedBasis.readToken, items: [{ title: '不得重放', content: '结果未确认时禁止继续写入。' }] }, context());
  assert.equal(blocked.status, 'unverified');
  assert.equal(blocked.errorCode, 'PREVIOUS_WRITE_UNVERIFIED');
  assert.equal(writes.length, beforeBlocked);
  assert.ok(writes.every(file => path.normalize(file) === target));
});
