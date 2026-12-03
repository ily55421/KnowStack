'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { createPowerContextBackend, directoryIdentity, safeUrl } = require('../powercontext-backend.js');
const { createService } = require('../memory-service.js');
const { createServiceIds } = require('../service-ids.js');
const manifest = require('../manifest.json');
const hash = value => createHash('sha256').update(value).digest('hex');
const response = (data, status = 200, headers = {}) => ({ status, bodyText: JSON.stringify(data), headers });
const lesson = { title: '项目约束', content: '只保存已验证的长期项目结论。' };
const other = { title: '构建约定', content: '使用项目指定的构建工具。' };

function server() {
  const calls = [], scopes = new Map([['a', new Map()], ['b', new Map()], ['c', new Map()]]);
  // bindings: externalId → scopeId；dirScopes: 预置的目录 → scopeId（由 idOf 换成 externalId）。
  const bindings = new Map(), dirScopes = new Map();
  const creations = new Map();
  let counter = 0, scopeCounter = 0;
  const bind = (root, scope) => dirScopes.set(root, scope);
  bind('D:/Alpha', 'a'); bind('D:/Beta', 'b');
  const artifact = value => ({ family: 'atomic-memory', artifact_id: value.id, revision: value.revision });
  const record = value => ({ artifact: artifact(value), kind: value.kind, text: value.content,
    state: value.state, state_version: value.stateVersion, merged_into_id: null });
  const scopeDescriptor = (scopeId, body) => ({ scope_id: scopeId, title: body?.title || `Scope ${scopeId}`,
    summary: body?.summary || '测试 Scope', parent_scope_id: null, context_references: [],
    external_references: body?.external_references || [], version: 1 });
  const add = (scope, item = lesson) => {
    const value = { id: `art-${++counter}`, revision: 1, title: item.title, content: item.content,
      kind: 'decision', state: 'active', stateVersion: 0 };
    if (!scopes.has(scope)) scopes.set(scope, new Map());
    scopes.get(scope).set(value.id, value); return value;
  };
  const api = { calls, scopes, bindings, dirScopes, creations, bind, add, hook: null, lose: false,
    loseCreateOnce: false, loseBindOnce: false, mismatch: false, conflict: false, listHook: null,
    createCalls: 0, bindingCalls: 0, idOf: null };
  api.ensure = async () => {
    for (const [dir, scope] of dirScopes) {
      if (!api.idOf) continue;
      const id = await api.idOf(dir);
      // 以 dirScopes 为准：测试用它模拟“换绑/清绑”。
      bindings.set(id, scope);
    }
  };
  api.scopeFor = async root => { await api.ensure(); return api.idOf ? bindings.get(await api.idOf(root)) : undefined; };
  api.unbind = async root => {
    const id = api.idOf ? await api.idOf(root) : null;
    dirScopes.delete(root);
    if (id) bindings.delete(id);
  };
  api.fetch = async input => {
    const url = new URL(input.url), body = input.body ? JSON.parse(input.body) : null;
    calls.push({ ...input, route: url.pathname, data: body });
    const injected = await api.hook?.(input, body);
    if (injected) return injected;
    if (url.pathname.endsWith('/resolve')) {
      assert.equal(body.allow_default, false); assert.equal(body.explicit_scope_id, undefined);
      assert.equal(body.binding_keys[0].integration, 'pi-desktop'); assert.equal(body.binding_keys[0].kind, 'workspace');
      await api.ensure();
      const scope = bindings.get(body.binding_keys[0].external_id);
      return scope ? response({ scope_id: scope }) : response({ error: { code: 'scope_not_found', message: 'SECRET' } }, 404);
    }
    if (url.pathname === '/v1/scopes' && input.method === 'POST') {
      assert.equal(typeof body.title, 'string'); assert.equal(typeof body.summary, 'string');
      assert.equal(typeof body.idempotency_key, 'string'); assert.ok(Array.isArray(body.external_references));
      // 受限 provisioning 契约：必须同时声明插件与目录摘要引用。
      assert.ok(body.external_references.some(ref => ref.kind === 'powercontext.plugin'));
      assert.ok(body.external_references.some(ref => ref.kind === 'powercontext.workspace' && /^[0-9a-f]{32}$/.test(ref.value)));
      api.createCalls++;
      const digest = JSON.stringify(body), previous = creations.get(body.idempotency_key);
      if (previous) return previous.digest === digest ? response(previous.descriptor) : response({}, 409);
      const scopeId = `created-${++scopeCounter}`, descriptor = scopeDescriptor(scopeId, body);
      creations.set(body.idempotency_key, { digest, descriptor }); scopes.set(scopeId, new Map());
      if (api.loseCreateOnce) { api.loseCreateOnce = false; throw new Error('SECRET create response lost'); }
      return response(descriptor, 201);
    }
    if (url.pathname === '/v1/scope-bindings' && input.method === 'PUT') {
      assert.deepEqual(Object.keys(body).sort(), ['key', 'scope_id']);
      assert.equal(typeof body.key.external_id, 'string'); assert.ok(scopes.has(body.scope_id)); api.bindingCalls++;
      const current = bindings.get(body.key.external_id);
      if (current && current !== body.scope_id) return response({}, 409);
      bindings.set(body.key.external_id, body.scope_id);
      if (api.loseBindOnce) { api.loseBindOnce = false; throw new Error('SECRET binding response lost'); }
      return response({ key: body.key, scope_id: body.scope_id });
    }
    if (url.pathname.endsWith('/list')) {
      if (api.listHook) return api.listHook(body);
      const values = [...scopes.get(body.scope_id).values()].filter(value => value.state === 'active');
      const start = Number(body.cursor ?? 0), page = values.slice(start, start + body.limit);
      return response({ items: page.map(record), next_cursor: values.length > start + body.limit ? String(start + body.limit) : null });
    }
    if (url.pathname.endsWith('/remember')) {
      const value = add(body.scope_id, { title: body.description.normalize('NFC'), content: body.text.normalize('NFC') });
      if (api.lose) throw new Error('SECRET lost response');
      return response({ changed: true, records: [record(value)] });
    }
    if (url.pathname.endsWith('/lifecycle')) {
      const value = scopes.get(body.scope_id).get(body.target.artifact.artifact_id);
      if (api.conflict || value.revision !== body.target.artifact.revision || value.stateVersion !== body.target.state_version) return response({}, 409);
      value.state = body.state; value.stateVersion++;
      return response({ changed: true, records: [record(value)] });
    }
    const match = /^\/v1\/scopes\/([^/]+)\/artifacts\/atomic-memory\/([^/]+)$/.exec(url.pathname);
    assert.ok(match, `未预期路由 ${url.pathname}`);
    const scope = decodeURIComponent(match[1]), value = scopes.get(scope).get(decodeURIComponent(match[2]));
    if (!value) return response({}, 404);
    if (input.method === 'PUT') {
      if (api.conflict || input.headers['If-Match'] !== `"server-etag-${value.revision}"`) return response({}, 412);
      value.title = body.content.description.normalize('NFC'); value.content = body.content.text.normalize('NFC'); value.revision++;
      if (api.lose) throw new Error('SECRET lost response');
    }
    return response({ scope_id: scope, ...artifact(value), content: { kind: value.kind, text: api.mismatch ? '错误回读' : value.content, description: value.title } }, 200,
      { ETag: `"server-etag-${value.revision}"` });
  };
  api.writes = () => calls.filter(call => call.method === 'PUT' && call.route !== '/v1/scope-bindings' || /\/(remember|lifecycle)$/.test(call.route));
  return api;
}
function memoryFs(initial = {}) {
  const files = new Map(Object.entries(initial));
  return { files,
    readText: async file => {
      if (!files.has(file)) { const error = new Error('missing'); error.code = 'ENOENT'; throw error; }
      return files.get(file);
    },
    writeText: async (file, body) => { files.set(file, body); } };
}
function rig(t, options = {}) {
  const { token = null, ...configOptions } = options;
  const http = server(), config = { storageBackend: 'powercontext', autoSave: true, autoDelete: false, ...configOptions };
  const state = { token };
  const fs = memoryFs();
  const identity = createServiceIds(fs);
  http.idOf = dir => identity.idFor(directoryIdentity(dir));
  const owners = {
    a: { sessionId: 'a', projectPath: 'D:/Alpha', projectDirectory: 'D:/Alpha', projectRoot: 'D:/Alpha', projectGroupId: 'ga', projectGroupName: '甲项目' },
    a2: { sessionId: 'a2', projectPath: 'D:/Alpha', projectDirectory: 'D:/Alpha', projectRoot: 'D:/Alpha', projectGroupId: 'ga', projectGroupName: '甲项目' },
    c: { sessionId: 'c', projectPath: 'D:/Library', projectDirectory: 'D:/Library', projectRoot: 'D:/Alpha', projectGroupId: 'ga', projectGroupName: '甲项目' },
    b: { sessionId: 'b', projectPath: 'D:/Beta', projectDirectory: 'D:/Beta', projectRoot: 'D:/Beta', projectGroupId: 'gb', projectGroupName: '乙项目' },
  };
  const backend = createPowerContextBackend({ getSettings: async () => ({ ...config }), fetch: http.fetch,
    getToken: () => state.token, identity });
  const service = createService({ getSession: async ({ sessionId }) => ({ ...owners[sessionId] }),
    getSettings: async () => ({ ...config }), setSettings: async patch => Object.assign(config, patch), powerContext: backend });
  t.after(() => service.stop());
  const context = (id = 'a') => ({ sessionId: id, turnId: 'turn1' });
  const read = (id = 'a') => service.read({}, context(id));
  const remember = (basis, items = [lesson], id = 'a') => service.remember({ readToken: basis.readToken, items }, context(id));
  return { http, config, state, owners, backend, service, context, read, remember };
}

test('只允许无凭据的本机 HTTP 地址', () => {
  for (const value of ['https://example.com', 'http://127.0.0.1@evil.test', 'http://localhost/a', 'http://localhost/?x=1', 'http://[::1]:18473', 'file:///a']) assert.throws(() => safeUrl(value));
  assert.equal(safeUrl('http://127.0.0.1:18473/'), 'http://127.0.0.1:18473');
});
test('Access 模式：配置令牌后所有请求带 Bearer，未配置则完全不带', async t => {
  const r = rig(t, { token: 'tok_live_123' });
  assert.equal((await r.remember(await r.read())).status, 'saved');
  assert.ok(r.http.calls.length > 0);
  assert.ok(r.http.calls.every(call => call.headers.Authorization === 'Bearer tok_live_123'));

  const anon = rig(t);
  assert.equal((await anon.read()).status, 'read');
  assert.ok(anon.http.calls.length > 0);
  assert.ok(anon.http.calls.every(call => call.headers.Authorization === undefined));
});
test('环境变量 KNOWSTACK_POWERCONTEXT_TOKEN 可作为令牌来源', async t => {
  const prior = process.env.KNOWSTACK_POWERCONTEXT_TOKEN;
  process.env.KNOWSTACK_POWERCONTEXT_TOKEN = 'tok_env_456';
  t.after(() => { if (prior === undefined) delete process.env.KNOWSTACK_POWERCONTEXT_TOKEN; else process.env.KNOWSTACK_POWERCONTEXT_TOKEN = prior; });
  const r = rig(t);
  assert.equal((await r.read()).status, 'read');
  assert.ok(r.http.calls.every(call => call.headers.Authorization === 'Bearer tok_env_456'));
});
test('令牌被拒绝时失败关闭：401 映射为未授权且不自动创建 Scope', async t => {
  const r = rig(t, { token: 'stale' });
  r.http.hook = input => input.url.endsWith('/resolve') ? response({ error: { code: 'unauthenticated' } }, 401) : null;
  const result = await r.read();
  assert.equal(result.status, 'failed'); assert.equal(result.errorCode, 'POWERCONTEXT_UNAUTHORIZED');
  assert.equal(r.http.createCalls, 0); assert.equal(r.http.bindingCalls, 0);
  assert.equal([...r.http.scopes.values()].every(scope => scope.size === 0), true);
});
test('权限不足仍与未授权区分：403 映射为权限拒绝', async t => {
  const r = rig(t, { token: 'tok' });
  r.http.hook = input => input.url.endsWith('/resolve') ? response({ error: { code: 'forbidden' } }, 403) : null;
  assert.equal((await r.read()).errorCode, 'POWERCONTEXT_PERMISSION_DENIED');
});
test('非法令牌（含换行/控制字符）拒绝发送请求', async t => {
  for (const token of ['bad\ntoken', 'bad\rtoken', 'bad token']) {
    const r = rig(t, { token });
    const result = await r.read();
    assert.equal(result.status, 'failed'); assert.equal(result.errorCode, 'POWERCONTEXT_INVALID_TOKEN');
    assert.equal(r.http.calls.length, 0);
  }
});
test('新建 Scope 同时携带插件与目录摘要引用，且与 binding 键一致', async t => {
  const r = rig(t);
  assert.equal((await r.read('c')).status, 'read');
  const create = r.http.calls.find(call => call.route === '/v1/scopes' && call.method === 'POST');
  assert.ok(create, '未发送 Scope 创建请求');
  const projectId = await r.http.idOf(r.owners.c.projectDirectory);
  assert.match(projectId, /^[0-9a-f]{32}$/);
  const refs = create.data.external_references;
  assert.equal(refs.find(ref => ref.kind === 'powercontext.plugin').value, 'local.project-memory-api-probe');
  assert.equal(refs.find(ref => ref.kind === 'powercontext.workspace').value, projectId);
  assert.ok(create.data.idempotency_key.startsWith('knowstack-project-scope-v2:'));
  const bind = r.http.calls.find(call => call.route === '/v1/scope-bindings' && call.method === 'PUT');
  assert.equal(bind.data.key.external_id, projectId);
  assert.equal(bind.data.key.integration, 'pi-desktop'); assert.equal(bind.data.key.kind, 'workspace');
});
test('同一目录的不同写法收敛到同一身份，不同目录仍然不同', async t => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  const dir = path.resolve(process.env.PI_SCRATCH_DIR || '.', 'alias-probe');
  fs.mkdirSync(dir, { recursive: true });
  // 全大写写法（含盘符）经 realpath + 小写归一化后应回到同一身份。
  assert.equal(directoryIdentity(dir.toUpperCase()), directoryIdentity(dir));
  assert.equal(directoryIdentity(`${dir}${path.sep}`), directoryIdentity(dir));
  const otherDir = path.resolve(path.dirname(dir), 'alias-probe-other');
  assert.notEqual(directoryIdentity(otherDir), directoryIdentity(dir));
});
test('每个可信项目目录拥有独立 binding 和 Scope，同组目录不共享记忆', async t => {
  const r = rig(t); const saved = await r.remember(await r.read());
  const library = await r.read('c'); assert.deepEqual(library.entries, []);
  const librarySaved = await r.remember(library, [other], 'c'); assert.equal(librarySaved.status, 'saved');
  assert.equal((await r.read('a')).entries[0].content, lesson.content);
  assert.equal((await r.read('c')).entries[0].content, other.content);
  assert.deepEqual((await r.read('b')).entries, []);
  assert.notEqual(await r.http.scopeFor('D:/Library'), await r.http.scopeFor('D:/Alpha'));
  assert.equal(await r.http.scopeFor('D:/Alpha'), 'a'); assert.equal(await r.http.scopeFor('D:/Beta'), 'b');
  assert.equal(r.http.createCalls, 1); assert.equal(r.http.bindingCalls, 1);
  assert.ok(r.http.calls.every(call => !call.route.includes('default')));
});
test('同一目录并发缺失解析只创建一次，幂等请求可复用', async t => {
  const r = rig(t);
  const results = await Promise.all([r.backend.read(r.owners.c), r.backend.read(r.owners.c)]);
  assert.deepEqual(results.map(result => result.status), ['read', 'read']);
  assert.equal(r.http.createCalls, 1); assert.equal(r.http.bindingCalls, 1);
  assert.equal(r.http.creations.size, 1); assert.equal(await r.http.scopeFor('D:/Library'), 'created-1');
});
test('已有其他目录 binding 时不创建、不覆盖', async t => {
  const r = rig(t); r.http.bind('D:/Library', 'b');
  const result = await r.read('c');
  assert.equal(result.status, 'read'); assert.deepEqual(result.entries, []);
  assert.equal(r.http.createCalls, 0); assert.equal(r.http.bindingCalls, 0); assert.equal(await r.http.scopeFor('D:/Library'), 'b');
});
test('创建响应丢失时使用稳定幂等请求恢复，绑定响应丢失时用解析确认', async t => {
  const r = rig(t); r.http.loseCreateOnce = true;
  assert.equal((await r.read('c')).status, 'read'); assert.equal(r.http.createCalls, 2); assert.equal(r.http.creations.size, 1);
  const r2 = rig(t); r2.http.loseBindOnce = true;
  assert.equal((await r2.read('c')).status, 'read'); assert.equal(r2.http.bindingCalls, 1); assert.equal(await r2.http.scopeFor('D:/Library'), 'created-1');
});
test('会话或目录复核失败时不创建 Scope 或 binding', async t => {
  const r = rig(t), moved = Object.assign(new Error('session moved'), { code: 'PROJECT_MEMBERSHIP_CHANGED' });
  await assert.rejects(r.backend.read(r.owners.c, null, { guard: async () => { throw moved; } }), error => error.code === 'PROJECT_MEMBERSHIP_CHANGED');
  assert.equal(r.http.createCalls, 0); assert.equal(r.http.bindingCalls, 0); assert.equal(await r.http.scopeFor('D:/Library'), undefined);
});
test('旧读取基线遇到已清除 binding 时只报缺失，不自动重建', async t => {
  const r = rig(t), basis = await r.backend.read(r.owners.a);
  await r.http.unbind('D:/Alpha');
  await assert.rejects(r.backend.append(r.owners.a, basis, [{ id: 'candidate', title: lesson.title, content: lesson.content }]),
    error => error.code === 'POWERCONTEXT_SCOPE_NOT_FOUND');
  assert.equal(r.http.createCalls, 0); assert.equal(r.http.bindingCalls, 0);
});
test('Scope 创建权限拒绝或 binding 权限拒绝均失败关闭，不继续读取记忆', async t => {
  const create = rig(t); create.http.hook = input => input.url.endsWith('/v1/scopes') ? response({}, 403) : null;
  assert.equal((await create.read('c')).errorCode, 'POWERCONTEXT_PERMISSION_DENIED');
  assert.equal(create.http.bindingCalls, 0); assert.equal(create.http.calls.some(call => call.route.endsWith('/list')), false);
  const binding = rig(t); binding.http.hook = input => input.url.endsWith('/v1/scope-bindings') && input.method === 'PUT' ? response({}, 403) : null;
  assert.equal((await binding.read('c')).errorCode, 'POWERCONTEXT_PERMISSION_DENIED');
  assert.equal(await binding.http.scopeFor('D:/Library'), undefined); assert.equal(binding.http.calls.some(call => call.route.endsWith('/list')), false);
});
test('后端不可用时失败关闭，不读取原生或 Default Scope', async t => {
  const r = rig(t);
  const service = createService({ getSession: async () => ({ ...r.owners.a }), getSettings: async () => ({ storageBackend: 'powercontext' }) });
  t.after(() => service.stop());
  assert.equal((await service.read({}, r.context())).errorCode, 'POWERCONTEXT_UNAVAILABLE');
});
test('列表分页完整读取并保留历史长标题正文，不截断', async t => {
  const r = rig(t); for (let i = 0; i < 101; i++) r.http.add('a', { title: '历史标题'.repeat(12) + i, content: '长正文'.repeat(120) + i });
  const result = await r.read(); assert.equal(result.entries.length, 101); assert.ok(result.entries[0].content.length > 300);
  assert.equal(r.http.calls.filter(call => call.route.endsWith('/list')).length, 2);
});
test('重复游标或重复 Artifact 拒绝半份记忆', async t => {
  const r = rig(t); const value = r.http.add('a');
  r.http.listHook = () => response({ items: [{ artifact: { family: 'atomic-memory', artifact_id: value.id, revision: 1 }, state: 'active', state_version: 0 }], next_cursor: 'same' });
  assert.equal((await r.read()).errorCode, 'POWERCONTEXT_INVALID_RESPONSE'); assert.equal(r.http.writes().length, 0);
});
test('更新使用读取所得真实 ETag，保留 ID、标题和其他条目', async t => {
  const r = rig(t); r.http.add('a'); r.http.add('a', other); const basis = await r.read(), entry = basis.entries.find(value => value.title === lesson.title);
  const result = await r.service.update({ readToken: basis.readToken, items: [{ memoryId: entry.id, ...lesson, content: '已核实的新约束。', evidence: '用户更新了约束。' }] }, r.context());
  assert.equal(result.status, 'updated'); assert.equal(result.updated[0].id, entry.id);
  const write = r.http.writes()[0]; assert.equal(write.headers['If-Match'], '"server-etag-1"'); assert.equal(write.data.content.description, lesson.title);
  assert.ok((await r.read()).entries.some(value => value.content === other.content));
});
test('服务条件冲突是明确失败，绝不覆盖或自动重放', async t => {
  const r = rig(t); r.http.add('a'); const basis = await r.read(); r.http.conflict = true;
  const result = await r.service.update({ readToken: basis.readToken, items: [{ memoryId: basis.entries[0].id, ...other, evidence: '已核实。' }] }, r.context());
  assert.equal(result.status, 'failed'); assert.equal(result.errorCode, 'POWERCONTEXT_CONFLICT'); assert.equal(r.http.writes().length, 1);
  assert.equal((await r.read()).entries[0].content, lesson.content);
});
test('删除受开关控制并发送精确 lifecycle 修订及 state_version', async t => {
  const r = rig(t); r.http.add('a'); let basis = await r.read();
  const items = [{ memoryId: basis.entries[0].id, reason: '约束明确废弃', evidence: '用户已取消。' }];
  assert.equal((await r.service.delete({ readToken: basis.readToken, items }, r.context())).errorCode, 'AUTO_DELETE_DISABLED');
  r.config.autoDelete = true; basis = await r.read();
  assert.equal((await r.service.delete({ readToken: basis.readToken, items }, r.context())).status, 'deleted');
  const write = r.http.writes()[0]; assert.equal(write.data.target.state_version, 0); assert.equal(write.data.target.artifact.revision, 1);
  assert.equal([...r.http.scopes.get('a').values()][0].state, 'forgotten'); assert.deepEqual((await r.read()).entries, []);
});
test('空 Scope 换绑、项目组变化或服务地址变化均阻止旧基线写入', async t => {
  for (const change of ['scope', 'group', 'server']) {
    const r = rig(t); const basis = await r.read();
    if (change === 'scope') r.http.bind('D:/Alpha', 'b');
    if (change === 'group') r.owners.a.projectGroupId = 'replacement';
    if (change === 'server') r.config.powerContextBaseUrl = 'http://localhost:18473';
    const result = await r.remember(basis).catch(error => ({ status: 'failed', errorCode: error.code }));
    assert.equal(result.status, 'failed'); assert.equal(r.http.writes().length, 0);
  }
});
test('切换后端使旧凭证和人工审批失效，切回也不能恢复', async t => {
  const r = rig(t, { autoSave: false }); const { lease } = await r.service.renderer('connect', { version: manifest.version });
  const basis = await r.read(), held = await r.remember(basis);
  await r.service.renderer('backend', { lease, action: 'set', backend: 'native' });
  await r.service.renderer('backend', { lease, action: 'set', backend: 'powercontext' });
  assert.equal((await r.service.renderer('review', { lease, action: 'approve', sessionId: 'a', batchId: held.batchId })).errorCode, 'BACKEND_CHANGED');
  await assert.rejects(r.remember(basis)); assert.equal(r.http.writes().length, 0);
});
test('响应丢失标为不确定，阻止同目录其他会话继续写入', async t => {
  const r = rig(t); const basis = await r.read(); r.http.lose = true;
  const result = await r.remember(basis); assert.equal(result.status, 'unverified'); assert.ok(!JSON.stringify(result).includes('SECRET'));
  r.http.lose = false;
  const next = await r.remember(await r.read('a2'), [other], 'a2');
  assert.equal(next.status, 'unverified'); assert.equal(next.errorCode, 'PREVIOUS_WRITE_UNVERIFIED'); assert.equal(r.http.writes().length, 1);
});
test('多条写入部分成功后拒绝，整批返回不确定且不回滚', async t => {
  const r = rig(t); let count = 0; r.http.hook = (input) => input.url.endsWith('/remember') && ++count === 2 ? response({}, 422) : null;
  const result = await r.remember(await r.read(), [lesson, other]);
  assert.equal(result.status, 'unverified'); assert.deepEqual(result.saved, []); assert.equal(r.http.scopes.get('a').size, 1);
});
test('写后回读不一致不会声称成功，也不自动补写', async t => {
  const r = rig(t); r.http.hook = input => { if (input.url.endsWith('/remember')) r.http.mismatch = true; };
  const result = await r.remember(await r.read()); assert.equal(result.status, 'unverified'); assert.equal(result.errorCode, 'READ_BACK_MISMATCH'); assert.equal(r.http.writes().length, 1);
});
test('同目录的并发请求串行比较基线，仅一个成功', async t => {
  const r = rig(t); const a = await r.read(), a2 = await r.read('a2');
  const results = await Promise.all([r.remember(a), r.remember(a2, [other], 'a2')]);
  assert.equal(results.filter(value => value.status === 'saved').length, 1); assert.equal(r.http.writes().length, 1);
});
test('提醒定位与手动编辑经过统一主服务，允许人工删除且保留旧条目 ID', async t => {
  const r = rig(t); r.http.add('a'); const basis = await r.read(); const id = basis.entries[0].id;
  const report = await r.service.reportOutdated({ readToken: basis.readToken, items: [{ memoryId: id, reason: '已废弃', evidence: '用户明确取消。' }] }, r.context());
  const { lease } = await r.service.renderer('connect', { version: manifest.version });
  const opened = await r.service.renderer('outdated', { lease, action: 'open', reportId: report.reportId, sessionId: 'a', memoryId: id });
  assert.ok(opened.target.projectKey.startsWith('powercontext:')); assert.equal(r.http.writes().length, 0);
  const { createServiceMemoryAccess } = await import('../renderer/service-memory-access.mjs');
  const access = createServiceMemoryAccess((method, args) => r.service.renderer(method, { ...args, lease }));
  const selected = { sessionId: 'a', projectPath: 'd:/alpha' };
  const current = await access.current(selected), before = await access.read(current.project);
  assert.equal(before.entries[0].id, id);
  const saved = await access.save(before, [], { isCurrent: () => true });
  assert.equal(saved.status, 'saved'); assert.deepEqual(saved.basis.entries, []); assert.equal(r.config.autoDelete, false);
});
test('主服务把 Renderer 校验的当前项目目录带入 binding 身份', async t => {
  const r = rig(t), service = createService({ getSettings: async () => ({ ...r.config }), powerContext: r.backend });
  t.after(() => service.stop());
  const { lease } = await service.renderer('connect', { version: manifest.version });
  const bridge = { channels: { invoke: { sessionGet: 'session', projectGroupList: 'groups' } },
    async invoke(channel) { return { ok: true, data: channel === 'session' ?
      { session: { id: 'c', projectPath: 'D:/Library', source: 'desktop' } } :
      { groups: [{ id: 'ga', primaryPath: 'D:/Alpha', roots: [{ path: 'D:/Alpha' }, { path: 'D:/Library' }], name: '甲项目' }] } }; } };
  const { runNativeJob } = await import('../renderer/native-memory.mjs');
  let settled = false, value, failure;
  Promise.resolve(service.read({}, { sessionId: 'c', turnId: 'session-metadata' })).then(result => { settled = true; value = result; }, error => { settled = true; failure = error; });
  for (let i = 0; i < 100 && !settled; i++) {
    await new Promise(resolve => setImmediate(resolve));
    const job = await service.renderer('next', { lease });
    if (!job) continue;
    const result = await runNativeJob(bridge, job);
    if (job.operation === 'session') assert.equal(result.session.projectDirectory, 'D:/Library');
    assert.deepEqual(await service.renderer('report', { lease, id: job.id, result }), { accepted: true });
  }
  if (failure) throw failure;
  assert.equal(settled, true); assert.equal(value.status, 'read');
  assert.equal(await r.http.scopeFor('D:/Library'), 'created-1');
  assert.notEqual(await r.http.scopeFor('D:/Library'), await r.http.scopeFor('D:/Alpha'));
});
test('可信 Renderer 元数据保留匹配目录原文，并独立于项目组主目录', async () => {
  const { runNativeJob } = await import('../renderer/native-memory.mjs');
  const result = await runNativeJob({ channels: { invoke: { sessionGet: 'session', projectGroupList: 'groups' } },
    async invoke(channel) { return { ok: true, data: channel === 'session' ? { session: { id: 'a', projectPath: 'D:/Library', source: 'desktop' } } :
      { groups: [{ id: 'ga', primaryPath: 'D:/Alpha', roots: [{ path: 'D:/Alpha' }, { path: 'D:/Library' }], name: '甲项目' }] } }; } },
  { operation: 'session', sessionId: 'a', projectMetadata: true, expiresAt: Date.now() + 5000 });
  assert.equal(result.status, 'session'); assert.equal(result.session.projectDirectory, 'D:/Library');
  assert.equal(result.session.projectRoot, 'D:/Alpha'); assert.equal(result.session.projectGroupId, 'ga');
});
test('缺少项目组主目录时仍按匹配目录建立独立身份', async () => {
  const { runNativeJob } = await import('../renderer/native-memory.mjs');
  const result = await runNativeJob({ channels: { invoke: { sessionGet: 'session', projectGroupList: 'groups' } },
    async invoke(channel) { return { ok: true, data: channel === 'session' ? { session: { id: 'a', projectPath: 'D:/Library', source: 'desktop' } } :
      { groups: [{ id: 'ga', roots: [{ path: 'D:/Alpha' }, { path: 'D:/Library' }], name: '甲项目' }] } }; } },
  { operation: 'session', sessionId: 'a', projectMetadata: true, expiresAt: Date.now() + 5000 });
  assert.equal(result.status, 'session'); assert.equal(result.session.projectDirectory, 'D:/Library');
  assert.equal(result.session.projectRoot, 'D:/Library'); assert.equal(result.session.projectGroupId, 'ga');
});

test('health probe reports reachability, classifies denials and caches the answer', async () => {
  const make = (respond, config = { powerContextBaseUrl: 'http://127.0.0.1:18473' }) => {
    let calls = 0;
    const backend = createPowerContextBackend({ getSettings: async () => config,
      fetch: async () => { calls += 1; return respond(); } });
    return { backend, calls: () => calls };
  };
  const ok = make(() => ({ status: 200, bodyText: '{}', headers: {} }));
  assert.deepEqual(await ok.backend.health(), { ok: true, code: null });
  assert.deepEqual(await ok.backend.health(), { ok: true, code: null });
  assert.equal(ok.calls(), 1, '成功的探测必须命中缓存，不能每次都探测');
  const down = make(() => ({ status: 503, bodyText: '{}', headers: {} }));
  assert.deepEqual(await down.backend.health(), { ok: false, code: 'POWERCONTEXT_UNAVAILABLE' });
  const denied = make(() => ({ status: 401, bodyText: '{}', headers: {} }));
  assert.deepEqual(await denied.backend.health(), { ok: false, code: 'POWERCONTEXT_UNAUTHORIZED' });
  const offline = make(() => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); });
  assert.deepEqual(await offline.backend.health(), { ok: false, code: 'POWERCONTEXT_UNAVAILABLE' });
  const blocked = make(() => { throw Object.assign(new Error('denied'), { code: 'NET_DOMAIN_NOT_ALLOWED' }); });
  assert.deepEqual(await blocked.backend.health(), { ok: false, code: 'POWERCONTEXT_PERMISSION_DENIED' });
});

test('health tolerates slow host IPC and deduplicates concurrent probes', async () => {
  let calls = 0, requestedTimeout;
  const backend = createPowerContextBackend({ getSettings: async () => ({ powerContextBaseUrl: 'http://127.0.0.1:18473' }),
    fetch: async input => {
      calls += 1; requestedTimeout = input.timeoutMs;
      await new Promise(resolve => setTimeout(resolve, 750));
      return { status: 200, bodyText: '{}', headers: {} };
    } });
  const [first, second] = await Promise.all([backend.health({ force: true }), backend.health({ force: true })]);
  assert.deepEqual(first, { ok: true, code: null });
  assert.deepEqual(second, { ok: true, code: null });
  assert.equal(calls, 1, '并发探测必须合并为一次请求');
  assert.equal(requestedTimeout, 3000, '宿主 IPC 探测预算必须大于旧的 500ms');
});
