'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createService } = require('../memory-service.js');
const manifest = require('../manifest.json');
const tick = () => new Promise(resolve => setImmediate(resolve));
const pathKey = value => {
  const path = String(value).replaceAll('\\', '/').replace(/\/+$/, '');
  return /^[a-z]:\//i.test(path) ? path.toLowerCase() : path;
};
const project = (sessionId, projectPath, groupId, legacy = false) => ({
  sessionId, projectPath, projectDirectory: projectPath, projectRoot: projectPath,
  projectGroupId: groupId, projectGroupName: groupId, projectGroupLegacy: legacy, source: 'desktop',
});

function rig(t, { sessions, nativeConcurrency, readTimeout, queueTimeout, settings = {} } = {}) {
  const config = { storageBackend: 'native', ...settings };
  const service = createService({
    getSession: async ({ sessionId }) => {
      const value = sessions?.[sessionId];
      if (!value) throw new Error(`Unknown test session: ${sessionId}`);
      return value;
    },
    getSettings: async () => ({ ...config }),
    setSettings: async patch => { Object.assign(config, patch); },
    nativeConcurrency, readTimeout, queueTimeout, routeCheckMs: 0,
  });
  t.after(() => service.stop());
  return { service, config };
}

async function connect(service) {
  const { lease } = await service.renderer('connect', { version: manifest.version });
  return lease;
}

async function queueReads(service, sessionIds) {
  const pending = sessionIds.map(sessionId => service.read({}, { sessionId, turnId: `turn-${sessionId}` }));
  await tick();
  return pending;
}

async function reportFailure(service, lease, job) {
  assert.deepEqual(await service.renderer('report', { lease, id: job.id, result: { status: 'failed', errorCode: 'TEST_DONE' } }), { accepted: true });
}

test('different native bindings can be claimed together by default', async t => {
  const r = rig(t, { sessions: {
    a: project('a', 'D:/Alpha', 'ga'),
    b: project('b', 'D:/Beta', 'gb'),
  } });
  const lease = await connect(r.service);
  const pending = await queueReads(r.service, ['a', 'b']);
  const first = await r.service.renderer('next', { lease });
  const second = await r.service.renderer('next', { lease });
  assert.equal(first.operation, 'read');
  assert.equal(second.operation, 'read');
  assert.equal(first.sessionId, 'a');
  assert.equal(second.sessionId, 'b');
  assert.equal(first.projectGroupLegacy, false);
  assert.equal(second.projectGroupLegacy, false);
  const stats = await r.service.renderer('stats', { lease });
  assert.equal(stats.activeJobs, 2);
  assert.equal(stats.nativeConcurrency, 2);
  await reportFailure(r.service, lease, first);
  await reportFailure(r.service, lease, second);
  assert.ok((await Promise.all(pending)).every(result => result.errorCode === 'TEST_DONE'));
});

test('different paths in the same native project group can be read concurrently', async t => {
  const r = rig(t, { sessions: {
    a: project('a', 'D:/Group/One', 'shared'),
    b: project('b', 'D:/Group/Two', 'shared'),
  } });
  const lease = await connect(r.service);
  const pending = await queueReads(r.service, ['a', 'b']);
  const first = await r.service.renderer('next', { lease });
  const second = await r.service.renderer('next', { lease });
  assert.equal(first.sessionId, 'a');
  assert.equal(second.sessionId, 'b');
  assert.equal((await r.service.renderer('stats', { lease })).activeReads, 2);
  await reportFailure(r.service, lease, first);
  await reportFailure(r.service, lease, second);
  assert.ok((await Promise.all(pending)).every(result => result.errorCode === 'TEST_DONE'));
});

test('reads run concurrently, bounded by the in-flight read cap, and queue past it', async t => {
  const sessionIds = Array.from({ length: 3 }, (_, index) => `read-${index}`);
  const sessions = Object.fromEntries(sessionIds.map((id, index) => [id, project(id, `D:/Read${index}`, `group-${index}`)]));
  const r = rig(t, { sessions, nativeConcurrency: 1 });
  const lease = await connect(r.service);
  const pending = await queueReads(r.service, sessionIds);
  const claimed = [];
  for (let index = 0; index < 2; index++) claimed.push(await r.service.renderer('next', { lease }));
  assert.deepEqual(claimed.map(job => job.sessionId), sessionIds.slice(0, 2), '读取不受写入并发限制，可在上限内并行');
  assert.equal(await r.service.renderer('next', { lease }), null, '超过在途读取上限时必须排队等待，而不是无限派发或直接失败');
  const stats = await r.service.renderer('stats', { lease });
  assert.equal(stats.activeReads, 2);
  assert.equal(stats.activeWrites, 0);
  assert.equal(stats.nativeConcurrency, 1);
  assert.equal(stats.nativeReadConcurrency, 2);
  await reportFailure(r.service, lease, claimed[0]);
  const freed = await r.service.renderer('next', { lease });
  assert.equal(freed.sessionId, sessionIds[2], '释放一个读取槽后继续领取');
  await reportFailure(r.service, lease, freed);
  await reportFailure(r.service, lease, claimed[1]);
  assert.ok((await Promise.all(pending)).every(result => result.errorCode === 'TEST_DONE'));
});

test('a same-project read proceeds during a write while same-project writes queue', async t => {
  const r = rig(t, { sessions: { a: project('a', 'D:/Alpha', 'ga') }, settings: { autoSave: true } });
  const lease = await connect(r.service);
  const context = { sessionId: 'a', turnId: 'turn-a' };
  const firstRead = r.service.read({}, context);
  await tick();
  const readJob = await r.service.renderer('next', { lease });
  assert.equal(readJob.operation, 'read');
  await r.service.renderer('report', { lease, id: readJob.id, result: { status: 'read',
    binding: { projectPath: pathKey(readJob.projectPath), kind: 'group', identity: 'ga' }, stamp: 'stamp-a', entries: [] } });
  const basis = await firstRead;

  const firstWrite = r.service.remember({ readToken: basis.readToken, items: [{ title: '第一条', content: 'first unique content' }] }, context);
  const secondWrite = r.service.remember({ readToken: basis.readToken, items: [{ title: '第二条', content: 'second unique content' }] }, context);
  await tick();
  const writeJob = await r.service.renderer('next', { lease });
  assert.equal(writeJob.operation, 'append');

  const concurrentRead = r.service.read({}, context);
  await tick();
  const readDuringWrite = await r.service.renderer('next', { lease });
  assert.equal(readDuringWrite.operation, 'read');
  assert.equal(readDuringWrite.projectPath, writeJob.projectPath);
  await reportFailure(r.service, lease, readDuringWrite);
  assert.equal((await concurrentRead).errorCode, 'TEST_DONE');
  assert.equal(await r.service.renderer('next', { lease }), null, '第二个同项目写入必须等待第一个');

  await reportFailure(r.service, lease, writeJob);
  assert.equal((await firstWrite).status, 'failed');
  const queuedWrite = await r.service.renderer('next', { lease });
  assert.equal(queuedWrite.operation, 'append');
  await reportFailure(r.service, lease, queuedWrite);
  assert.equal((await secondWrite).status, 'failed');
});

test('nativeConcurrency raises and lowers the cross-project write cap', async t => {
  const sessionIds = ['a', 'b', 'c', 'd'];
  const sessions = Object.fromEntries(sessionIds.map(id => [id, project(id, `D:/${id}`, `group-${id}`)]));
  const r = rig(t, { sessions, nativeConcurrency: 1, settings: { autoSave: true } });
  const lease = await connect(r.service);
  const contexts = new Map();
  const bases = new Map();
  for (const sessionId of sessionIds) {
    const context = { sessionId, turnId: `turn-${sessionId}` };
    const pending = r.service.read({}, context);
    await tick();
    const job = await r.service.renderer('next', { lease });
    assert.equal(job.operation, 'read');
    await r.service.renderer('report', { lease, id: job.id, result: { status: 'read',
      binding: { projectPath: pathKey(job.projectPath), kind: 'group', identity: job.projectGroupId }, stamp: `stamp-${sessionId}`, entries: [] } });
    contexts.set(sessionId, context);
    bases.set(sessionId, await pending);
  }
  const pendingWrites = sessionIds.map(sessionId => r.service.remember({ readToken: bases.get(sessionId).readToken,
    items: [{ title: `条目${sessionId}`, content: `unique content ${sessionId}` }] }, contexts.get(sessionId)));
  await tick();
  const first = await r.service.renderer('next', { lease });
  assert.equal(first.sessionId, 'a');
  assert.equal(await r.service.renderer('next', { lease }), null);

  const raised = await r.service.renderer('backend', { lease, action: 'set', nativeConcurrency: 3 });
  assert.equal(raised.nativeConcurrency, 3);
  const second = await r.service.renderer('next', { lease });
  const third = await r.service.renderer('next', { lease });
  assert.deepEqual([second.sessionId, third.sessionId], ['b', 'c']);
  assert.equal((await r.service.renderer('stats', { lease })).activeWrites, 3);

  await r.service.renderer('backend', { lease, action: 'set', nativeConcurrency: 1 });
  assert.equal(await r.service.renderer('next', { lease }), null);
  for (const job of [first, second, third]) await reportFailure(r.service, lease, job);
  const fourth = await r.service.renderer('next', { lease });
  assert.equal(fourth.sessionId, 'd');
  await reportFailure(r.service, lease, fourth);
  assert.ok((await Promise.all(pendingWrites)).every(result => result.status === 'failed'));
});

test('renderer backend settings enforce native option boundaries and expose defaults', async t => {
  const r = rig(t, { sessions: {} });
  const lease = await connect(r.service);
  const defaults = await r.service.renderer('stats', { lease });
  assert.equal(defaults.nativeConcurrency, 2);
  assert.equal(defaults.nativeReadTimeout, 60000);

  for (const [field, infoField, values] of [
    ['nativeConcurrency', 'nativeConcurrency', [1, 4]],
    ['nativeReadTimeout', 'nativeReadTimeout', [5000, 60000]],
  ]) {
    for (const value of values) {
      const info = await r.service.renderer('backend', { lease, action: 'set', [field]: value });
      assert.equal(info[infoField], value);
      assert.equal(r.config[field], value);
    }
  }
  for (const value of [0, 5, 1.5, '2', null, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(r.service.renderer('backend', { lease, action: 'set', nativeConcurrency: value }), /Invalid native concurrency/);
    assert.equal(r.config.nativeConcurrency, 4);
  }
  for (const value of [4999, 60001, 5000.5, '5000', null, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(r.service.renderer('backend', { lease, action: 'set', nativeReadTimeout: value }), /Invalid native read timeout/);
    assert.equal(r.config.nativeReadTimeout, 60000);
  }
});

test('fake time records queue and claimed timeouts separately and starts execution at claim', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const r = rig(t, { sessions: { a: project('a', 'D:/Alpha', 'ga') }, readTimeout: 100, queueTimeout: 300 });
  const lease = await connect(r.service);
  let queueSettled = false;
  const queued = r.service.read({}, { sessionId: 'a', turnId: 'queue-timeout' });
  void queued.then(() => { queueSettled = true; });
  await tick();
  t.mock.timers.tick(299);
  await tick();
  assert.equal(queueSettled, false);
  t.mock.timers.tick(1);
  assert.equal((await queued).errorCode, 'BRIDGE_TIMEOUT');

  let claimedSettled = false;
  const claimed = r.service.read({}, { sessionId: 'a', turnId: 'claimed-timeout' });
  void claimed.then(() => { claimedSettled = true; });
  await tick();
  t.mock.timers.tick(50);
  const job = await r.service.renderer('next', { lease });
  assert.equal(job.expiresAt, 1450, '100ms 执行预算必须从 1350ms 领取时开始');
  t.mock.timers.tick(99);
  await tick();
  assert.equal(claimedSettled, false);
  t.mock.timers.tick(1);
  assert.equal((await claimed).errorCode, 'BRIDGE_TIMEOUT');
  const stats = await r.service.renderer('stats', { lease });
  assert.deepEqual(stats.waits.map(({ phase, ms, queueMs, runMs }) => ({ phase, ms, queueMs, runMs })), [
    { phase: 'queue_timeout', ms: 300, queueMs: 300, runMs: 0 },
    { phase: 'claimed_timeout', ms: 150, queueMs: 50, runMs: 100 },
  ]);
  assert.equal(stats.poll.lastClaimAt, 1350);
  assert.equal(pathKey(job.projectPath), 'd:/alpha');
});

test('a full read cap cannot block the lightweight session check', async t => {
  const service = createService({ getSettings: async () => ({ storageBackend: 'native' }), setSettings: async () => {}, routeCheckMs: 0 });
  t.after(() => service.stop());
  const { lease } = await service.renderer('connect', { version: manifest.version });
  const sessionIds = ['a', 'b', 'c', 'd', 'e'];
  const pending = sessionIds.map(id => service.read({}, { sessionId: id, turnId: `t-${id}` }));
  await tick();
  for (let index = 0; index < sessionIds.length; index++) {
    const job = await service.renderer('next', { lease });
    assert.equal(job.operation, 'session');
    await service.renderer('report', { lease, id: job.id, result: { status: 'session',
      session: { sessionId: job.sessionId, projectPath: `D:/${job.sessionId}`, source: 'desktop' } } });
  }
  const claims = [];
  for (let index = 0; index < 2; index++) claims.push(await service.renderer('next', { lease }));
  assert.ok(claims.every(job => job.operation === 'read'));
  assert.equal(await service.renderer('next', { lease }), null, '读取槽已满，额外的读取必须排队');
  const mode = service.renderer('mode', { lease, action: 'get', sessionId: 'a' }).catch(() => null);
  await tick();
  const check = await service.renderer('next', { lease });
  assert.equal(check.operation, 'session', '读取槽占满时会话检查仍可领取');
  await service.renderer('report', { lease, id: check.id, result: { status: 'session',
    session: { sessionId: 'a', projectPath: 'D:/a', source: 'desktop' } } });
  await mode;
  for (const job of claims) await reportFailure(service, lease, job);
  for (let index = 0; index < 3; index++) {
    const queuedRead = await service.renderer('next', { lease });
    assert.equal(queuedRead.operation, 'read', '腾出槽位后排队的读取继续执行');
    await reportFailure(service, lease, queuedRead);
  }
  assert.ok((await Promise.all(pending)).every(result => result.errorCode === 'TEST_DONE'));
});

test('next never waits for settings after a write is queued', async t => {
  const config = { storageBackend: 'native', autoSave: true, autoDelete: false };
  let hangSettings = false;
  const service = createService({
    getSession: async ({ sessionId }) => project(sessionId, 'D:/Alpha', 'ga'),
    getSettings: async () => hangSettings ? new Promise(() => {}) : { ...config },
    setSettings: async patch => Object.assign(config, patch),
    routeCheckMs: 0,
  });
  t.after(() => service.stop());
  const lease = await connect(service);
  const context = { sessionId: 'a', turnId: 'turn-a' };
  const reading = service.read({}, context);
  await tick();
  const readJob = await service.renderer('next', { lease });
  assert.equal(readJob.operation, 'read');
  await service.renderer('report', { lease, id: readJob.id, result: { status: 'read',
    binding: { projectPath: pathKey(readJob.projectPath), kind: 'group', identity: 'ga' }, stamp: 'stamp', entries: [] } });
  const basis = await reading;
  const writing = service.remember({ readToken: basis.readToken, items: [{ title: '标题', content: '唯一正文内容' }] }, context);
  for (let i = 0; i < 20 && (await service.renderer('stats', { lease })).jobs === 0; i++) await tick();
  assert.equal((await service.renderer('stats', { lease })).jobs, 1);
  hangSettings = true;
  const job = await Promise.race([
    service.renderer('next', { lease }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('next waited for settings')), 100)),
  ]);
  assert.equal(job.operation, 'append', '领取阶段不得等待 getSettings');
  hangSettings = false;
  await reportFailure(service, lease, job);
  assert.equal((await writing).status, 'failed');
});
