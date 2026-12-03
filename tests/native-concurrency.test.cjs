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

test('different paths in the same native project group remain serial', async t => {
  const r = rig(t, { sessions: {
    a: project('a', 'D:/Group/One', 'shared'),
    b: project('b', 'D:/Group/Two', 'shared'),
  } });
  const lease = await connect(r.service);
  const pending = await queueReads(r.service, ['a', 'b']);
  const first = await r.service.renderer('next', { lease });
  assert.equal(first.sessionId, 'a');
  assert.equal(await r.service.renderer('next', { lease }), null);
  assert.equal((await r.service.renderer('stats', { lease })).activeJobs, 1);
  await reportFailure(r.service, lease, first);
  const second = await r.service.renderer('next', { lease });
  assert.equal(second.sessionId, 'b');
  await reportFailure(r.service, lease, second);
  await Promise.all(pending);
});

test('the global native claim cap is enforced and a report releases its slot', async t => {
  const sessions = Object.fromEntries(['a', 'b', 'c'].map(id => [id, project(id, `D:/${id}`, `group-${id}`)]));
  const r = rig(t, { sessions });
  const lease = await connect(r.service);
  const pending = await queueReads(r.service, ['a', 'b', 'c']);
  const first = await r.service.renderer('next', { lease });
  const second = await r.service.renderer('next', { lease });
  assert.equal(await r.service.renderer('next', { lease }), null);
  assert.equal((await r.service.renderer('stats', { lease })).activeJobs, 2);
  await reportFailure(r.service, lease, first);
  const third = await r.service.renderer('next', { lease });
  assert.equal(third.sessionId, 'c');
  assert.equal((await r.service.renderer('stats', { lease })).activeJobs, 2);
  await reportFailure(r.service, lease, second);
  await reportFailure(r.service, lease, third);
  await Promise.all(pending);
});

test('nativeConcurrency changes raise and lower the active claim cap', async t => {
  const sessions = Object.fromEntries(['a', 'b', 'c', 'd'].map(id => [id, project(id, `D:/${id}`, `group-${id}`)]));
  const r = rig(t, { sessions, nativeConcurrency: 1 });
  const lease = await connect(r.service);
  const pending = await queueReads(r.service, ['a', 'b', 'c']);
  const first = await r.service.renderer('next', { lease });
  assert.equal(await r.service.renderer('next', { lease }), null);
  const raised = await r.service.renderer('backend', { lease, action: 'set', nativeConcurrency: 3 });
  assert.equal(raised.nativeConcurrency, 3);
  const second = await r.service.renderer('next', { lease });
  const third = await r.service.renderer('next', { lease });
  assert.equal((await r.service.renderer('stats', { lease })).activeJobs, 3);

  const fourthPending = r.service.read({}, { sessionId: 'd', turnId: 'turn-d' });
  await tick();
  const lowered = await r.service.renderer('backend', { lease, action: 'set', nativeConcurrency: 1 });
  assert.equal(lowered.nativeConcurrency, 1);
  assert.equal(await r.service.renderer('next', { lease }), null);
  await reportFailure(r.service, lease, first);
  await reportFailure(r.service, lease, second);
  await reportFailure(r.service, lease, third);
  const fourth = await r.service.renderer('next', { lease });
  assert.equal(fourth.sessionId, 'd');
  await reportFailure(r.service, lease, fourth);
  await Promise.all([...pending, fourthPending]);
});

test('renderer backend settings enforce native option boundaries and expose defaults', async t => {
  const r = rig(t, { sessions: {} });
  const lease = await connect(r.service);
  const defaults = await r.service.renderer('stats', { lease });
  assert.equal(defaults.nativeConcurrency, 2);
  assert.equal(defaults.nativeReadTimeout, 30000);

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
