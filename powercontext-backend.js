'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const { pathKey } = require('./project-settings.js');
const DEFAULT_URL = 'http://127.0.0.1:18473';
// Access 模式开启后必须携带 Bearer；令牌只从环境变量或显式注入读取，不落到插件设置明文。
const TOKEN_ENV = 'KNOWSTACK_POWERCONTEXT_TOKEN';
const MAX_ENTRIES = 2000;
const fail = code => Object.assign(new Error(code), { code });
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const text = value => typeof value === 'string' ? value.trim() : '';
const PLUGIN_REFERENCE_VALUE = 'local.project-memory-api-probe';
const WORKSPACE_REFERENCE_KIND = 'powercontext.workspace';
const usableToken = value => typeof value === 'string' && /^[\x21-\x7e]{1,4096}$/.test(value);
const canonical = value => value.normalize('NFC').trim();
const sameContent = (entry, item) => entry && canonical(entry.title) === canonical(item.title) && canonical(entry.content) === canonical(item.content);

function safeUrl(value) {
  let url;
  try { url = new URL(text(value) || DEFAULT_URL); } catch { throw fail('POWERCONTEXT_INVALID_URL'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname.toLowerCase()) ||
      url.username || url.password || url.search || url.hash || url.pathname !== '/') throw fail('POWERCONTEXT_INVALID_URL');
  return url.origin;
}
// 目录身份：先解析真实路径（合并 junction/subst/符号链接），再在大小写不敏感的文件系统上统一小写。
// 同一物理目录的不同写法因此收敛到同一个身份，避免记忆被拆成多份。
function directoryIdentity(directory) {
  const resolved = path.resolve(text(directory));
  let canonicalPath = resolved;
  try { canonicalPath = fs.realpathSync.native(resolved); } catch { /* 目录不存在时保留 resolve 结果 */ }
  return process.platform === 'win32' || process.platform === 'darwin' ? canonicalPath.toLowerCase() : canonicalPath;
}
function projectIdentity(owner) {
  const directory = text(owner?.projectDirectory) || text(owner?.projectPath);
  if (!directory || !text(owner?.projectGroupId) || !pathKey(owner?.projectPath)) throw fail('POWERCONTEXT_PROJECT_REQUIRED');
  return directoryIdentity(directory);
}
function artifactReference(value) {
  const artifact = value?.artifact ?? value;
  if (artifact?.family !== 'atomic-memory' || typeof artifact.artifact_id !== 'string' || !/^[\x21-\x7e]{1,128}$/.test(artifact.artifact_id) ||
      !Number.isSafeInteger(artifact.revision) || artifact.revision < 1) throw fail('POWERCONTEXT_INVALID_RESPONSE');
  return { family: 'atomic-memory', artifact_id: artifact.artifact_id, revision: artifact.revision };
}
function responseError(status) {
  if (status === 401) return 'POWERCONTEXT_UNAUTHORIZED';
  if (status === 403) return 'POWERCONTEXT_PERMISSION_DENIED';
  if (status === 404) return 'POWERCONTEXT_SCOPE_NOT_FOUND';
  if (status === 409 || status === 412) return 'POWERCONTEXT_CONFLICT';
  if (status === 422 || status === 400 || status === 428) return 'POWERCONTEXT_INVALID_REQUEST';
  return status >= 500 ? 'POWERCONTEXT_UNAVAILABLE' : 'POWERCONTEXT_REQUEST_FAILED';
}
function createPowerContextBackend({ getSettings, fetch, getToken, identity }) {
  if (typeof fetch !== 'function') throw new TypeError('PowerContext fetch is required');
  async function tokenOf(settings) {
    let candidate = typeof getToken === 'function' ? await getToken() : undefined;
    if (!text(candidate)) candidate = process.env?.[TOKEN_ENV];
    if (!text(candidate)) candidate = settings?.powerContextToken;
    const value = text(candidate);
    if (!value) return null;
    // 头部注入防护：拒绝换行/控制字符，避免伪造请求头。
    if (!usableToken(value)) throw fail('POWERCONTEXT_INVALID_TOKEN');
    return value;
  }
  const config = async () => {
    const settings = await getSettings();
    return { baseUrl: safeUrl(settings?.powerContextBaseUrl), token: await tokenOf(settings), deadline: Date.now() + 60000 };
  };
  const provisioning = new Map();
  // 目录身份来自 .knowstack/service-ids.json；缺失或非法即失败关闭。
  // 主根目录（session 目录 == 项目主目录）允许继承文件里的工作区 id，
  // 因此目录连同该文件被搬走/复制后仍绑定同一份记忆；次级根目录只用路径分键，保持隔离。
  async function identityOf(owner) {
    if (!identity || typeof identity.idFor !== 'function') throw fail('POWERCONTEXT_IDENTITY_UNAVAILABLE');
    const root = projectIdentity(owner);
    const followDirectory = pathKey(owner?.projectRoot) === pathKey(owner?.projectDirectory ?? owner?.projectPath);
    const id = text(await identity.idFor(root, { followDirectory }));
    if (!/^[0-9a-f]{32}$/.test(id)) throw fail('POWERCONTEXT_IDENTITY_INVALID');
    return id;
  }
  async function request(config, method, route, body, headers = {}, writing = false) {
    const remaining = Math.min(10000, config.deadline - Date.now());
    if (remaining <= 0) throw fail('POWERCONTEXT_TIMEOUT');
    const input = { url: `${config.baseUrl}${route}`, method, timeoutMs: 10000,
      headers: { Accept: 'application/json', ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}), ...headers } };
    if (body !== undefined) { input.body = JSON.stringify(body); input.headers['Content-Type'] = 'application/json'; }
    let result, timer;
    try {
      result = await Promise.race([Promise.resolve().then(() => fetch(input)), new Promise((_, reject) => {
        timer = setTimeout(() => reject(fail('POWERCONTEXT_TIMEOUT')), remaining);
      })]);
    } catch (error) {
      const denied = ['PERMISSION_DENIED', 'NET_DOMAIN_NOT_ALLOWED', 'PERMISSION_NOT_GRANTED'].includes(error?.code);
      throw Object.assign(fail(denied ? 'POWERCONTEXT_PERMISSION_DENIED' : error?.code === 'POWERCONTEXT_TIMEOUT' ? error.code : 'POWERCONTEXT_UNAVAILABLE'), { powerContextAttempted: writing && !denied });
    } finally { clearTimeout(timer); }
    const status = Number(result?.status);
    const uncertain = writing && !(status >= 400 && status < 500);
    const invalid = () => Object.assign(fail('POWERCONTEXT_INVALID_RESPONSE'), { powerContextAttempted: uncertain });
    if (!Number.isInteger(status)) throw invalid();
    if (status < 200 || status >= 300) throw Object.assign(fail(responseError(status)), { powerContextAttempted: uncertain });
    if (typeof result.bodyText !== 'string' || Buffer.byteLength(result.bodyText, 'utf8') > 1024 * 1024) throw invalid();
    let data;
    try { data = JSON.parse(result.bodyText); } catch { throw invalid(); }
    const etag = Object.entries(result.headers ?? {}).find(([key]) => key.toLowerCase() === 'etag')?.[1];
    return { data, etag: typeof etag === 'string' ? etag : null };
  }
  // 自动模式的路由探测：只看「服务是否可达且可用」，不读取任何记忆内容。
  // 宿主 pi.net.fetch 有 IPC/权限网关开销，500ms 会把正常服务误判为不可达；这里给 3 秒。
  const HEALTH_OK_MS = 30000, HEALTH_FAIL_MS = 5000, HEALTH_TIMEOUT_MS = 3000;
  const healthCache = new Map();
  const healthInFlight = new Map();
  const healthCode = error => (/^[A-Z_]{1,64}$/.test(error?.code) && error.code.startsWith('POWERCONTEXT_') ? error.code : 'POWERCONTEXT_UNAVAILABLE');
  async function probeHealth({ force = false } = {}) {
    let cfg;
    try { cfg = await config(); }
    catch (error) { return { ok: false, code: healthCode(error) }; }
    const cached = healthCache.get(cfg.baseUrl);
    const ttl = cached?.ok ? HEALTH_OK_MS : HEALTH_FAIL_MS;
    // force 供后台心跳使用：绕过缓存，保证定时检测真的发一次请求。
    if (!force && cached && Date.now() - cached.at < ttl) return { ok: cached.ok, code: cached.code };
    let entry, timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => fetch({ url: `${cfg.baseUrl}/health/ready`, method: 'GET', timeoutMs: HEALTH_TIMEOUT_MS,
          headers: { Accept: 'application/json', ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}) } })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(fail('POWERCONTEXT_TIMEOUT')), HEALTH_TIMEOUT_MS); }),
      ]);
      const status = Number(result?.status);
      entry = Number.isInteger(status) && status >= 200 && status < 300
        ? { ok: true, code: null }
        : { ok: false, code: Number.isInteger(status) ? responseError(status) : 'POWERCONTEXT_INVALID_RESPONSE' };
    } catch (error) {
      const denied = ['PERMISSION_DENIED', 'NET_DOMAIN_NOT_ALLOWED', 'PERMISSION_NOT_GRANTED'].includes(error?.code);
      entry = { ok: false, code: denied ? 'POWERCONTEXT_PERMISSION_DENIED' : healthCode(error) };
    } finally { clearTimeout(timer); }
    entry.at = Date.now();
    healthCache.set(cfg.baseUrl, entry);
    return { ok: entry.ok, code: entry.code };
  }
  async function health(options = {}) {
    let cfg;
    try { cfg = await config(); }
    catch (error) { return { ok: false, code: healthCode(error) }; }
    // 设置页轮询与后台心跳可能同时到达；同一地址只允许一个探测在途，避免叠加宿主 IPC 延迟。
    const pending = healthInFlight.get(cfg.baseUrl);
    if (pending) return pending;
    const next = probeHealth(options).finally(() => healthInFlight.delete(cfg.baseUrl));
    healthInFlight.set(cfg.baseUrl, next);
    return next;
  }
  async function resolveScope(owner, current = null, guard, allowProvision = true) {
    const cfg = current ?? await config();
    const root = projectIdentity(owner);
    const externalId = await identityOf(owner);
    const bindingKey = { integration: 'pi-desktop', kind: 'workspace', external_id: externalId };
    const resolve = async () => request(cfg, 'POST', '/v1/scope-bindings/resolve', { allow_default: false, binding_keys: [bindingKey] });
    const scopeIdOf = result => {
      const scopeId = text(result.data?.scope_id);
      if (!scopeId) throw fail('POWERCONTEXT_INVALID_RESPONSE');
      return scopeId;
    };
    const bindingMatches = result => result?.key?.integration === bindingKey.integration &&
      result?.key?.kind === bindingKey.kind && result?.key?.external_id === bindingKey.external_id &&
      text(result?.scope_id) !== '';
    const provisionKey = `${cfg.baseUrl}\0${root}`;
    const provision = async () => {
      const projectId = bindingKey.external_id;
      const createBody = {
        title: `KnowStack · ${path.basename(root) || '项目'}`.slice(0, 256),
        summary: 'KnowStack 项目目录的独立 PowerContext 记忆 Scope。',
        // 受限 provisioning 要求：插件引用 + 目录身份引用；该值必须与 binding external_id 一致。
        external_references: [
          { kind: 'powercontext.plugin', value: PLUGIN_REFERENCE_VALUE },
          { kind: WORKSPACE_REFERENCE_KIND, value: projectId },
        ],
        idempotency_key: `knowstack-project-scope-v2:${projectId}`,
      };
      let created;
      try {
        await guard?.();
        created = await request(cfg, 'POST', '/v1/scopes', createBody, {}, true);
      } catch (error) {
        if (!error?.powerContextAttempted) throw error;
        // Scope creation is safe to retry because both the body and idempotency key are stable.
        try {
          await guard?.();
          created = await request(cfg, 'POST', '/v1/scopes', createBody, {}, true);
        } catch (retryError) {
          try {
            return scopeIdOf(await resolve());
          } catch (resolved) {
            if (resolved?.code !== 'POWERCONTEXT_SCOPE_NOT_FOUND') throw resolved;
          }
          retryError.powerContextAttempted = true;
          throw retryError;
        }
      }
      const scopeId = scopeIdOf(created);
      let existingId;
      try {
        existingId = scopeIdOf(await resolve());
      } catch (error) {
        if (error?.code !== 'POWERCONTEXT_SCOPE_NOT_FOUND') throw error;
      }
      if (existingId) {
        if (existingId !== scopeId) throw fail('POWERCONTEXT_BINDING_CONFLICT');
        return scopeId;
      }
      let bound;
      try {
        await guard?.();
        bound = await request(cfg, 'PUT', '/v1/scope-bindings', { key: bindingKey, scope_id: scopeId }, {}, true);
        if (!bindingMatches(bound.data) || text(bound.data.scope_id) !== scopeId) {
          throw Object.assign(fail('POWERCONTEXT_INVALID_RESPONSE'), { powerContextAttempted: true });
        }
      } catch (error) {
        // A lost/malformed 2xx response may still have committed the binding.
        try {
          const verified = scopeIdOf(await resolve());
          if (verified === scopeId) return scopeId;
          throw fail('POWERCONTEXT_BINDING_CONFLICT');
        } catch (verifiedError) {
          if (verifiedError?.code !== 'POWERCONTEXT_SCOPE_NOT_FOUND') throw verifiedError;
        }
        if (error?.powerContextAttempted) throw error;
        throw error;
      }
      try {
        const verified = scopeIdOf(await resolve());
        if (verified !== scopeId) throw fail('POWERCONTEXT_BINDING_CONFLICT');
        return scopeId;
      } catch (error) {
        if (error?.code === 'POWERCONTEXT_SCOPE_NOT_FOUND') {
          throw Object.assign(fail('POWERCONTEXT_BINDING_NOT_CONFIRMED'), { powerContextAttempted: true });
        }
        throw error;
      }
    };
    try {
      return scopeIdOf(await resolve());
    } catch (error) {
      if (error?.code !== 'POWERCONTEXT_SCOPE_NOT_FOUND' || !allowProvision) throw error;
      let pending = provisioning.get(provisionKey);
      if (!pending) {
        pending = provision();
        provisioning.set(provisionKey, pending);
      }
      try { return await pending; }
      finally { if (provisioning.get(provisionKey) === pending) provisioning.delete(provisionKey); }
    }
  }
  const routeOf = (scope, id) => `/v1/scopes/${encodeURIComponent(scope)}/artifacts/atomic-memory/${encodeURIComponent(id)}`;
  async function read(owner, pinned = null, options = {}) {
    const cfg = pinned ?? await config();
    const root = projectIdentity(owner);
    const scopeId = await resolveScope(owner, cfg, options.guard, options.provision !== false);
    const items = [], ids = new Set(), cursors = new Set();
    let cursor;
    do {
      const { data } = await request(cfg, 'POST', '/v1/atomic-memory/list', {
        scope_id: scopeId, states: ['active'], limit: 100, ...(cursor ? { cursor } : {}),
      });
      if (!Array.isArray(data?.items) || data.items.length > 100 || data.next_cursor !== null && typeof data.next_cursor !== 'string') throw fail('POWERCONTEXT_INVALID_RESPONSE');
      for (const item of data.items) {
        const artifact = artifactReference(item);
        if (item.state !== 'active' || !Number.isSafeInteger(item.state_version) || item.state_version < 0 || ids.has(artifact.artifact_id)) throw fail('POWERCONTEXT_INVALID_RESPONSE');
        ids.add(artifact.artifact_id); items.push(item);
      }
      if (items.length > MAX_ENTRIES) throw fail('MEMORY_CAPACITY_EXCEEDED');
      cursor = data.next_cursor;
      if (cursor && (cursors.has(cursor) || !data.items.length)) throw fail('POWERCONTEXT_INVALID_RESPONSE');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    const refs = Object.create(null);
    const entries = [];
    const externalId = await identityOf(owner);
    const binding = { projectPath: pathKey(owner.projectPath), projectDirectory: root, externalId, projectRoot: owner.projectRoot,
      projectGroupId: owner.projectGroupId, baseUrl: cfg.baseUrl, kind: 'powercontext',
      identity: hash(JSON.stringify([cfg.baseUrl, externalId, scopeId])),
      name: owner.projectGroupName || path.basename(root), scopeId };
    let index = 0;
    const values = new Array(items.length);
    await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
      while (index < items.length) {
        const i = index++, item = items[i], artifact = artifactReference(item);
        const result = await request(cfg, 'GET', routeOf(scopeId, artifact.artifact_id));
        const head = artifactReference(result.data);
        const content = result.data?.content;
        if (head.artifact_id !== artifact.artifact_id || head.revision !== artifact.revision ||
            result.data.scope_id !== scopeId || !result.etag || typeof content?.text !== 'string' || !content.text.trim() ||
            typeof content.kind !== 'string' || !content.kind.trim() || content.description != null && typeof content.description !== 'string' ||
            content.text !== content.text.trim() || content.description != null && content.description !== content.description.trim()) throw fail('POWERCONTEXT_CONFLICT');
        values[i] = { artifact: head, content, etag: result.etag, stateVersion: item.state_version };
      }
    }));
    for (const value of values) {
      const id = `powercontext-${hash(`${scopeId}\0${value.artifact.artifact_id}`).slice(0, 32)}`;
      entries.push({ id, title: value.content.description || value.content.kind, content: value.content.text });
      refs[id] = { scopeId, artifact: value.artifact, stateVersion: value.stateVersion, kind: value.content.kind,
        description: value.content.description ?? null, etag: value.etag };
    }
    entries.sort((a, b) => a.id.localeCompare(b.id));
    const stamp = hash(JSON.stringify([binding.identity, entries.map(entry => ({ ...entry, ref: refs[entry.id] }))]));
    return { status: 'read', scopeId, binding, entries, refs, stamp };
  }
  async function check(owner, basis, guard) {
    await guard?.();
    const cfg = await config();
    const externalId = await identityOf(owner);
    if (!basis || basis.binding?.kind !== 'powercontext' || basis.binding.baseUrl !== cfg.baseUrl ||
        basis.binding.projectPath !== pathKey(owner.projectPath) || basis.binding.projectDirectory !== projectIdentity(owner) ||
        basis.binding.externalId !== externalId || basis.binding.projectGroupId !== owner.projectGroupId) throw fail('STALE_BASIS');
    const current = await read(owner, cfg, { provision: false });
    if (current.binding.identity !== basis.binding.identity || current.scopeId !== basis.scopeId) throw fail('PROJECT_MEMBERSHIP_CHANGED');
    if (current.stamp !== basis.stamp) throw fail('STALE_BASIS');
    return cfg;
  }
  async function apply(owner, basis, changes, guard) {
    const cfg = await check(owner, basis, guard);
    let committed = false;
    const created = new Map();
    try {
      for (const change of changes) {
        await guard?.();
        if ((await config()).baseUrl !== cfg.baseUrl || await resolveScope(owner, cfg, guard, false) !== basis.scopeId) throw fail('PROJECT_MEMBERSHIP_CHANGED');
        await guard?.();
        const ref = change.ref;
        if (change.operation === 'create') {
          const { data } = await request(cfg, 'POST', '/v1/memory/remember', {
            scope_id: basis.scopeId, kind: 'agent-note', text: change.item.content, description: change.item.title,
          }, {}, true);
          committed = true;
          if (!Array.isArray(data?.records) || data.records.length !== 1) throw fail('READ_BACK_MISMATCH');
          const artifact = artifactReference(data.records[0]);
          created.set(change.item.id, `powercontext-${hash(`${basis.scopeId}\0${artifact.artifact_id}`).slice(0, 32)}`);
        } else if (change.operation === 'update') {
          const content = { kind: ref.kind, text: change.item.content, description: change.item.title };
          await request(cfg, 'PUT', routeOf(basis.scopeId, ref.artifact.artifact_id), { content }, { 'If-Match': ref.etag }, true);
          committed = true;
        } else {
          await request(cfg, 'POST', '/v1/atomic-memory/lifecycle', {
            scope_id: basis.scopeId, target: { artifact: ref.artifact, state_version: ref.stateVersion }, state: 'forgotten',
          }, {}, true);
          committed = true;
        }
      }
      await guard?.();
      const after = await read(owner, cfg, { provision: false });
      if ((await config()).baseUrl !== cfg.baseUrl || after.binding.identity !== basis.binding.identity) throw fail('PROJECT_MEMBERSHIP_CHANGED');
      for (const change of changes) {
        const id = created.get(change.item.id) || change.item.id;
        const found = after.entries.find(entry => entry.id === id);
        if (change.operation === 'delete' ? !!found : !sameContent(found, change.item)) throw fail('READ_BACK_MISMATCH');
      }
      // 未改动的旧条目也必须完整保留；外部追加不被整表覆盖。
      const changed = new Set(changes.filter(change => change.operation !== 'create').map(change => change.item.id));
      if (basis.entries.some(entry => !changed.has(entry.id) && !sameContent(after.entries.find(value => value.id === entry.id), entry))) throw fail('READ_BACK_MISMATCH');
      return { after, created };
    } catch (error) {
      if (committed || error?.powerContextAttempted) error.powerContextAttempted = true;
      throw error;
    }
  }
  async function append(owner, basis, items, { guard } = {}) {
    const result = await apply(owner, basis, items.map(item => ({ operation: 'create', item })), guard);
    return { ...result, saved: items.map(item => result.after.entries.find(entry => entry.id === result.created.get(item.id))) };
  }
  async function mutate(owner, basis, operation, items, { guard } = {}) {
    if (!['update', 'delete'].includes(operation)) throw fail('INVALID_ITEMS');
    const changes = items.map(item => {
      const ref = basis.refs?.[item.memoryId], old = basis.entries.find(entry => entry.id === item.memoryId);
      if (!ref || !old) throw fail('ENTRY_NOT_FOUND');
      return { operation, ref, item: operation === 'delete' ? old : { id: old.id, title: item.title, content: item.content } };
    });
    const result = await apply(owner, basis, changes, guard);
    return { ...result, changed: changes.map(change => operation === 'delete' ? change.item : result.after.entries.find(entry => entry.id === change.item.id)) };
  }
  async function replace(owner, basis, entries, { guard } = {}) {
    const changes = [];
    const old = new Map(basis.entries.map(entry => [entry.id, entry]));
    const next = new Map(entries.map(entry => [entry.id, entry]));
    for (const entry of basis.entries) {
      if (!next.has(entry.id)) changes.push({ operation: 'delete', ref: basis.refs[entry.id], item: entry });
      else if (!sameContent(entry, next.get(entry.id))) changes.push({ operation: 'update', ref: basis.refs[entry.id], item: next.get(entry.id) });
    }
    for (const entry of entries) if (!old.has(entry.id)) changes.push({ operation: 'create', item: entry });
    return apply(owner, basis, changes, guard);
  }
  return { read, append, mutate, replace, resolveScope, health };
}
module.exports = { createPowerContextBackend, projectIdentity, directoryIdentity, safeUrl };
