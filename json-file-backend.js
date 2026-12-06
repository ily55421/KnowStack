'use strict';
// JSON 文件后端：项目自己的 .knowstack/memory.json 是 JSON 唯一权威存储。
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { createFileExecutor } = require('./file-executor.js');
const {
  SCHEMA_VERSION, MAX_HISTORY, MAX_FILE_BYTES, initialGovernance, reviseGovernance, snapshot,
  transitionGovernance, revokeGovernance, sanitizeGovernance, isCurrentMemory, deprecateGovernance, restoreGovernance,
} = require('./memory-governance.js');

const MEMORY_FILE = '.knowstack/memory.json';
const MAX_ENTRIES = 2000;
const failure = (code, message) => Object.assign(new Error(message || code), { code });
const normalized = value => String(value ?? '').normalize('NFKC').replace(/\r\n/g, '\n').trim();
const contentKey = value => crypto.createHash('sha256').update(normalized(value), 'utf8').digest('hex');

function pathKey(value) {
  return String(value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
function memoryPath(projectPath) {
  const base = String(projectPath || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return `${base}/${MEMORY_FILE}`;
}
function joinPath(projectPath) {
  const base = String(projectPath || '').replace(/\//g, '\\').replace(/\\+$/, '');
  return `${base}\\.knowstack\\memory.json`;
}
function emptyDocument(projectPath) {
  return { schemaVersion: 2, backend: 'json-file', projectPath: String(projectPath || ''),
    revision: 0, updatedAt: new Date(0).toISOString(), entries: [] };
}
function sanitizeDocument(parsed, projectPath) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw failure('JSON_FILE_INVALID', 'memory.json 根节点必须是对象');
  if (!Array.isArray(parsed.entries)) throw failure('JSON_FILE_INVALID', 'memory.json 缺少 entries 数组');
  if (parsed.entries.length > MAX_ENTRIES) throw failure('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条`);
  const sourceVersion = Number.isInteger(parsed.schemaVersion) ? parsed.schemaVersion : 1;
  if (![1, 2, SCHEMA_VERSION].includes(sourceVersion)) throw failure('JSON_FILE_INVALID', `不支持的 memory.json schemaVersion: ${sourceVersion}`);
  const seen = new Set();
  const entries = parsed.entries.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.id !== 'string' || !entry.id ||
        typeof entry.title !== 'string' || typeof entry.content !== 'string') throw failure('JSON_FILE_INVALID', 'memory.json 含无效记忆条目');
    if (seen.has(entry.id)) throw failure('JSON_FILE_INVALID', 'memory.json 含重复记忆 ID');
    seen.add(entry.id);
    if (sourceVersion >= 2 && Object.keys(entry).some(key => !['id', 'title', 'content', 'createdAt', 'updatedAt', 'governance'].includes(key))) {
      throw failure('JSON_FILE_INVALID', 'memory.json 含未知记忆字段');
    }
    return { id: entry.id, title: entry.title, content: entry.content,
      ...(typeof entry.createdAt === 'string' ? { createdAt: entry.createdAt } : {}),
      ...(typeof entry.updatedAt === 'string' ? { updatedAt: entry.updatedAt } : {}),
      governance: sourceVersion === 1 ? initialGovernance(entry) : sanitizeGovernance(entry.governance) };
  });
  if (entries.length > MAX_ENTRIES) throw failure('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条`);
  return { schemaVersion: sourceVersion, backend: 'json-file',
    projectPath: typeof parsed.projectPath === 'string' && parsed.projectPath ? parsed.projectPath : String(projectPath || ''),
    revision: Number.isInteger(parsed.revision) && parsed.revision >= 0 ? parsed.revision : 0,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString(), entries };
}

function createJsonFileBackend({ readText, writeText, stat, now = Date.now, timeoutMs = 30000, queueTimeoutMs = 30000, maxPendingIo = 4, maxCacheBytes = 32 * 1024 * 1024 } = {}) {
  const available = typeof readText === 'function' && typeof writeText === 'function';
  const executor = createFileExecutor({ timeoutMs, queueTimeoutMs, maxPendingIo });
  const healthCache = new Map(), cache = new Map(), inflightReads = new Map();
  const documentStamps = new WeakMap(), documentBytes = new WeakMap(), readResults = new WeakMap();
  let cacheBytes = 0, cacheHits = 0, parses = 0;
  const digest = value => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
  const freeze = value => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) { for (const item of Object.values(value)) freeze(item); Object.freeze(value); }
    return value;
  };
  const mutable = document => {
    if (!executor.writing()) return document;
    const cloned = structuredClone(document);
    documentStamps.set(cloned, stampFor('', document));
    return cloned;
  };
  function rememberDocument(projectPath, rawHash, document) {
    const encoded = JSON.stringify(document), bytes = Buffer.byteLength(encoded, 'utf8') * 2;
    documentStamps.set(document, `${document.revision}:${document.updatedAt}:${digest(encoded)}`);
    documentBytes.set(document, bytes);
    freeze(document);
    const key = pathKey(projectPath), old = cache.get(key);
    if (old) { cacheBytes -= old.bytes; cache.delete(key); }
    if (bytes <= maxCacheBytes) {
      while (cache.size && (cacheBytes + bytes > maxCacheBytes || cache.size >= 16)) {
        const oldest = cache.keys().next().value; cacheBytes -= cache.get(oldest).bytes; cache.delete(oldest);
      }
      cache.set(key, { rawHash, document, bytes }); cacheBytes += bytes;
    }
    return document;
  }
  function bindingOf(projectPath) {
    const identity = pathKey(projectPath);
    return { kind: 'json-file', identity, file: memoryPath(projectPath) };
  }
  function stampFor(_projectPath, document) {
    return documentStamps.get(document) ?? `${document.revision}:${document.updatedAt}:${digest(JSON.stringify(document))}`;
  }
  async function load(projectPath) {
    executor.check();
    if (!available) throw failure('JSON_FILE_UNAVAILABLE', '插件缺少读取/写入 .knowstack/memory.json 的文件授权');
    const file = joinPath(projectPath);
    let raw;
    try {
      if (typeof stat === 'function') {
        const metadata = await executor.io('file_read', () => stat(file));
        if ((metadata?.size ?? metadata?.bytes ?? 0) > MAX_FILE_BYTES) throw failure('MEMORY_STORAGE_LIMIT', 'memory.json 超过读取字节预算');
      }
      raw = await executor.io('file_read', () => {
        // 写前检查必须在获得文件车道后重新取样，不能加入早于前次提交的只读快照。
        if (executor.writing()) return readText(file);
        let pending = inflightReads.get(file);
        if (!pending) {
          pending = Promise.resolve().then(() => readText(file)); inflightReads.set(file, pending);
          const clear = () => { if (inflightReads.get(file) === pending) inflightReads.delete(file); };
          void pending.then(clear, clear);
        }
        return pending;
      });
    } catch (error) {
      const message = String(error?.message || error || '');
      const code = String(error?.code || error?.errorCode || '');
      if (/^(?:MEMORY_|PLUGIN_|JSON_FILE_(?:TIMEOUT|BUSY))/.test(code)) throw error;
      if (code === 'NOT_FOUND' || code === 'ENOENT' || /ENOENT|no such file|not exist|not found|找不到|不存在/i.test(message)) {
        const key = pathKey(projectPath), existing = cache.get(key);
        if (existing?.rawHash === 'missing') return mutable(existing.document);
        return mutable(rememberDocument(projectPath, 'missing', emptyDocument(projectPath)));
      }
      if (code === 'INVALID_ARGUMENT' || code === 'PERMISSION_DENIED' || code === 'UNSUPPORTED' ||
          /escapes the plugin's root|PERMISSION_DENIED|does not support remote/i.test(message)) {
        throw failure('JSON_FILE_OUTSIDE_WORKSPACE', `插件文件授权只覆盖当前工作区，无法读取 ${file}（该目录不属于当前工作区）。请把该项目作为当前工作区后重开面板。`);
      }
      throw failure('JSON_FILE_READ_FAILED', `读取 ${file} 失败：${message}`);
    }
    if (typeof raw !== 'string') throw failure('JSON_FILE_INVALID', 'memory.json 读取结果不是文本');
    const bytes = Buffer.byteLength(raw, 'utf8');
    if (bytes > MAX_FILE_BYTES) throw failure('MEMORY_STORAGE_LIMIT', 'memory.json 超过读取字节预算');
    const rawHash = digest(raw), key = pathKey(projectPath), cached = cache.get(key);
    if (cached?.rawHash === rawHash) {
      cacheHits++; executor.options().record?.('parse_validate', 0, { bytes, entries: cached.document.entries.length, cacheHit: true });
      cache.delete(key); cache.set(key, cached);
      return mutable(cached.document);
    }
    const document = executor.measure('parse_validate', () => {
      let parsed;
      try { parsed = JSON.parse(raw); }
      catch (error) { throw failure('JSON_FILE_INVALID', `${file} 不是合法 JSON：${error.message}`); }
      parses++;
      return rememberDocument(projectPath, rawHash, sanitizeDocument(parsed, projectPath));
    }, { bytes, cacheHit: false });
    return mutable(document);
  }
  // 变更入口统一由 executor 按文件排队，内部不再叠加第二条无期限 Promise 链。
  function serialize(_projectPath, execute) { executor.check(); return execute(); }
  async function persist(projectPath, document) {
    const file = joinPath(projectPath);
    if (!Array.isArray(document.entries) || document.entries.length > MAX_ENTRIES) throw failure('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条`);
    const needsV3 = document.schemaVersion === SCHEMA_VERSION || document.entries.some(entry => {
      const g = entry.governance;
      return g?.deprecation || g?.supersedes || g?.history?.some(item => item.deprecation);
    });
    const next = { ...document, schemaVersion: needsV3 ? SCHEMA_VERSION : 2, backend: 'json-file', projectPath: String(projectPath || ''),
      revision: (document.revision || 0) + 1, updatedAt: new Date(now()).toISOString(),
      entries: document.entries.map(entry => ({ id: entry.id, title: entry.title, content: entry.content,
        ...(typeof entry.createdAt === 'string' ? { createdAt: entry.createdAt } : {}),
        ...(typeof entry.updatedAt === 'string' ? { updatedAt: entry.updatedAt } : {}), governance: sanitizeGovernance(entry.governance) })) };
    const serialized = `${JSON.stringify(next, null, 2)}\n`;
    if (Buffer.byteLength(serialized, 'utf8') > MAX_FILE_BYTES) throw failure('MEMORY_STORAGE_LIMIT', `memory.json 超过 ${MAX_FILE_BYTES} 字节预算`);
    executor.check();
    try { await executor.io('file_write', () => writeText(file, serialized)); }
    catch (error) {
      if (/^(?:MEMORY_|PLUGIN_|JSON_FILE_(?:TIMEOUT|BUSY))/.test(error?.code)) throw error;
      throw Object.assign(failure('JSON_FILE_WRITE_FAILED', `写入 ${file} 失败：${String(error?.message || error)}`), { writeAttempted: true });
    }
    try {
      const raw = await executor.io('read_back', () => readText(file));
      if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > MAX_FILE_BYTES) throw new Error('read-back over budget');
      const verified = executor.measure('parse_validate', () => sanitizeDocument(JSON.parse(raw), projectPath));
      if (!isDeepStrictEqual(verified, next)) throw new Error('read-back mismatch');
    } catch (error) {
      if (/^(?:MEMORY_|PLUGIN_|JSON_FILE_(?:TIMEOUT|BUSY))/.test(error?.code)) throw Object.assign(error, { writeAttempted: true });
      throw Object.assign(failure('JSON_FILE_READ_BACK_MISMATCH', `写入后回读 ${file} 失败：${String(error?.message || error)}`), { writeAttempted: true });
    }
    return rememberDocument(projectPath, digest(serialized), next);
  }
  function assertStamp(projectPath, basis, document) {
    const expected = basis?.stamp;
    const actual = stampFor(projectPath, document);
    if (typeof expected !== 'string' || expected !== actual) throw failure('JSON_FILE_CONFLICT', '记忆文件已被其他窗口修改，请重新读取后再写');
  }
  async function runGuard(guard) {
    executor.check();
    const result = typeof guard === 'function' ? await guard() : undefined;
    executor.check(); return result;
  }
  const publicEntry = entry => ({ id: entry.id, title: entry.title, content: entry.content,
    ...(typeof entry.createdAt === 'string' ? { createdAt: entry.createdAt } : {}),
    ...(typeof entry.updatedAt === 'string' ? { updatedAt: entry.updatedAt } : {}), governance: sanitizeGovernance(entry.governance, true) });
  function tombstoneFor(entries, item) {
    const key = typeof item.semanticKey === 'string' && item.semanticKey.trim() ? item.semanticKey.trim() : null;
    const textHash = contentKey(item.content);
    return entries.find(entry => entry.governance?.status === 'revoked' &&
      (entry.governance.revokeScope === 'topic'
        ? (!!key && entry.governance.semanticKey === key) || contentKey(entry.content) === textHash
        : contentKey(entry.content) === textHash));
  }
  function assertNotRevoked(entries, item) {
    const tombstone = tombstoneFor(entries, item);
    if (tombstone) throw failure('MEMORY_REVOKED', `该内容受撤回墓碑保护（id=${tombstone.id}），不能重新保存。`);
  }
  function topicConflicts(entries, item, excludedIds = new Set()) {
    if (!item.semanticKey) return [];
    return entries.filter(entry => !excludedIds.has(entry.id) && entry.governance?.status === 'confirmed' &&
      entry.governance.semanticKey === item.semanticKey && normalized(entry.content) !== normalized(item.content)).map(entry => entry.id);
  }
  function isHiddenByTopicTombstone(entries, entry) {
    return entries.some(candidate => candidate.governance?.status === 'revoked' && candidate.governance.revokeScope === 'topic' &&
      candidate.id !== entry.id && candidate.governance.semanticKey && candidate.governance.semanticKey === entry.governance?.semanticKey);
  }
  const isRecallable = (entries, entry) => isCurrentMemory(entry) && !isHiddenByTopicTombstone(entries, entry);
  function appendConflicts(existing, batch, item) {
    const sameTopic = entry => entry.id !== item.id && normalized(entry.content) !== normalized(item.content) &&
      ((item.governance.semanticKey && entry.governance?.semanticKey === item.governance.semanticKey) || normalized(entry.title).toLowerCase() === normalized(item.title).toLowerCase());
    return [...existing.filter(entry => sameTopic(entry) && isRecallable(existing, entry)), ...batch.filter(sameTopic)].map(entry => entry.id);
  }
  function assertNotDeprecated(entries, content) {
    if (entries.some(entry => entry.governance?.status === 'deprecated' && contentKey(entry.content) === contentKey(content))) {
      throw failure('MEMORY_DEPRECATED', '已弃用的正文不能通过普通写入重新生效。');
    }
  }
  function toReadResult(projectPath, document) {
    let result = readResults.get(document);
    if (result) return result;
    result = executor.measure('recall', () => {
      const binding = bindingOf(projectPath);
      const allEntries = document.entries;
      const revokedTopics = new Set(allEntries.filter(entry => entry.governance?.status === 'revoked' &&
        entry.governance.revokeScope === 'topic' && entry.governance.semanticKey).map(entry => entry.governance.semanticKey));
      const entries = allEntries.filter(entry => isCurrentMemory(entry) && !revokedTopics.has(entry.governance?.semanticKey)).map(entry =>
        entry.governance.history.some(item => item.status === 'deprecated')
          ? freeze({ ...entry, governance: { ...entry.governance, history: entry.governance.history.filter(item => item.status !== 'deprecated') } }) : entry);
      return freeze({ status: 'read', scopeId: binding.identity, binding, entries, refs: {},
        stamp: stampFor(projectPath, document), allEntries, snapshotBytes: documentBytes.get(document) ?? 0 });
    });
    readResults.set(document, result); return result;
  }
  async function read(owner, pinned = null, options = {}) {
    await runGuard(options.guard);
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    if (pinned?.binding?.kind && pinned.binding.kind !== 'json-file') throw failure('BACKEND_CHANGED', '读取凭证属于其他后端');
    return toReadResult(projectPath, await load(projectPath));
  }
  function evidenceGovernance(item, status, extras = {}) {
    const proof = item?.verifiedEvidence;
    if (!proof) return initialGovernance(null);
    return sanitizeGovernance({ status, evidenceStatus: 'verified', revision: 1, history: [],
      evidenceHash: proof.evidenceHash, sourceHash: proof.sourceHash, source: proof.source,
      ...(item.assertion ? { assertion: item.assertion } : {}),
      ...(typeof item.semanticKey === 'string' && item.semanticKey ? { semanticKey: item.semanticKey } : {}),
      ...(extras.reviewBatchId ? { reviewBatchId: extras.reviewBatchId } : {}),
      ...(extras.authorSessionId ? { authorSessionId: extras.authorSessionId } : {}),
      ...(extras.authorTurnId ? { authorTurnId: extras.authorTurnId } : {}),
      ...(extras.reviewOperation ? { reviewOperation: extras.reviewOperation } : {}),
      ...(extras.targetMemoryId ? { targetMemoryId: extras.targetMemoryId } : {}),
      ...(extras.conflictsWith?.length ? { conflictsWith: extras.conflictsWith } : {}) });
  }
  async function append(owner, basis, items, options = {}) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    if (!Array.isArray(items)) throw failure('JSON_FILE_INVALID', 'items 必须是数组');
    return serialize(projectPath, async () => {
      await runGuard(options.guard);
      const document = await load(projectPath);
      assertStamp(projectPath, basis, document);
      const created = new Map(); const pending = []; const skipped = [];
      const timestamp = new Date(now()).toISOString();
      for (const item of items) {
        const title = typeof item?.title === 'string' ? item.title.trim() : '';
        const content = typeof item?.content === 'string' ? item.content.trim() : '';
        if (!title || !content) continue;
        if (!item.verifiedEvidence || !item.reviewBatchId || !item.authorSessionId) throw failure('MEMORY_EVIDENCE_MISSING', 'JSON-file 写入必须提供服务端已核验的证据和候选批次元数据');
        const semanticKey = typeof item.semanticKey === 'string' && item.semanticKey.trim() ? item.semanticKey.trim() : contentKey(content);
        const proposed = { ...item, content, semanticKey };
        assertNotRevoked(document.entries, proposed);
        assertNotDeprecated(document.entries, content);
        const sameContent = entry => normalized(entry.content) === normalized(content);
        const rejected = document.entries.filter(entry => entry.governance.status === 'rejected' && sameContent(entry));
        const proof = item.verifiedEvidence;
        if (pending.some(sameContent) || document.entries.some(entry => !['revoked', 'rejected'].includes(entry.governance.status) && sameContent(entry)) ||
            rejected.some(entry => {
              const previous = entry.governance;
              return previous.sourceHash === proof.sourceHash && previous.source?.sessionId === proof.source?.sessionId &&
                (!previous.source.turnId || !proof.source.turnId || previous.source.turnId === proof.source.turnId);
            })) {
          skipped.push({ title, reason: 'duplicate' });
          continue;
        }
        if (document.entries.length + pending.length >= MAX_ENTRIES) throw failure('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条`);
        const id = typeof item.id === 'string' && item.id && !document.entries.some(entry => entry.id === item.id) && !pending.some(entry => entry.id === item.id)
          ? item.id : `knowstack-${crypto.randomBytes(16).toString('hex')}`;
        const governance = evidenceGovernance({ ...item, semanticKey }, 'candidate', {
          reviewBatchId: item.reviewBatchId, authorSessionId: item.authorSessionId, authorTurnId: item.authorTurnId,
        });
        const historicalTopic = document.entries.some(entry => entry.governance.status === 'deprecated' &&
          (entry.governance.semanticKey === semanticKey || normalized(entry.title).toLowerCase() === normalized(title).toLowerCase()));
        pending.push({ id, title, content, createdAt: timestamp, updatedAt: timestamp, governance, requiresReview: historicalTopic || rejected.length > 0 });
        if (item.id) created.set(item.id, id);
      }
      const planned = pending.map(({ requiresReview, ...entry }) => ({ entry, requiresReview, conflictsWith: appendConflicts(document.entries, pending, entry) }));
      const mode = planned.length ? await runGuard(options.guard) : null;
      if (planned.length) assertStamp(projectPath, basis, document);
      const autoSave = options.autoSave === true && (mode === undefined || mode?.autoSave === true);
      const needsReview = !autoSave || planned.some(({ entry, requiresReview, conflictsWith }) =>
        entry.governance.assertion !== 'explicit' || requiresReview || conflictsWith.length > 0);
      const additions = planned.map(({ entry, conflictsWith }) => ({ ...entry, governance: sanitizeGovernance({ ...entry.governance,
        status: needsReview ? 'candidate' : 'confirmed', ...(conflictsWith.length ? { conflictsWith } : {}) }) }));
      const after = additions.length ? await persist(projectPath, { ...document, entries: [...document.entries, ...additions] }) : document;
      const added = additions.map(publicEntry);
      return { status: needsReview && added.length ? 'awaiting_review' : added.length ? 'saved' : 'skipped',
        after: { entries: after.entries.map(publicEntry), stamp: stampFor(projectPath, after), refs: {} },
        created, saved: needsReview ? [] : added, candidates: needsReview ? added : [], skipped };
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
      assertStamp(projectPath, basis, document);
      const timestamp = new Date(now()).toISOString();
      const changed = [];
      if (operation === 'delete') {
        const removing = new Set(items.map(item => item.memoryId));
        for (const entry of document.entries) if (removing.has(entry.id)) changed.push(publicEntry(entry));
        const kept = document.entries.filter(entry => !removing.has(entry.id));
        if (changed.length) await persist(projectPath, { ...document, entries: kept });
        return { operation, changed };
      }
      const entries = document.entries.map(entry => ({ ...entry }));
      const proposals = items.map(item => {
        const target = entries.find(entry => entry.id === item.memoryId);
        if (!target) return null;
        if (!isCurrentMemory(target)) throw failure('MEMORY_STATUS_INVALID', '该状态不能通过普通更新确认');
        const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : target.title;
        const content = typeof item.content === 'string' && item.content.trim() ? item.content.trim() : target.content;
        assertNotDeprecated(entries, content);
        const semanticKey = typeof item.semanticKey === 'string' && item.semanticKey.trim() ? item.semanticKey.trim()
          : target.governance?.semanticKey || contentKey(content);
        const proposed = { id: target.id, title, content, semanticKey };
        assertNotRevoked(entries, proposed);
        const titleConflicts = entries.filter(entry => entry.id !== target.id && entry.governance?.status === 'confirmed' &&
          normalized(entry.title).toLowerCase() === normalized(title).toLowerCase() && normalized(entry.content) !== normalized(content)).map(entry => entry.id);
        return { item, target, title, content, semanticKey,
          conflictsWith: [...new Set([...topicConflicts(entries, proposed, new Set([target.id])), ...titleConflicts])] };
      }).filter(Boolean);
      const batchConflicted = proposals.some(proposal => proposal.conflictsWith.length > 0) || proposals.some((proposal, index) =>
        proposals.slice(index + 1).some(other => other.semanticKey === proposal.semanticKey && normalized(other.content) !== normalized(proposal.content)));
      if (batchConflicted) {
        const targets = new Set(proposals.map(proposal => proposal.target.id));
        for (const proposal of proposals) {
          if (entries.length >= MAX_ENTRIES) throw failure('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条`);
          const { item, target, title, content, semanticKey, conflictsWith } = proposal;
          const intra = proposals.filter(other => other !== proposal && other.semanticKey === semanticKey && normalized(other.content) !== normalized(content)).map(other => other.target.id);
          const conflictIds = [...new Set([...conflictsWith, ...intra, ...[...targets].filter(id => id !== target.id)])];
          const candidate = { id: `knowstack-${crypto.randomBytes(16).toString('hex')}`, title, content, createdAt: timestamp, updatedAt: timestamp,
            governance: evidenceGovernance({ ...item, semanticKey, assertion: 'explicit' }, 'candidate', {
              reviewBatchId: item.reviewBatchId, authorSessionId: item.authorSessionId, authorTurnId: item.authorTurnId,
              targetMemoryId: target.id,
              reviewOperation: 'update', conflictsWith: conflictIds,
            }) };
          entries.push(candidate);
          changed.push({ ...publicEntry(candidate), status: 'awaiting_review', batchId: item.reviewBatchId, targetMemoryId: target.id });
        }
        await persist(projectPath, { ...document, entries });
        return { operation, changed, candidates: changed, status: 'awaiting_review' };
      }
      for (const proposal of proposals) {
        const { item, target, title, content, semanticKey } = proposal;
        const proof = item.verifiedEvidence;
        const governance = reviseGovernance(target, { ...(proof ? { status: 'confirmed', evidenceStatus: 'verified', evidence: proof, semanticKey } : {}) });
        target.title = title;
        target.content = content;
        target.updatedAt = timestamp;
        target.governance = governance;
        changed.push(publicEntry(target));
      }
      if (changed.length) await persist(projectPath, { ...document, entries });
      return { operation, changed, candidates: [], status: 'updated' };
    });
  }
  async function revoke(owner, basis, items, options = {}) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    if (!Array.isArray(items) || !items.length) throw failure('JSON_FILE_INVALID', '撤回 items 必须是非空数组');
    return serialize(projectPath, async () => {
      await runGuard(options.guard);
      const document = await load(projectPath); assertStamp(projectPath, basis, document);
      const entries = document.entries.map(entry => ({ ...entry })); const changed = [];
      for (const item of items) {
        const target = entries.find(entry => entry.id === item.memoryId);
        if (!target) throw failure('MEMORY_NOT_FOUND', '撤回目标不在当前记忆快照中');
        if (!item.verifiedEvidence) throw failure('MEMORY_EVIDENCE_MISSING', '撤回必须提供经核验的用户原话证据');
        const scope = item.scope;
        const semanticKey = scope === 'topic' ? (item.semanticKey || target.governance?.semanticKey || contentKey(target.content)) : target.governance?.semanticKey;
        target.governance = revokeGovernance(target, scope, item.reason, item.verifiedEvidence, new Date(now()).toISOString(), semanticKey);
        target.updatedAt = new Date(now()).toISOString(); changed.push(publicEntry(target));
      }
      if (changed.length) {
        await runGuard(options.guard);
        assertStamp(projectPath, basis, document);
        await persist(projectPath, { ...document, entries });
      }
      return { operation: 'revoke', changed };
    });
  }
  const effectiveKey = entry => entry.governance.semanticKey || contentKey(entry.content);
  const targetHash = entry => crypto.createHash('sha256').update(JSON.stringify(publicEntry(entry))).digest('hex');
  function checkReplacement(entries, target, item, candidateId, enforceConflict) {
    const semanticKey = effectiveKey(target);
    assertNotRevoked(entries, { content: item.content, semanticKey });
    assertNotDeprecated(entries, item.content);
    if (contentKey(target.content) === contentKey(item.content) || entries.some(entry => entry.id !== candidateId &&
        entry.id !== target.id && isRecallable(entries, entry) && contentKey(entry.content) === contentKey(item.content))) throw failure('MEMORY_REPLACEMENT_DUPLICATE');
    const conflicts = entries.filter(entry => entry.id !== target.id && isRecallable(entries, entry) &&
      (effectiveKey(entry) === semanticKey || normalized(entry.title).toLowerCase() === normalized(item.title).toLowerCase()));
    if (enforceConflict && conflicts.length) throw failure('MEMORY_REPLACEMENT_CONFLICT');
    return { semanticKey, conflicts };
  }
  function applyDeprecation(target, event) {
    target.governance = deprecateGovernance(target, event, effectiveKey(target));
    target.updatedAt = event.at;
  }
  async function deprecate(owner, basis, item, options = {}) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT');
    return serialize(projectPath, async () => {
      await runGuard(options.guard);
      const document = await load(projectPath); assertStamp(projectPath, basis, document);
      const entries = document.entries;
      const target = entries.find(entry => entry.id === item.memoryId);
      if (!isRecallable(entries, target) || target.governance.revision !== item.targetRevision) throw failure('MEMORY_TARGET_CHANGED');
      if (!options.manual && !item.proof) throw failure('MEMORY_EVIDENCE_MISSING');
      if (target.governance.history.length >= MAX_HISTORY) throw failure('MEMORY_REVISION_LIMIT');
      const at = new Date(now()).toISOString();
      const event = { at, reason: item.reason, actorSessionId: owner.sessionId, batchId: item.batchId, ...(item.proof ? { proof: item.proof } : {}) };
      let candidate, automatic = false;
      if (item.replacement) {
        const replacement = item.replacement;
        const prior = entries.find(entry => {
          const g = entry.governance;
          return g.reviewOperation === 'supersede' && g.supersedes === target.id && g.authorSessionId === owner.sessionId &&
            g.authorTurnId === owner.turnId && g.replacement.targetRevision === item.targetRevision && g.replacement.reason === item.reason &&
            g.replacement.proof.evidenceHash === item.proof?.evidenceHash && g.evidenceHash === replacement.verifiedEvidence?.evidenceHash &&
            g.assertion === replacement.assertion && entry.title === replacement.title && entry.content === replacement.content;
        });
        if (prior) return reviewBatchView(prior.governance.reviewBatchId, [prior], entries);
        if (entries.length >= MAX_ENTRIES) throw failure('MEMORY_CAPACITY_EXCEEDED');
        const { semanticKey, conflicts } = checkReplacement(entries, target, replacement, null, false);
        const mode = await runGuard(options.guard);
        automatic = options.explicit === true && mode?.autoSave === true && !conflicts.length;
        const id = `knowstack-${crypto.randomUUID()}`;
        candidate = { id, title: replacement.title, content: replacement.content, createdAt: at, updatedAt: at,
          governance: sanitizeGovernance({ ...evidenceGovernance({ ...replacement, semanticKey }, automatic ? 'confirmed' : 'candidate', {
            reviewBatchId: item.batchId, authorSessionId: owner.sessionId, authorTurnId: owner.turnId, conflictsWith: conflicts.map(entry => entry.id),
          }), reviewOperation: 'supersede', supersedes: target.id, replacement: {
            targetRevision: item.targetRevision, targetHash: targetHash(target), reason: item.reason, proof: item.proof,
          } }) };
      }
      if (!candidate || automatic) applyDeprecation(target, { ...event, ...(candidate ? { supersededBy: candidate.id } : {}) });
      if (candidate) entries.push(candidate);
      if (!candidate) await runGuard(options.guard);
      await persist(projectPath, { ...document, entries });
      if (candidate) return reviewBatchView(item.batchId, [candidate], entries);
      return { status: 'deprecated', operation: 'deprecate', batchId: item.batchId, memoryId: target.id, deprecated: [publicEntry(target)], saved: [], skipped: [] };
    });
  }
  async function restore(owner, basis, memoryId, options = {}) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT');
    return serialize(projectPath, async () => {
      await runGuard(options.guard);
      const document = await load(projectPath); assertStamp(projectPath, basis, document);
      const target = document.entries.find(entry => entry.id === memoryId);
      if (target?.governance.status !== 'deprecated') throw failure('MEMORY_STATUS_INVALID');
      const semanticKey = effectiveKey(target);
      assertNotRevoked(document.entries, { content: target.content, semanticKey });
      assertNotDeprecated(document.entries.filter(entry => entry.id !== target.id), target.content);
      if (document.entries.some(entry => isRecallable(document.entries, entry) &&
          (effectiveKey(entry) === semanticKey || contentKey(entry.content) === contentKey(target.content) ||
            normalized(entry.title).toLowerCase() === normalized(target.title).toLowerCase()))) throw failure('MEMORY_REPLACEMENT_CONFLICT');
      target.governance = restoreGovernance(target);
      target.updatedAt = new Date(now()).toISOString();
      await runGuard(options.guard);
      await persist(projectPath, document);
      return { status: 'restored', memoryId, restored: [publicEntry(target)] };
    });
  }
  async function reviewBatch(owner, basis, batchId, action, reviewerSessionId, options = {}) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    if (typeof basis?.stamp !== 'string' || typeof batchId !== 'string' || !batchId || !['approve', 'reject'].includes(action) || typeof reviewerSessionId !== 'string' || !reviewerSessionId) {
      throw failure('MEMORY_REVIEW_INVALID', '审核请求或读取基准无效');
    }
    return serialize(projectPath, async () => {
      await runGuard(options.guard);
      const document = await load(projectPath);
      if (stampFor(projectPath, document) !== basis.stamp) throw failure('JSON_FILE_CONFLICT', '审核前记忆文件已变化，请重新读取审核状态');
      const batch = document.entries.filter(entry => entry.governance?.reviewBatchId === batchId);
      if (!batch.length) throw failure('MEMORY_REVIEW_NOT_FOUND', '找不到持久化候选批次');
      if (owner.sessionId !== reviewerSessionId || batch.some(entry => entry.governance.authorSessionId !== owner.sessionId)) throw failure('MEMORY_REVIEW_FORBIDDEN', '候选批次不属于当前会话');
      const decision = action === 'approve' ? 'approved' : 'rejected';
      const receipt = reviewBatchView(batchId, batch, document.entries);
      if (receipt.status !== 'awaiting_review') {
        if ((action === 'approve') === (receipt.status !== 'rejected')) return receipt;
        throw failure('MEMORY_REVIEW_TERMINAL', '候选批次已完成相反的决定，不能反向覆盖');
      }
      if (batch.some(entry => entry.governance.status !== 'candidate')) throw failure('MEMORY_REVIEW_INVALID', '候选批次状态不一致');
      if (action === 'approve') for (const entry of batch) {
        if (entry.governance.reviewOperation === 'supersede') continue;
        assertNotRevoked(document.entries, { content: entry.content, semanticKey: entry.governance.semanticKey });
        assertNotDeprecated(document.entries, entry.content);
        if (entry.governance.reviewOperation !== 'update' && appendConflicts(document.entries, batch, entry).length) {
          throw failure('MEMORY_REVIEW_CONFLICT', '候选批次内或当前记忆中仍有同标题或同主题冲突');
        }
      }
      const at = new Date(now()).toISOString();
      const entries = document.entries.map(entry => ({ ...entry }));
      if (action === 'approve' && options.disableLegacyUpdate && batch.some(entry => entry.governance.reviewOperation === 'update')) {
        throw failure('MEMORY_LEGACY_UPDATE_DISABLED');
      }
      if (action === 'approve' && batch.some(entry => entry.governance.reviewOperation === 'supersede')) {
        if (batch.length !== 1) throw failure('MEMORY_REVIEW_INVALID');
        const candidate = batch[0];
        const target = entries.find(entry => entry.id === candidate.governance.supersedes);
        const data = candidate.governance.replacement;
        if (!isRecallable(entries, target) || target.governance.revision !== data.targetRevision || targetHash(target) !== data.targetHash) {
          throw failure('MEMORY_TARGET_CHANGED');
        }
        checkReplacement(entries, target, candidate, candidate.id, true);
        applyDeprecation(target, { at, reason: data.reason, proof: data.proof, actorSessionId: owner.sessionId, batchId, supersededBy: candidate.id });
      }
      if (action === 'approve') {
        for (const candidate of batch.filter(entry => entry.governance.reviewOperation === 'update')) {
          const target = entries.find(entry => entry.id === candidate.governance.targetMemoryId);
          if (!isRecallable(entries, target)) throw failure('MEMORY_REVIEW_INVALID', '更新候选目标已失效');
          assertNotRevoked(entries, { content: candidate.content, semanticKey: candidate.governance.semanticKey });
          const history = [...target.governance.history, snapshot(target)];
          if (history.length > MAX_HISTORY) throw failure('MEMORY_REVISION_LIMIT', '单条记忆修订历史已满');
          target.title = candidate.title;
          target.content = candidate.content;
          target.updatedAt = at;
          target.governance = sanitizeGovernance({ ...target.governance, status: 'confirmed', evidenceStatus: 'verified',
            revision: target.governance.revision + 1, history, evidenceHash: candidate.governance.evidenceHash,
            sourceHash: candidate.governance.sourceHash, source: candidate.governance.source, semanticKey: candidate.governance.semanticKey });
        }
      }
      const batchIds = new Set(batch.map(entry => entry.id));
      const updated = entries.map(entry => {
        if (!batchIds.has(entry.id)) return entry;
        if (action === 'approve' && entry.governance.reviewOperation === 'update') {
          const history = [...entry.governance.history, snapshot(entry)];
          if (history.length > MAX_HISTORY) throw failure('MEMORY_REVISION_LIMIT', '候选审核历史已满');
          entry.governance = sanitizeGovernance({ ...entry.governance, status: 'applied', revision: entry.governance.revision + 1,
            history, reviewedAt: at, reviewerSessionId, reviewDecision: decision });
        } else {
          entry.governance = transitionGovernance(entry, action === 'approve' ? 'confirmed' : 'rejected', { reviewedAt: at, reviewerSessionId });
        }
        entry.updatedAt = at;
        return entry;
      });
      await runGuard(options.guard);
      const saved = await persist(projectPath, { ...document, entries: updated });
      return reviewBatchView(batchId, saved.entries.filter(entry => entry.governance?.reviewBatchId === batchId), saved.entries);
    });
  }
  function reviewBatchView(batchId, entries, allEntries) {
    const governance = entries[0]?.governance;
    if (entries.length === 1 && governance?.reviewOperation === 'supersede') {
      const entry = entries[0];
      const prior = allEntries.find(target => target.id === governance.supersedes);
      const committed = entry.governance.reviewDecision === 'approved' ||
        (entry.governance.status !== 'candidate' && entry.governance.reviewDecision !== 'rejected');
      const status = committed ? 'superseded' : governance.reviewDecision === 'rejected' ? 'rejected' : 'awaiting_review';
      return { status, operation: 'deprecate', batchId, memoryId: governance.supersedes, replacementId: entry.id,
        authorSessionId: governance.authorSessionId, items: [publicEntry(entry)],
        ...(prior && status === 'awaiting_review' ? { prior: publicEntry(prior) } : {}),
        deprecated: committed && prior?.governance.status === 'deprecated' ? [publicEntry(prior)] : [],
        saved: committed && isCurrentMemory(entry) ? [publicEntry(entry)] : [], skipped: [] };
    }
    // 审核决定保存在条目上。自动确认可从当前状态或第一份确认快照恢复，后续编辑不改变提交结果。
    const confirmedSnapshot = entry => entry.governance.history.find(item => item.status === 'confirmed');
    const committed = entries.every(entry => entry.governance.reviewDecision === 'approved' || entry.governance.status === 'confirmed' || confirmedSnapshot(entry));
    const rejected = entries.every(entry => entry.governance.reviewDecision === 'rejected');
    const status = committed ? (entries.every(entry => entry.governance.reviewDecision === 'approved') ? 'approved' : 'saved') : rejected ? 'rejected' : 'awaiting_review';
    return { batchId, status, authorSessionId: governance?.authorSessionId,
      items: entries.map(publicEntry),
      updated: committed ? entries.filter(entry => entry.governance.reviewOperation === 'update')
        .map(entry => allEntries.find(target => target.id === entry.governance.targetMemoryId)).filter(Boolean).map(publicEntry) : [],
      saved: committed ? entries.filter(entry => entry.governance.reviewOperation !== 'update').map(entry => {
        const original = confirmedSnapshot(entry);
        return publicEntry(original ? { ...entry, title: original.title, content: original.content, updatedAt: original.updatedAt } : entry);
      }) : [],
      reviewerSessionId: governance?.reviewerSessionId, reviewedAt: governance?.reviewedAt, reviewDecision: governance?.reviewDecision };
  }
  async function getReviewBatch(owner, batchId, authorSessionId = owner?.sessionId, options = {}) {
    await runGuard(options.guard);
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    const document = await load(projectPath);
    const batch = document.entries.filter(entry => entry.governance?.reviewBatchId === batchId);
    if (!batch.length) {
      const entry = document.entries.find(item => item.governance.deprecation?.batchId === batchId);
      if (!entry) return null;
      const event = entry.governance.deprecation;
      if (event.actorSessionId !== authorSessionId) throw failure('MEMORY_REVIEW_FORBIDDEN', '弃用记录不属于当前会话');
      if (event.supersededBy) return { status: 'superseded', operation: 'deprecate', batchId, memoryId: entry.id,
        replacementId: event.supersededBy, deprecated: [publicEntry(entry)], saved: [], skipped: [] };
      return { status: 'deprecated', operation: 'deprecate', batchId, memoryId: entry.id, deprecated: [publicEntry(entry)], saved: [], skipped: [] };
    }
    if (batch.some(entry => entry.governance.authorSessionId !== authorSessionId)) throw failure('MEMORY_REVIEW_FORBIDDEN', '候选批次不属于当前会话');
    return reviewBatchView(batchId, batch, document.entries);
  }
  async function replace(owner, basis, entries, options = {}) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    if (!Array.isArray(entries)) throw failure('JSON_FILE_INVALID', 'entries 必须是数组');
    if (entries.length > MAX_ENTRIES) throw failure('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条`);
    return serialize(projectPath, async () => {
      await runGuard(options.guard);
      const document = await load(projectPath); assertStamp(projectPath, basis, document);
      const timestamp = new Date(now()).toISOString(); const oldById = new Map(document.entries.map(entry => [entry.id, entry])); const seen = new Set();
      const next = entries.map(entry => {
        if (!entry || typeof entry.id !== 'string' || !entry.id || seen.has(entry.id)) throw failure('JSON_FILE_INVALID', 'entries 含无效或重复 ID');
        seen.add(entry.id);
        const previous = oldById.get(entry.id); const title = typeof entry.title === 'string' ? entry.title : ''; const content = typeof entry.content === 'string' ? entry.content : '';
        const unchanged = previous && previous.title === title && previous.content === content;
        if (unchanged) return previous;
        if (previous && !isRecallable(document.entries, previous)) throw failure('MEMORY_STATUS_INVALID');
        assertNotRevoked(document.entries, { content, semanticKey: previous?.governance.semanticKey });
        assertNotDeprecated(document.entries, content);
        const governance = previous ? reviseGovernance(previous) : initialGovernance(null);
        return { id: entry.id, title, content, createdAt: previous?.createdAt ?? (typeof entry.createdAt === 'string' ? entry.createdAt : timestamp),
          updatedAt: timestamp, governance };
      });
      await runGuard(options.guard);
      const saved = await persist(projectPath, { ...document, entries: next });
      return { after: { entries: saved.entries.map(publicEntry), stamp: stampFor(projectPath, saved), refs: {} } };
    });
  }
  async function resolveScope(owner) {
    const projectPath = owner?.projectPath;
    if (!projectPath) throw failure('JSON_FILE_NO_PROJECT', '缺少项目路径');
    const binding = bindingOf(projectPath); return { scopeId: binding.identity, binding };
  }
  async function health({ force = false } = {}) {
    const cached = healthCache.get('local');
    if (!force && cached && now() - cached.at < 5000) return { ok: cached.ok, code: cached.code };
    const ok = available; const code = ok ? null : 'JSON_FILE_UNAVAILABLE';
    healthCache.set('local', { ok, code, at: now() }); return { ok, code };
  }
  const wrap = (method, optionsIndex, write) => (...args) => {
    const options = args[optionsIndex] ?? {};
    return executor.run(pathKey(args[0]?.projectPath), options, write, () => method(...args));
  };
  return { read: wrap(read, 2, false), append: wrap(append, 3, true), mutate: wrap(mutate, 4, true),
    revoke: wrap(revoke, 3, true), deprecate: wrap(deprecate, 3, true), restore: wrap(restore, 3, true),
    reviewBatch: wrap(reviewBatch, 5, true), getReviewBatch: wrap(getReviewBatch, 3, false), replace: wrap(replace, 3, true),
    resolveScope, health, filePath: joinPath, available,
    diagnostics: () => ({ ...executor.status(), cacheBytes, cacheEntries: cache.size, cacheHits, parses }) };
}

module.exports = { createJsonFileBackend, pathKey, memoryPath, SCHEMA_VERSION };
