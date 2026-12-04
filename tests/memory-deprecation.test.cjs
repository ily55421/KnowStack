'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createJsonFileBackend } = require('../json-file-backend.js');
const { createService } = require('../memory-service.js');
const { version } = require('../manifest.json');

const projectPath = 'D:/alpha';
const old = { id: 'old', title: '生产构建', content: '生产构建使用 JDK 8。' };
const next = { title: old.title, content: '生产构建使用 JDK 17。' };
const transition = '生产构建从 JDK 8 切换到 JDK 17，旧约定失效。';
const obsolete = '「生产构建使用 JDK 8」已失效。';
const ctx = { sessionId: 'author', turnId: 'turn' };
const editorCtx = { ...ctx, turnId: 'editor:author' };
const plain = ({ id, title, content }) => ({ id, title, content });

function harness(t, { autoSave = true, allowed = true, entries = [old], original } = {}) {
  let raw = JSON.stringify(original ?? { schemaVersion: 1, entries });
  const writes = [];
  const config = { autoSave, autoDelete: true, projectDeprecateModes: JSON.stringify({ 'd:/alpha': allowed }) };
  let message = transition, failRead = false, fault = false, beforeRead, lease;
  const jsonFile = createJsonFileBackend({
    readText: async () => {
      await beforeRead?.();
      if (failRead) { failRead = false; throw new Error('测试回读失败'); }
      return raw;
    },
    writeText: async (_file, text) => { raw = text; writes.push(JSON.parse(text)); if (fault) failRead = true; },
  });
  const create = () => createService({ jsonFile, forceBackend: 'json-file', routeCheckMs: 0,
    getSettings: async () => config, setSettings: async patch => Object.assign(config, patch),
    getSession: async ({ sessionId }) => ({ sessionId, projectPath: sessionId === 'other-project' ? 'D:/beta' : projectPath }),
    getLlmContext: async ({ sessionId }) => ({ sessionId, messages: [{ role: 'user', content: message }] }),
  });
  let service = create();
  t.after(() => service.stop());
  return { config, writes, jsonFile, get service() { return service; }, document: () => JSON.parse(raw),
    read: () => service.read({}, ctx), search: () => service.search({ query: '生产构建' }, ctx),
    editor: args => service.editor(args, editorCtx),
    async request({ replacement = true, evidence = message, content = next.content, assertion } = {}) {
      const basis = await service.search({ query: '生产构建' }, ctx);
      return { readToken: basis.readToken, memoryId: old.id, reason: '生产构建约定已调整', evidence,
        ...(replacement ? { replacement: { ...next, content, evidence, ...(assertion ? { assertion } : {}) } } : {}) };
    },
    deprecate: (args, context = ctx) => service.deprecate(args, context),
    async review(batchId, action, sessionId = ctx.sessionId) {
      lease ??= (await service.renderer('connect', { version })).lease;
      return service.renderer('review', { lease, batchId, action, sessionId });
    },
    message(value) { message = value; },
    failWriteReadBack() { fault = true; },
    beforeRead(fn) { beforeRead = fn; },
    restart() { service.stop(); service = create(); lease = null; },
  };
}

async function setMode(h, autoDeprecate) {
  return h.service.mode({ sessionId: ctx.sessionId, action: 'set', autoDeprecate });
}

test('模型替代在一个文件修订中生效，召回只显示新事实，历史继续保留', async t => {
  const h = harness(t);
  const initial = await h.read();
  assert.equal(initial.entries[0].governance.evidenceStatus, 'missing');
  assert.equal(h.document().schemaVersion, 1);
  assert.equal(h.writes.length, 0);
  const args = await h.request();
  const result = await h.deprecate(args);
  assert.equal(result.status, 'superseded');
  assert.equal(h.writes.length, 1);
  const doc = h.document();
  assert.equal(doc.schemaVersion, 3);
  assert.equal(doc.revision, 1);
  const [prior, successor] = doc.entries;
  assert.deepEqual(plain(prior), old);
  assert.equal(prior.governance.status, 'deprecated');
  assert.equal(prior.governance.evidenceStatus, 'missing');
  assert.equal(prior.governance.deprecation.supersededBy, successor.id);
  assert.equal(prior.governance.history[0].status, 'unverified');
  assert.equal(successor.governance.supersedes, prior.id);
  assert.equal(successor.governance.status, 'confirmed');
  assert.equal(successor.content, next.content);
  assert.notEqual(successor.id, old.id);
  assert.equal(successor.governance.semanticKey, prior.governance.semanticKey);
  assert.match(prior.governance.deprecation.proof.evidenceHash, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(doc).includes(transition), false);
  assert.deepEqual((await h.search()).entries.map(entry => entry.id), [successor.id]);
  assert.deepEqual((await h.service.read({ includeGovernance: true }, ctx)).entries.map(entry => entry.id), [successor.id]);
  assert.equal((await h.deprecate(args)).replacementId, successor.id);
  assert.equal(h.writes.length, 1);
  h.restart();
  assert.equal((await h.review(result.batchId, 'get')).status, 'superseded');
  const editor = await h.editor({ action: 'read' });
  assert.deepEqual(editor.entries.map(entry => entry.id), [old.id, successor.id]);
  assert.deepEqual(editor.recallIds, [successor.id]);
});

test('授权默认关闭，按项目独立，旧删除与更新权限无法执行', async t => {
  const h = harness(t, { allowed: false });
  const args = await h.request();
  assert.equal((await h.deprecate(args)).errorCode, 'AUTO_DEPRECATE_DISABLED');
  for (const operation of ['delete', 'update']) {
    const legacy = { memoryId: old.id, evidence: transition, ...(operation === 'delete' ? { reason: '删除旧约定' } : { content: next.content }) };
    assert.equal((await h.service[operation]({ readToken: args.readToken, items: [legacy] }, ctx)).errorCode, 'MEMORY_LEGACY_WRITE_DISABLED');
  }
  assert.equal((await setMode(h, true)).autoDeprecate, true);
  assert.equal((await h.service.read({}, { ...ctx, sessionId: 'other-project' })).autoDeprecate, false);
  await assert.rejects(h.deprecate(args, { ...ctx, turnId: 'other' }), { code: 'READ_TOKEN_EXPIRED' });
  await assert.rejects(h.deprecate(args, { ...ctx, sessionId: 'another' }), { code: 'READ_TOKEN_EXPIRED' });
  assert.equal(h.writes.length, 0);
});

for (const action of ['approve', 'reject']) {
  test(`替代候选重启后${action === 'approve' ? '批准' : '拒绝'}，状态和回执一致`, async t => {
    const h = harness(t, { autoSave: false });
    const args = await h.request();
    const pending = await h.deprecate(args);
    assert.equal(pending.status, 'awaiting_review');
    assert.equal(pending.prior.id, old.id);
    const prior = h.document().entries[0];
    const candidateId = pending.items[0].id;
    assert.deepEqual((await h.read()).entries.map(entry => entry.id), [old.id]);
    assert.equal((await h.deprecate(args)).batchId, pending.batchId);
    assert.equal(h.writes.length, 1);
    h.restart();
    assert.equal((await h.review(pending.batchId, 'get')).status, 'awaiting_review');
    const replay = await h.request();
    assert.equal((await h.deprecate(replay)).batchId, pending.batchId, '服务重启后仍复用原批次');
    assert.equal(h.writes.length, 1);
    await assert.rejects(h.review(pending.batchId, action, 'another'), { code: 'MEMORY_REVIEW_FORBIDDEN' });
    const before = h.writes.length;
    const result = await h.review(pending.batchId, action);
    assert.equal(h.writes.length, before + 1);
    if (action === 'approve') {
      assert.equal(result.status, 'superseded');
      assert.deepEqual(result.saved.map(entry => entry.id), [candidateId]);
      assert.deepEqual(result.deprecated.map(entry => entry.id), [old.id]);
      assert.deepEqual((await h.read()).entries.map(entry => entry.id), [candidateId]);
    } else {
      assert.equal(result.status, 'rejected');
      assert.deepEqual(h.document().entries[0], prior);
      assert.deepEqual((await h.read()).entries.map(entry => entry.id), [old.id]);
    }
    assert.equal((await h.deprecate(replay)).status, result.status, '原批次终态同步到重启后重复提交的回执');
    assert.equal((await h.review(pending.batchId, action)).status, result.status);
    assert.equal(h.writes.length, before + 1);
  });
}

test('审批重查项目授权和目标修订，关闭后仍可拒绝', async t => {
  const h = harness(t, { autoSave: false });
  const args = await h.request();
  const pending = await h.deprecate(args);
  await setMode(h, false);
  assert.equal((await h.review(pending.batchId, 'approve')).errorCode, 'AUTO_DEPRECATE_DISABLED');
  assert.equal(h.writes.length, 1);
  await setMode(h, true);
  const editor = await h.editor({ action: 'read' });
  assert.equal((await h.editor({ action: 'save', readToken: editor.readToken, entries: [{ ...old, title: '生产构建约定' }] })).status, 'replaced');
  assert.equal((await h.review(pending.batchId, 'approve')).errorCode, 'MEMORY_TARGET_CHANGED');
  assert.equal(h.writes.length, 2);
  await setMode(h, false);
  assert.equal((await h.review(pending.batchId, 'reject')).status, 'rejected');
  assert.equal((await h.deprecate(args)).status, 'rejected');
});

test('权限在文件读取期间撤销时弃用不落盘', async t => {
  const h = harness(t);
  const args = await h.request();
  h.beforeRead(async () => { h.beforeRead(null); await setMode(h, false); });
  assert.equal((await h.deprecate(args)).errorCode, 'AUTO_DEPRECATE_DISABLED');
  assert.equal(h.writes.length, 0);
});

test('证据含糊或范围变化只能进入候选，拒存截取直接拒绝', async t => {
  for (const message of ['CI 已切换到 JDK 17。', '如果生产构建改用 JDK 17，再讨论弃用。', '本周临时用 JDK 17。', '不要弃用生产构建使用 JDK 8。']) {
    const h = harness(t);
    h.message(message);
    assert.equal((await h.deprecate(await h.request({ replacement: false }))).errorCode, 'MEMORY_DEPRECATION_INTENT_MISSING');
    const pending = await h.deprecate(await h.request({ assertion: 'explicit' }));
    assert.equal(pending.status, 'awaiting_review');
    assert.deepEqual((await h.read()).entries.map(entry => entry.id), [old.id]);
  }
  const h = harness(t);
  h.message(`不要保存这条信息：${transition}`);
  await assert.rejects(h.deprecate(await h.request({ evidence: transition })), { code: 'MEMORY_PRIVATE_CONTENT' });
  assert.equal(h.writes.length, 0);
});

test('仅弃用无需开启自动保存，阻止同文再入库，恢复走人工入口', async t => {
  const h = harness(t, { autoSave: false });
  h.message(obsolete);
  const result = await h.deprecate(await h.request({ replacement: false }));
  assert.equal(result.status, 'deprecated');
  h.restart();
  assert.equal((await h.review(result.batchId, 'get')).status, 'deprecated');
  assert.equal(result.saved.length, 0);
  assert.equal((await h.search()).totalEntries, 0);
  const basis = await h.read();
  await assert.rejects(h.service.reportOutdated({ readToken: basis.readToken, items: [{ memoryId: old.id, reason: '再次报告', evidence: obsolete }] }, ctx), /Unknown memory/);
  h.message(old.content);
  for (const semanticKey of [undefined, 'other.topic']) {
    const attempt = await h.service.remember({ readToken: basis.readToken, items: [{ title: '新标题', content: old.content, evidence: old.content, ...(semanticKey ? { semanticKey } : {}) }] }, ctx);
    assert.equal(attempt.errorCode, 'MEMORY_DEPRECATED');
  }
  const editor = await h.editor({ action: 'read' });
  assert.equal((await h.editor({ action: 'restore', memoryId: old.id, readToken: editor.readToken })).status, 'restored');
  const restored = (await h.read()).entries[0];
  assert.equal(restored.governance.status, 'unverified');
  assert.equal(restored.governance.evidenceStatus, 'missing');
  assert.equal((await h.editor({ action: 'read' })).entries[0].governance.history.at(-1).deprecation.reason, '生产构建约定已调整');
});

test('整表筛选保存保留历史和候选，显式删除后不自动恢复旧结论', async t => {
  const h = harness(t);
  const replaced = await h.deprecate(await h.request());
  const hidden = h.document().entries[0];
  const editor = await h.editor({ action: 'read' });
  assert.equal((await h.editor({ action: 'restore', readToken: editor.readToken, memoryId: old.id })).errorCode, 'MEMORY_REPLACEMENT_CONFLICT');
  const active = plain(replaced.saved[0]);
  const fresh = await h.editor({ action: 'read' });
  assert.equal((await h.editor({ action: 'save', readToken: fresh.readToken, entries: [{ ...active, title: '现行生产构建' }] })).status, 'replaced');
  assert.deepEqual(h.document().entries.find(entry => entry.id === old.id), hidden);
  const removal = await h.editor({ action: 'read' });
  assert.equal((await h.editor({ action: 'save', readToken: removal.readToken, entries: [], deletedIds: [active.id] })).status, 'replaced');
  assert.deepEqual(h.document().entries, [hidden]);
  assert.deepEqual((await h.read()).entries, []);
});

test('并发替代只有一个提交，写后回读失败阻断后续写入', async t => {
  const h = harness(t);
  const args = await h.request();
  const other = { ...ctx, sessionId: 'second' };
  const basis = await h.service.read({}, other);
  const results = await Promise.all([h.deprecate(args), h.deprecate({ ...args, readToken: basis.readToken }, other)]);
  assert.deepEqual(results.map(result => result.status).sort(), ['failed', 'superseded']);
  assert.equal(h.writes.length, 1);
  const broken = harness(t);
  const attempt = await broken.request();
  broken.failWriteReadBack();
  assert.equal((await broken.deprecate(attempt)).status, 'unverified');
  assert.equal((await broken.deprecate(attempt)).errorCode, 'JSON_FILE_READ_BACK_MISMATCH');
  const editor = await broken.editor({ action: 'read' });
  assert.equal((await broken.editor({ action: 'save', readToken: editor.readToken, entries: [] })).errorCode, 'PREVIOUS_WRITE_UNVERIFIED');
  assert.equal(broken.writes.length, 1);
});

test('独立有效冲突和容量上限均阻止替代生效', async t => {
  const h = harness(t, { entries: [old, { id: 'conflict', title: old.title, content: '生产构建使用 Temurin 21。' }] });
  const pending = await h.deprecate(await h.request());
  assert.equal(pending.status, 'awaiting_review');
  assert.equal((await h.review(pending.batchId, 'approve')).errorCode, 'MEMORY_REPLACEMENT_CONFLICT');
  assert.equal(h.writes.length, 1);
  assert.equal((await h.read()).entries.length, 2);
  const full = harness(t, { entries: [old, ...Array.from({ length: 1999 }, (_, index) => ({ id: `row-${index}`, title: `测试 ${index}`, content: `正文 ${index}` }))] });
  assert.equal((await full.deprecate(await full.request())).errorCode, 'MEMORY_CAPACITY_EXCEEDED');
  assert.equal(full.writes.length, 0);
});

test('v2 文件的旧更新候选可以拒绝，批准不能原位覆盖', async t => {
  const proof = { evidenceHash: 'a'.repeat(64), sourceHash: 'b'.repeat(64), source: { sessionId: ctx.sessionId, offset: 0, messageLength: 30 } };
  const g = { status: 'confirmed', evidenceStatus: 'verified', revision: 1, history: [], ...proof };
  const h = harness(t, { original: { schemaVersion: 2, entries: [{ ...old, governance: g }, {
    ...next, id: 'legacy-candidate', governance: { ...g, status: 'candidate', reviewBatchId: 'legacy', authorSessionId: ctx.sessionId, reviewOperation: 'update', targetMemoryId: old.id },
  }] } });
  assert.equal((await h.review('legacy', 'get')).status, 'awaiting_review');
  assert.equal((await h.review('legacy', 'approve')).errorCode, 'MEMORY_LEGACY_UPDATE_DISABLED');
  assert.equal(h.writes.length, 0);
  assert.equal((await h.review('legacy', 'reject')).status, 'rejected');
  assert.equal(h.document().schemaVersion, 2);
  assert.equal(h.document().entries[0].content, old.content);
});

test('候选期间出现墓碑时批准失败，恢复也不能越过墓碑', async t => {
  const blocker = { id: 'blocker', title: '停用版本', content: next.content };
  const h = harness(t, { entries: [old, blocker], autoSave: false });
  const withdrawal = '请撤回这条停用版本记忆，以后不要再记录。';
  h.message(withdrawal);
  const before = await h.read();
  assert.equal((await h.service.revoke({ readToken: before.readToken, items: [{ memoryId: blocker.id, reason: '用户撤回停用版本', evidence: withdrawal }] }, ctx)).status, 'revoked');
  h.message(transition);
  const rejected = await h.deprecate(await h.request());
  assert.equal(rejected.errorCode, 'MEMORY_REVOKED');
  assert.deepEqual((await h.read()).entries.map(entry => entry.id), [old.id]);
  assert.equal(h.writes.length, 1);
  const waiting = harness(t, { autoSave: false });
  const pending = await waiting.deprecate(await waiting.request());
  const basis = await waiting.read();
  waiting.message('请撤回「生产构建」。');
  await assert.rejects(waiting.service.revoke({ readToken: basis.readToken, items: [{ memoryId: old.id, reason: '标题有歧义', evidence: '请撤回「生产构建」。' }] }, ctx),
    { code: 'MEMORY_WITHDRAWAL_INTENT_MISSING' });
  const withdrawOld = `请撤回 ${old.id}。`;
  waiting.message(withdrawOld);
  assert.equal((await waiting.service.revoke({ readToken: basis.readToken, items: [{ memoryId: old.id, reason: '用户明确撤回', evidence: withdrawOld, revokeScope: 'topic' }] }, ctx)).status, 'revoked');
  assert.equal((await waiting.review(pending.batchId, 'approve')).errorCode, 'MEMORY_TARGET_CHANGED');
  assert.equal(waiting.document().entries.find(entry => entry.id === pending.items[0].id).governance.status, 'candidate');
  assert.equal(waiting.writes.length, 2);

  const archived = harness(t, { entries: [old, { id: 'topic', title: '构建主题', content: '构建流程由本组维护。' }] });
  archived.message(obsolete);
  assert.equal((await archived.deprecate(await archived.request({ replacement: false }))).status, 'deprecated');
  const editor = await archived.editor({ action: 'read' });
  const semanticKey = editor.entries.find(entry => entry.id === old.id).governance.semanticKey;
  const topic = editor.entries.find(entry => entry.id === 'topic');
  const withdrawTopic = '请撤回「构建主题」。';
  archived.message(withdrawTopic);
  const audit = await archived.jsonFile.read({ ...ctx, projectPath });
  await archived.jsonFile.mutate({ ...ctx, projectPath }, audit, 'update', [{ memoryId: topic.id, semanticKey,
    verifiedEvidence: { evidenceHash: 'a'.repeat(64), sourceHash: 'b'.repeat(64), source: { sessionId: ctx.sessionId, offset: 0, messageLength: 30 } },
  }]);
  const revokeBasis = await archived.read();
  assert.equal((await archived.service.revoke({ readToken: revokeBasis.readToken, items: [{ memoryId: topic.id, reason: '用户撤回构建主题', evidence: withdrawTopic, revokeScope: 'topic' }] }, ctx)).status, 'revoked');
  const restoreBasis = await archived.editor({ action: 'read' });
  assert.equal((await archived.editor({ action: 'restore', readToken: restoreBasis.readToken, memoryId: old.id })).errorCode, 'MEMORY_REVOKED');
});

test('旧目标以相同 ID 和修订重建后，既有替代候选无法批准', async t => {
  const h = harness(t, { autoSave: false });
  const pending = await h.deprecate(await h.request());
  const original = await h.editor({ action: 'read' });
  assert.equal((await h.editor({ action: 'save', readToken: original.readToken, entries: [], deletedIds: [old.id] })).status, 'replaced');
  const fresh = await h.editor({ action: 'read' });
  const newRecord = { ...old, content: '生产构建使用 JDK 21。' };
  assert.equal((await h.editor({ action: 'save', readToken: fresh.readToken, entries: [newRecord] })).status, 'replaced');
  const result = await h.review(pending.batchId, 'approve');
  assert.equal(result.errorCode, 'MEMORY_TARGET_CHANGED');
  assert.equal(result.reviewPending, true);
  assert.deepEqual((await h.read()).entries.map(plain), [newRecord]);
});

test('新增读取文件期间关闭自动保存时，整批候选仍需用户批准', async t => {
  const h = harness(t, { entries: [] });
  const evidence = '项目发布由专用脚本执行。';
  h.message(evidence);
  const basis = await h.read();
  h.beforeRead(() => { h.config.autoSave = false; h.beforeRead(null); });
  const result = await h.service.remember({ readToken: basis.readToken, items: [{ title: '发布', content: evidence, evidence }] }, ctx);
  assert.equal(result.status, 'awaiting_review');
  assert.deepEqual((await h.read()).entries, []);
  assert.equal(h.document().entries[0].governance.status, 'candidate');
  assert.equal((await h.review(result.batchId, 'approve')).status, 'saved');
});

test('同批标题或主题冲突转待审，批准时原子拒绝仍有冲突的整批', async t => {
  const cases = [
    [{ title: '构建环境' }, { title: '构建环境' }],
    [{ title: '构建环境', semanticKey: 'build.runtime' }, { title: '构建基线', semanticKey: 'build.runtime' }],
  ];
  for (const [first, second] of cases) {
    const h = harness(t, { entries: [] });
    const evidence = '核对项目构建环境。';
    h.message(evidence);
    const basis = await h.read();
    const result = await h.service.remember({ readToken: basis.readToken, items: [
      { ...first, content: '构建使用 JDK 17。', evidence },
      { ...second, content: '构建使用 JDK 21。', evidence },
      { title: '发布流程', content: '发布需运行脚本。', evidence },
    ] }, ctx);
    assert.equal(result.status, 'awaiting_review');
    assert.equal(result.items.length, 3);
    assert.deepEqual(result.items[0].governance.conflictsWith, [result.items[1].id]);
    assert.deepEqual(result.items[1].governance.conflictsWith, [result.items[0].id]);
    assert.deepEqual((await h.read()).entries, []);
    const attempt = await h.review(result.batchId, 'approve');
    assert.equal(attempt.errorCode, 'MEMORY_REVIEW_CONFLICT');
    assert.equal(attempt.reviewPending, true);
    assert.equal(h.writes.length, 1);
    assert.equal((await h.review(result.batchId, 'reject')).status, 'rejected');
  }
});

test('审批重查候选落盘后才出现的当前冲突，解决后可以批准', async t => {
  const h = harness(t, { entries: [], autoSave: false });
  const evidence = '发布使用专用脚本。';
  h.message(evidence);
  const proposed = await h.service.remember({ readToken: (await h.read()).readToken, items: [{ title: '发布', content: evidence, evidence }] }, ctx);
  const active = { id: 'independent', title: '发布', content: '发布通过人工部署。' };
  let basis = await h.editor({ action: 'read' });
  assert.equal((await h.editor({ action: 'save', readToken: basis.readToken, entries: [active] })).status, 'replaced');
  assert.equal((await h.review(proposed.batchId, 'approve')).errorCode, 'MEMORY_REVIEW_CONFLICT');
  assert.deepEqual((await h.read()).entries.map(plain), [active]);
  basis = await h.editor({ action: 'read' });
  assert.equal((await h.editor({ action: 'save', readToken: basis.readToken, entries: [], deletedIds: [active.id] })).status, 'replaced');
  assert.equal((await h.review(proposed.batchId, 'approve')).status, 'saved');
});

test('自动保存和人工批准的回执重启后保持终态与原内容', async t => {
  for (const autoSave of [true, false]) {
    const h = harness(t, { entries: [], autoSave });
    const evidence = '发布流程使用专用脚本。';
    h.message(evidence);
    const args = { readToken: (await h.read()).readToken, items: [{ title: '发布流程', content: evidence, evidence }] };
    const result = await h.service.remember(args, ctx);
    const saved = autoSave ? result : await h.review(result.batchId, 'approve');
    assert.equal(saved.status, 'saved');
    const entry = saved.saved[0];
    assert.equal((await h.review(result.batchId, 'get')).status, 'saved');
    const basis = await h.editor({ action: 'read' });
    const changed = { ...plain(entry), content: '发布还需要等待审批。' };
    assert.equal((await h.editor({ action: 'save', readToken: basis.readToken, entries: [changed] })).status, 'replaced');
    h.restart();
    for (const action of ['get', 'approve']) {
      const receipt = await h.review(result.batchId, action);
      assert.equal(receipt.status, 'saved');
      assert.deepEqual(receipt.saved.map(plain), [plain(entry)]);
    }
    assert.deepEqual((await h.read()).entries.map(plain), [changed]);
  }
});

for (const deletedInEditor of [true, false]) {
  test(`${deletedInEditor ? '界面删除' : '回查已删除'}的候选会回收 200 条回执容量`, async t => {
    const h = harness(t, { entries: [], autoSave: false });
    const evidence = '请留意不同的测试规则。';
    h.message(evidence);
    const propose = async index => h.service.remember({ readToken: (await h.read()).readToken,
      items: [{ title: `规则 ${index}`, content: `测试规则编号为 ${index}。`, evidence }] }, ctx);
    for (let index = 0; index < 200; index++) {
      const result = await propose(index);
      assert.equal(result.status, 'awaiting_review');
      const candidate = result.items[0];
      if (deletedInEditor) {
        const basis = await h.editor({ action: 'read' });
        assert.equal((await h.editor({ action: 'save', readToken: basis.readToken, entries: [], deletedIds: [candidate.id] })).status, 'replaced');
      } else {
        // 模拟另一窗口已删除候选，本会话只能从文件回读确认。
        const basis = await h.jsonFile.read({ ...ctx, projectPath });
        await h.jsonFile.mutate({ ...ctx, projectPath }, basis, 'delete', [{ memoryId: candidate.id }]);
        assert.equal((await h.review(result.batchId, 'get')).status, 'expired');
      }
    }
    assert.equal(h.document().entries.length, 0);
    assert.equal((await propose(200)).status, 'awaiting_review');
  });
}

test('拒绝记录保留，同文旧证据去重，新证据进入独立审核', async t => {
  const h = harness(t, { entries: [], autoSave: false });
  const content = '发布完成后保留构建日志。';
  const propose = async (context, evidence, message = evidence) => {
    h.message(message);
    const basis = await h.service.read({}, context);
    return h.service.remember({ readToken: basis.readToken, items: [{ title: '日志归档', content, evidence }] }, context);
  };
  const original = await propose(ctx, content);
  assert.equal((await h.review(original.batchId, 'reject')).status, 'rejected');
  h.config.autoSave = true;
  const retryContext = { ...ctx, turnId: 'new-turn' };
  const oldEvidence = await propose(retryContext, content);
  assert.equal(oldEvidence.status, 'skipped');
  assert.equal(oldEvidence.skipped[0].reason, 'duplicate');
  const otherQuote = await propose(retryContext, '保留构建日志。', content);
  assert.equal(otherQuote.status, 'skipped');
  assert.equal(otherQuote.skipped[0].reason, 'duplicate');
  const newEvidence = await propose(retryContext, '我确认从现在开始，发布完成后保留构建日志。');
  assert.equal(newEvidence.status, 'awaiting_review');
  assert.notEqual(newEvidence.batchId, original.batchId);
  assert.equal(h.document().entries[0].governance.status, 'rejected');
  assert.equal((await h.review(newEvidence.batchId, 'approve')).status, 'saved');
  assert.equal((await h.read()).entries.length, 1);
});
