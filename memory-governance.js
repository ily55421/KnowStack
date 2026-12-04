'use strict';
const SCHEMA_VERSION = 3;
const MAX_HISTORY = 100;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const STATUSES = new Set(['unverified', 'candidate', 'confirmed', 'rejected', 'revoked', 'applied', 'deprecated']);
const EVIDENCE_STATUSES = new Set(['verified', 'missing', 'unverified']);
const REVOKE_SCOPES = new Set(['record', 'topic']);
const HASH = /^[a-f0-9]{64}$/i;
const SOURCE_FIELDS = new Set(['sessionId', 'turnId', 'invocationTurnId', 'offset', 'messageLength']);
const fail = (code, message) => Object.assign(new Error(message || code), { code });
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);

function sanitizeSource(value) {
  if (value === undefined) return undefined;
  if (!isObject(value) || Object.keys(value).some(key => !SOURCE_FIELDS.has(key)) || typeof value.sessionId !== 'string' || !value.sessionId ||
      !Number.isSafeInteger(value.offset) || value.offset < 0 || !Number.isSafeInteger(value.messageLength) || value.messageLength < value.offset) {
    throw fail('JSON_FILE_INVALID', 'memory.json 含无效证据来源定位');
  }
  const source = { sessionId: value.sessionId, offset: value.offset, messageLength: value.messageLength };
  for (const key of ['turnId', 'invocationTurnId']) if (value[key] !== undefined) {
    if (typeof value[key] !== 'string' || !value[key]) throw fail('JSON_FILE_INVALID', 'memory.json 含无效证据来源轮次');
    source[key] = value[key];
  }
  return source;
}
function requiredString(value, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw fail('JSON_FILE_INVALID', 'memory.json 含无效弃用字段');
  return value;
}
function sanitizeProof(value) {
  if (!isObject(value) || Object.keys(value).some(key => !['evidenceHash', 'sourceHash', 'source'].includes(key)) ||
      typeof value.evidenceHash !== 'string' || !HASH.test(value.evidenceHash) ||
      typeof value.sourceHash !== 'string' || !HASH.test(value.sourceHash) || !value.source) throw fail('JSON_FILE_INVALID', '弃用证据无效');
  return { evidenceHash: value.evidenceHash.toLowerCase(), sourceHash: value.sourceHash.toLowerCase(), source: sanitizeSource(value.source) };
}
function sanitizeDeprecation(value) {
  if (!isObject(value) || Object.keys(value).some(key => !['at', 'reason', 'priorStatus', 'priorRevision', 'proof', 'actorSessionId', 'batchId', 'supersededBy'].includes(key)) ||
      !['confirmed', 'unverified'].includes(value.priorStatus) || !Number.isSafeInteger(value.priorRevision) || value.priorRevision < 1) {
    throw fail('JSON_FILE_INVALID', 'memory.json 含无效弃用记录');
  }
  return { at: requiredString(value.at), reason: requiredString(value.reason, 300), priorStatus: value.priorStatus, priorRevision: value.priorRevision,
    actorSessionId: requiredString(value.actorSessionId), batchId: requiredString(value.batchId),
    ...(value.proof !== undefined ? { proof: sanitizeProof(value.proof) } : {}),
    ...(value.supersededBy !== undefined ? { supersededBy: requiredString(value.supersededBy) } : {}) };
}
const isCurrentMemory = entry => !!entry && ['unverified', 'confirmed'].includes(entry.governance?.status ?? 'unverified');
function sanitizeSnapshot(item) {
  const allowed = new Set(['revision', 'title', 'content', 'updatedAt', 'status', 'evidenceStatus', 'semanticKey', 'evidenceHash', 'sourceHash', 'source', 'deprecation']);
  if (!isObject(item) || Object.keys(item).some(key => !allowed.has(key)) || !Number.isSafeInteger(item.revision) || item.revision < 1 ||
      typeof item.title !== 'string' || typeof item.content !== 'string' || typeof item.updatedAt !== 'string' ||
      !STATUSES.has(item.status) || !EVIDENCE_STATUSES.has(item.evidenceStatus)) throw fail('JSON_FILE_INVALID', 'memory.json 含无效修订历史');
  const result = { revision: item.revision, title: item.title, content: item.content, updatedAt: item.updatedAt,
    status: item.status, evidenceStatus: item.evidenceStatus };
  if (item.semanticKey !== undefined) {
    if (typeof item.semanticKey !== 'string' || !item.semanticKey.trim() || item.semanticKey.length > 128) throw fail('JSON_FILE_INVALID', 'memory.json 含无效历史语义键');
    result.semanticKey = item.semanticKey.trim();
  }
  for (const field of ['evidenceHash', 'sourceHash']) if (item[field] !== undefined) {
    if (typeof item[field] !== 'string' || !HASH.test(item[field])) throw fail('JSON_FILE_INVALID', 'memory.json 含无效历史证据哈希');
    result[field] = item[field].toLowerCase();
  }
  const source = sanitizeSource(item.source);
  if (source) result.source = source;
  if (item.deprecation !== undefined) result.deprecation = sanitizeDeprecation(item.deprecation);
  return result;
}
function sanitizeGovernance(value, legacy = false) {
  if (value === undefined && legacy) return { status: 'unverified', evidenceStatus: 'missing', revision: 1, history: [] };
  const allowed = new Set(['status', 'evidenceStatus', 'revision', 'history', 'semanticKey', 'assertion', 'evidenceHash', 'sourceHash', 'source',
    'revokeScope', 'revokedAt', 'revokeReason', 'revokeEvidenceHash', 'revokeSourceHash', 'revokeSource', 'reviewBatchId',
    'authorSessionId', 'authorTurnId', 'reviewedAt', 'reviewerSessionId', 'reviewDecision', 'reviewOperation', 'targetMemoryId', 'conflictsWith', 'rejectedAt',
    'deprecation', 'supersedes', 'replacement']);
  if (!isObject(value) || Object.keys(value).some(key => !allowed.has(key)) || !STATUSES.has(value.status) || !EVIDENCE_STATUSES.has(value.evidenceStatus) ||
      !Number.isSafeInteger(value.revision) || value.revision < 1 || !Array.isArray(value.history) || value.history.length > MAX_HISTORY) {
    throw fail('JSON_FILE_INVALID', 'memory.json 含无效治理元数据');
  }
  const result = { status: value.status, evidenceStatus: value.evidenceStatus, revision: value.revision, history: value.history.map(sanitizeSnapshot) };
  if (value.assertion !== undefined) {
    if (!['explicit', 'inferred'].includes(value.assertion)) throw fail('JSON_FILE_INVALID', 'memory.json 含无效断言类别');
    result.assertion = value.assertion;
  }
  if (value.semanticKey !== undefined) {
    if (typeof value.semanticKey !== 'string' || !value.semanticKey.trim() || value.semanticKey.length > 128) throw fail('JSON_FILE_INVALID', 'memory.json 含无效语义键');
    result.semanticKey = value.semanticKey.trim();
  }
  for (const field of ['evidenceHash', 'sourceHash', 'revokeEvidenceHash', 'revokeSourceHash']) if (value[field] !== undefined) {
    if (typeof value[field] !== 'string' || !HASH.test(value[field])) throw fail('JSON_FILE_INVALID', 'memory.json 含无效证据哈希');
    result[field] = value[field].toLowerCase();
  }
  for (const field of ['source', 'revokeSource']) {
    const source = sanitizeSource(value[field]);
    if (source) result[field] = source;
  }
  for (const field of ['reviewBatchId', 'authorSessionId', 'authorTurnId', 'reviewedAt', 'reviewerSessionId', 'rejectedAt']) if (value[field] !== undefined) {
    if (typeof value[field] !== 'string' || !value[field]) throw fail('JSON_FILE_INVALID', `memory.json 含无效治理字段 ${field}`);
    result[field] = value[field];
  }
  if (value.reviewDecision !== undefined) {
    if (!['approved', 'rejected'].includes(value.reviewDecision)) throw fail('JSON_FILE_INVALID', 'memory.json 含无效审核决定');
    result.reviewDecision = value.reviewDecision;
  }
  if (value.reviewOperation !== undefined) {
    if (!['append', 'update', 'supersede'].includes(value.reviewOperation)) throw fail('JSON_FILE_INVALID', 'memory.json 含无效审核操作');
    result.reviewOperation = value.reviewOperation;
  }
  if (value.targetMemoryId !== undefined) {
    if (typeof value.targetMemoryId !== 'string' || !value.targetMemoryId) throw fail('JSON_FILE_INVALID', 'memory.json 含无效审核目标记忆 ID');
    result.targetMemoryId = value.targetMemoryId;
  }
  if (value.conflictsWith !== undefined) {
    if (!Array.isArray(value.conflictsWith) || value.conflictsWith.some(id => typeof id !== 'string' || !id)) throw fail('JSON_FILE_INVALID', 'memory.json 含无效冲突引用');
    result.conflictsWith = [...new Set(value.conflictsWith)];
  }
  if (['candidate', 'confirmed', 'rejected'].includes(value.status) &&
      (value.evidenceStatus !== 'verified' || !result.evidenceHash || !result.sourceHash || !result.source)) {
    throw fail('JSON_FILE_INVALID', '候选或确认状态必须有经过验证的提交证据');
  }
  if (value.status === 'candidate' && (!result.reviewBatchId || !result.authorSessionId)) throw fail('JSON_FILE_INVALID', '候选状态必须有来源会话和审核批次');
  if (value.status === 'confirmed' && value.reviewDecision === 'approved' && (!result.reviewedAt || !result.reviewerSessionId)) throw fail('JSON_FILE_INVALID', '审核确认状态缺少审核记录');
  if (value.status === 'rejected' && (!result.rejectedAt || !result.reviewedAt || !result.reviewerSessionId || result.reviewDecision !== 'rejected')) throw fail('JSON_FILE_INVALID', '拒绝候选状态缺少审核记录');
  if (value.status === 'applied' && (value.evidenceStatus !== 'verified' || result.reviewOperation !== 'update' || !result.targetMemoryId ||
      !result.reviewBatchId || !result.authorSessionId || !result.reviewedAt || !result.reviewerSessionId || result.reviewDecision !== 'approved')) {
    throw fail('JSON_FILE_INVALID', '已应用的更新提案缺少目标或审核记录');
  }
  if (value.reviewOperation === 'update' && !result.targetMemoryId) throw fail('JSON_FILE_INVALID', '更新提案缺少目标记忆 ID');
  if (value.deprecation !== undefined) result.deprecation = sanitizeDeprecation(value.deprecation);
  if (value.status === 'deprecated' && !result.deprecation) throw fail('JSON_FILE_INVALID', '弃用状态缺少审计记录');
  if (value.supersedes !== undefined) result.supersedes = requiredString(value.supersedes);
  if (value.replacement !== undefined) {
    const data = value.replacement;
    if (!isObject(data) || Object.keys(data).some(key => !['targetRevision', 'targetHash', 'reason', 'proof'].includes(key)) ||
        !Number.isSafeInteger(data.targetRevision) || data.targetRevision < 1 || typeof data.targetHash !== 'string' || !HASH.test(data.targetHash)) {
      throw fail('JSON_FILE_INVALID', '替代提案缺少原目标修订或快照');
    }
    result.replacement = { targetRevision: data.targetRevision, targetHash: data.targetHash, reason: requiredString(data.reason, 300), proof: sanitizeProof(data.proof) };
  }
  if (value.reviewOperation === 'supersede' && (!result.supersedes || !result.replacement || !result.reviewBatchId || !result.authorSessionId)) {
    throw fail('JSON_FILE_INVALID', '替代记录缺少旧条目、证据或批次');
  }
  if (value.status === 'revoked') {
    if (typeof value.revokedAt !== 'string' || typeof value.revokeReason !== 'string' || !result.revokeEvidenceHash || !result.revokeSourceHash || !result.revokeSource || !REVOKE_SCOPES.has(value.revokeScope)) {
      throw fail('JSON_FILE_INVALID', '撤回墓碑缺少经核验的撤回证据');
    }
    result.revokedAt = value.revokedAt; result.revokeReason = value.revokeReason; result.revokeScope = value.revokeScope;
  }
  if (result.evidenceStatus === 'verified' && (!result.evidenceHash || !result.sourceHash || !result.source)) throw fail('JSON_FILE_INVALID', '已验证证据缺少哈希或来源定位');
  return result;
}
function initialGovernance(entry) {
  if (entry?.governance !== undefined) return sanitizeGovernance(entry.governance);
  return { status: 'unverified', evidenceStatus: 'missing', revision: 1, history: [] };
}
function snapshot(entry) {
  const governance = sanitizeGovernance(entry.governance, true);
  return sanitizeSnapshot({ revision: governance.revision, title: entry.title, content: entry.content,
    updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : new Date(0).toISOString(), status: governance.status, evidenceStatus: governance.evidenceStatus,
    ...(governance.semanticKey ? { semanticKey: governance.semanticKey } : {}), ...(governance.evidenceHash ? { evidenceHash: governance.evidenceHash } : {}),
    ...(governance.deprecation ? { deprecation: governance.deprecation } : {}),
    ...(governance.sourceHash ? { sourceHash: governance.sourceHash } : {}), ...(governance.source ? { source: governance.source } : {}) });
}
function reviseGovernance(entry, patch = {}) {
  const current = sanitizeGovernance(entry.governance, true);
  if (current.status === 'revoked') throw fail('MEMORY_REVOKED', '已撤回的记忆不能通过普通修改恢复。');
  if (current.status === 'deprecated') throw fail('MEMORY_STATUS_INVALID', '请先通过人工入口恢复弃用记忆。');
  if (current.history.length >= MAX_HISTORY) throw fail('MEMORY_REVISION_LIMIT', `单条记忆修订历史最多 ${MAX_HISTORY} 条`);
  const next = { ...current, status: patch.status ?? 'unverified', evidenceStatus: patch.evidenceStatus ?? 'unverified',
    revision: current.revision + 1, history: [...current.history, snapshot(entry)] };
  if (patch.evidence) Object.assign(next, { evidenceHash: patch.evidence.evidenceHash, sourceHash: patch.evidence.sourceHash, source: patch.evidence.source });
  if (patch.semanticKey) next.semanticKey = patch.semanticKey;
  if (patch.assertion) next.assertion = patch.assertion;
  if (patch.reviewBatchId) next.reviewBatchId = patch.reviewBatchId;
  if (patch.authorSessionId) next.authorSessionId = patch.authorSessionId;
  if (patch.authorTurnId) next.authorTurnId = patch.authorTurnId;
  if (patch.conflictsWith) next.conflictsWith = [...patch.conflictsWith];
  return sanitizeGovernance(next);
}
function transitionGovernance(entry, status, patch = {}) {
  const current = sanitizeGovernance(entry.governance, true);
  if (current.status !== 'candidate' || !['confirmed', 'rejected'].includes(status)) throw fail('MEMORY_STATUS_INVALID', '仅可审核待确认候选。');
  if (current.history.length >= MAX_HISTORY) throw fail('MEMORY_REVISION_LIMIT', `单条记忆修订历史最多 ${MAX_HISTORY} 条`);
  const next = { ...current, status, revision: current.revision + 1, history: [...current.history, snapshot(entry)],
    reviewedAt: patch.reviewedAt, reviewerSessionId: patch.reviewerSessionId, reviewDecision: status === 'confirmed' ? 'approved' : 'rejected' };
  if (status === 'rejected') next.rejectedAt = patch.reviewedAt;
  return sanitizeGovernance(next);
}
function deprecateGovernance(entry, event, semanticKey) {
  const current = sanitizeGovernance(entry.governance, true);
  if (!isCurrentMemory(entry)) throw fail('MEMORY_STATUS_INVALID');
  if (current.history.length >= MAX_HISTORY) throw fail('MEMORY_REVISION_LIMIT');
  return sanitizeGovernance({ ...current, status: 'deprecated', semanticKey, revision: current.revision + 1,
    history: [...current.history, snapshot(entry)], deprecation: { ...event, priorStatus: current.status, priorRevision: current.revision } });
}
function restoreGovernance(entry) {
  const current = sanitizeGovernance(entry.governance);
  if (current.status !== 'deprecated') throw fail('MEMORY_STATUS_INVALID');
  if (current.history.length >= MAX_HISTORY) throw fail('MEMORY_REVISION_LIMIT');
  const { deprecation, ...rest } = current;
  return sanitizeGovernance({ ...rest, status: deprecation.priorStatus, revision: current.revision + 1,
    history: [...current.history, snapshot(entry)] });
}
function revokeGovernance(entry, scope, reason, evidence, at, semanticKey) {
  const current = sanitizeGovernance(entry.governance, true);
  if (!REVOKE_SCOPES.has(scope)) throw fail('MEMORY_REVOKE_SCOPE_INVALID', '撤回范围必须是 record 或 topic。');
  if (current.status === 'revoked') return current;
  if (current.history.length >= MAX_HISTORY) throw fail('MEMORY_REVISION_LIMIT', `单条记忆修订历史最多 ${MAX_HISTORY} 条`);
  return sanitizeGovernance({ ...current, ...(semanticKey ? { semanticKey } : {}), status: 'revoked', revision: current.revision + 1,
    history: [...current.history, snapshot(entry)], revokedAt: at, revokeReason: reason, revokeScope: scope,
    revokeEvidenceHash: evidence.evidenceHash, revokeSourceHash: evidence.sourceHash, revokeSource: evidence.source });
}
module.exports = { SCHEMA_VERSION, MAX_HISTORY, MAX_FILE_BYTES, STATUSES, EVIDENCE_STATUSES, REVOKE_SCOPES, isCurrentMemory,
  sanitizeSource, sanitizeSnapshot, sanitizeGovernance, initialGovernance, snapshot, reviseGovernance, transitionGovernance, revokeGovernance,
  deprecateGovernance, restoreGovernance };
