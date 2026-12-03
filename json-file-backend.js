'use strict';
// JS 文件后端：把项目记忆存到该项目自己的 .knowstack/memory.json。
// 设计目标与 powercontext-backend.js 保持同一套接口（read/append/mutate/replace/resolveScope/health），
// 这样 memory-service.js 只需按 kind 选择后端对象，不必再走宿主 SQLite 的 rpc 通道。
const crypto = require('node:crypto');

const SCHEMA_VERSION = 1;
const MEMORY_FILE = '.knowstack/memory.json';
// 与 memory-rules.mjs 的上限保持一致；真正校验仍由 service 侧完成，这里只做兜底防止文件被写坏。
const MAX_ENTRIES = 2000;

const failure = (code, message) => Object.assign(new Error(message || code), { code });

function pathKey(value) {
  return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function memoryPath(projectPath) {
  const base = String(projectPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return `${base}/${MEMORY_FILE}`;
}

function joinPath(projectPath) {
  // 交给宿主 fs 的路径保持 Windows 反斜杠风格，避免部分实现把 / 当普通字符。
  const base = String(projectPath || '').replace(/\//g, '\\').replace(/\\+$/, '');
  return `${base}\\.knowstack\\memory.json`;
}

function emptyDocument(projectPath) {
  // 时间戳固定为纪元零点：同一空文件被重复 load 时必须得到相同 stamp，
  // 否则“读取后紧接着写入”会被误判成跨窗口冲突。
  return {
    schemaVersion: SCHEMA_VERSION,
    backend: 'json-file',
    projectPath: String(projectPath || ''),
    revision: 0,
    updatedAt: new Date(0).toISOString(),
    entries: [],
  };
}

function sanitizeDocument(parsed, projectPath) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw failure('JSON_FILE_INVALID', 'memory.json 根节点必须是对象');
  if (!Array.isArray(parsed.entries)) throw failure('JSON_FILE_INVALID', 'memory.json 缺少 entries 数组');
  const seen = new Set();
  const cleaned = parsed.entries.map(entry => {
    if (!entry || typeof entry.id !== 'string' || !entry.id || typeof entry.title !== 'string' || typeof entry.content !== 'string') {
      throw failure('JSON_FILE_INVALID', 'memory.json 含无效记忆条目');
    }
    if (seen.has(entry.id)) throw failure('JSON_FILE_INVALID', 'memory.json 含重复记忆 ID');
    seen.add(entry.id);
    return {
      id: entry.id,
      title: entry.title,
      content: entry.content,
      ...(typeof entry.createdAt === 'string' ? { createdAt: entry.createdAt } : {}),
      ...(typeof entry.updatedAt === 'string' ? { updatedAt: entry.updatedAt } : {}),
    };
  });
  if (cleaned.length > MAX_ENTRIES) throw failure('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条`);
  return {
    schemaVersion: Number.isInteger(parsed.schemaVersion) ? parsed.schemaVersion : SCHEMA_VERSION,
    backend: 'json-file',
    projectPath: typeof parsed.projectPath === 'string' && parsed.projectPath ? parsed.projectPath : String(projectPath || ''),
    revision: Number.isInteger(parsed.revision) && parsed.revision >= 0 ? parsed.revision : 0,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString(),
    entries: cleaned,
  };
}

function createJsonFileBackend({ readText, writeText, now = Date.now } = {}) {
  const available = typeof readText === 'function' && typeof writeText === 'function';
  // 每个项目文件一条串行队列：同一文件的写入必须依次落地，避免并发读改写互相覆盖。
  const tails = new Map();
  const stamps = new Map();
  const healthCache = new Map();

  function bindingOf(projectPath) {
    const identity = pathKey(projectPath);
    return { kind: 'json-file', identity, file: memoryPath(projectPath) };
  }

  function stampFor(projectPath, document) {
    const revision = Number.isInteger(document?.revision) ? document.revision : 0;
    return `${revision}:${document?.updatedAt || ''}`;
  }

  async function load(projectPath) {
    if (!available) throw failure('JSON_FILE_UNAVAILABLE', '插件缺少读取/写入 .knowstack/memory.json 的文件授权');
    const file = joinPath(projectPath);
    let raw;
    try {
      raw = await readText(file);
    } catch (error) {
      const message = String(error?.message || error || '');
      const code = String(error?.code || error?.errorCode || '');
      // 宿主把「文件不存在」报成 NOT_FOUND（消息形如 path not found: …），并不总是 ENOENT 文本；
      // 缺失文件是正常起点：首次写入时创建，必须按空记忆处理，不能变成读取失败。
      if (code === 'NOT_FOUND' || code === 'ENOENT' || /ENOENT|no such file|not exist|not found|找不到|不存在/i.test(message)) {
        const document = emptyDocument(projectPath);
        stamps.set(pathKey(projectPath), stampFor(projectPath, document));
        return document;
      }
      // 面板视图、卡片等非工具调用由宿主按「当前工作区」解析文件根：会话项目不在该工作区内时
      // 读取会被拒绝。这类失败与文件损坏无关，必须给出可识别、可解释的错误码，其余错误失败关闭。
      if (code === 'INVALID_ARGUMENT' || code === 'PERMISSION_DENIED' || code === 'UNSUPPORTED'
        || /escapes the plugin's root|PERMISSION_DENIED|does not support remote/i.test(message)) {
        throw failure('JSON_FILE_OUTSIDE_WORKSPACE',
          `插件文件授权只覆盖当前工作区，无法读取 ${file}（该目录不属于当前工作区）。请把该项目作为当前工作区后重开面板。`);
      }
      throw failure('JSON_FILE_READ_FAILED', `读取 ${file} 失败：${message}`);
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw failure('JSON_FILE_INVALID', `${file} 不是合法 JSON：${error.message}`);
    }
    const document = sanitizeDocument(parsed, projectPath);
    stamps.set(pathKey(projectPath), stampFor(projectPath, document));
    return document;
  }

  function serialize(projectPath, execute) {
    const key = pathKey(projectPath);
    const prior = tails.get(key) || Promise.resolve();
    const pending = prior.then(execute, execute);
    // 队列尾部只吸收异常，真实错误仍由调用者收到。
    tails.set(key, pending.catch(() => {}));
    return pending;
  }

  async function persist(projectPath, document) {
    const file = joinPath(projectPath);
    if (!Array.isArray(document.entries) || document.entries.length > MAX_ENTRIES) {
      throw failure('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条`);
    }
    const next = {
      ...document,
      backend: 'json-file',
      projectPath: String(projectPath || ''),
      revision: (document.revision || 0) + 1,
      updatedAt: new Date(now()).toISOString(),
      entries: document.entries,
    };
    try {
      await writeText(file, `${JSON.stringify(next, null, 2)}\n`);
    } catch (error) {
      throw Object.assign(failure('JSON_FILE_WRITE_FAILED', `写入 ${file} 失败：${String(error?.message || error)}`), { writeAttempted: true });
    }
    // writeText 无事务语义：写后必须回读核对，失败按结果待确认处理，不能继续覆盖。
    try {
      const verified = sanitizeDocument(JSON.parse(await readText(file)), projectPath);
      if (verified.revision !== next.revision || JSON.stringify(verified.entries) !== JSON.stringify(next.entries)) {
        throw new Error('read-back mismatch');
      }
    } catch (error) {
      throw Object.assign(failure('JSON_FILE_READ_BACK_MISMATCH', `写入后回读 ${file} 失败：${String(error?.message || error)}`), { writeAttempted: true });
    }
    stamps.set(pathKey(projectPath), stampFor(projectPath, next));
    return next;
  }

  function assertStamp(projectPath, basis) {
    const expected = basis?.stamp;
    const actual = stamps.get(pathKey(projectPath));
    if (expected && actual && expected !== actual) throw failure('JSON_FILE_CONFLICT', '记忆文件已被其他窗口修改，请重新读取后再写');
  }

  async function runGuard(guard) {
    if (typeof guard === 'function') await guard();
  }

  const publicEntry = entry => ({ id: entry.id, title: entry.title, content: entry.content });
  function toReadResult(projectPath, document) {
    const binding = bindingOf(projectPath);
    return {
      status: 'read',
      scopeId: binding.identity,
      binding,
      entries: document.entries.map(publicEntry),
      refs: {},
      stamp: stampFor(projectPath, document),
    };
  }

  async function read(owner, pinned = null, options = {}) {
    await runGuard(options.guard);
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    if (pinned?.binding?.kind && pinned.binding.kind !== 'json-file') throw failure('BACKEND_CHANGED', '读取凭证属于其他后端');
    return toReadResult(projectPath, await load(projectPath));
  }

  async function append(owner, basis, items, options = {}) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    if (!Array.isArray(items)) throw failure('JSON_FILE_INVALID', 'items 必须是数组');
    return serialize(projectPath, async () => {
      await runGuard(options.guard);
      const document = await load(projectPath);
      assertStamp(projectPath, basis);
      const created = new Map();
      const pending = [];
      const timestamp = new Date(now()).toISOString();
      for (const item of items) {
        const title = typeof item?.title === 'string' ? item.title.trim() : '';
        const content = typeof item?.content === 'string' ? item.content.trim() : '';
        if (!title || !content) continue;
        // 同一文件内按标题去重：重复候选不再新增，避免自动保存反复堆叠同一条事实。
        if (document.entries.some(entry => entry.title === title)) continue;
        if (document.entries.length + pending.length >= MAX_ENTRIES) throw failure('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条`);
        const generated = `knowstack-${crypto.randomBytes(16).toString('hex')}`;
        const id = typeof item.id === 'string' && item.id && !document.entries.some(entry => entry.id === item.id) ? item.id : generated;
        created.set(item.id ?? id, id);
        pending.push({ id, title, content, createdAt: timestamp, updatedAt: timestamp });
      }
      const after = pending.length ? await persist(projectPath, { ...document, entries: [...document.entries, ...pending] }) : document;
      return {
        status: 'saved',
        after: { entries: after.entries.map(publicEntry), stamp: stampFor(projectPath, after), refs: {} },
        created,
        saved: pending.map(publicEntry),
      };
    });
  }

  async function mutate(owner, basis, operation, items, options = {}) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    if (!['update', 'delete'].includes(operation)) throw failure('JSON_FILE_INVALID', '不支持的操作');
    if (!Array.isArray(items)) throw failure('JSON_FILE_INVALID', 'items 必须是数组');
    return serialize(projectPath, async () => {
      await runGuard(options.guard);
      const document = await load(projectPath);
      assertStamp(projectPath, basis);
      const timestamp = new Date(now()).toISOString();
      const changed = [];
      if (operation === 'delete') {
        const removing = new Set(items.map(item => item.memoryId));
        for (const entry of document.entries) if (removing.has(entry.id)) changed.push(publicEntry(entry));
        const kept = document.entries.filter(entry => !removing.has(entry.id));
        if (changed.length) await persist(projectPath, { ...document, entries: kept });
      } else {
        const entries = document.entries.map(entry => ({ ...entry }));
        for (const item of items) {
          const target = entries.find(entry => entry.id === item.memoryId);
          if (!target) continue;
          if (typeof item.title === 'string' && item.title.trim()) target.title = item.title.trim();
          if (typeof item.content === 'string' && item.content.trim()) target.content = item.content.trim();
          target.updatedAt = timestamp;
          changed.push({ id: target.id, title: target.title, content: target.content });
        }
        if (changed.length) await persist(projectPath, { ...document, entries });
      }
      return { operation, changed };
    });
  }

  async function replace(owner, basis, entries, options = {}) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    if (!Array.isArray(entries)) throw failure('JSON_FILE_INVALID', 'entries 必须是数组');
    if (entries.length > MAX_ENTRIES) throw failure('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条`);
    return serialize(projectPath, async () => {
      await runGuard(options.guard);
      const document = await load(projectPath);
      assertStamp(projectPath, basis);
      const timestamp = new Date(now()).toISOString();
      const seen = new Set();
      const next = entries.map(entry => {
        if (!entry || typeof entry.id !== 'string' || !entry.id || seen.has(entry.id)) throw failure('JSON_FILE_INVALID', 'entries 含无效或重复 ID');
        seen.add(entry.id);
        return {
          id: entry.id,
          title: typeof entry.title === 'string' ? entry.title : '',
          content: typeof entry.content === 'string' ? entry.content : '',
          createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : timestamp,
          updatedAt: timestamp,
        };
      });
      const saved = await persist(projectPath, { ...document, entries: next });
      return { after: { entries: saved.entries.map(publicEntry), stamp: stampFor(projectPath, saved), refs: {} } };
    });
  }

  // 兼容 powercontext 的 resolveScope：JSON 后端没有远端 Scope，只回一份本地关联信息。
  async function resolveScope(owner) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    const binding = bindingOf(projectPath);
    return { scopeId: binding.identity, binding };
  }

  async function health({ force = false } = {}) {
    const cached = healthCache.get('local');
    if (!force && cached && now() - cached.at < 5000) return { ok: cached.ok, code: cached.code };
    const ok = available;
    const code = ok ? null : 'JSON_FILE_UNAVAILABLE';
    healthCache.set('local', { ok, code, at: now() });
    return { ok, code };
  }

  return { read, append, mutate, replace, resolveScope, health, filePath: joinPath, available };
}

module.exports = { createJsonFileBackend, pathKey, memoryPath, SCHEMA_VERSION };
