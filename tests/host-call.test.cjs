'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const mod = import('../renderer/host-call.mjs');
const native = import('../renderer/native-memory.mjs');
test('native job preserves safe host error and failing step (no private text)', async () => {
  const { runNativeJob } = await native;
  const bridge = { channels: { invoke: { sessionGet: 'session' } }, invoke: async () => ({ ok: false, error: { code: 'NOT_FOUND', message: 'SECRET path' } }) };
  const result = await runNativeJob(bridge, { operation: 'read', sessionId: 'a', projectPath: 'D:/a', expiresAt: Date.now() + 1000 });
  assert.equal(result.errorCode, 'HOST_NOT_FOUND'); assert.equal(result.errorStep, 'sessionGet');
  assert.doesNotMatch(JSON.stringify(result), /SECRET/);
});
test('transient reads retry exactly once with identical target', async () => {
  const { callHost } = await mod; const calls = []; let delay = 0;
  const bridge = { channels: { invoke: { sessionGet: 'session' } }, async invoke(key, input) { calls.push([key,input]); return calls.length === 1 ? {ok:false,error:{code:'UNAVAILABLE'}} : {ok:true,data:{session:{id:'a'}}}; } };
  assert.deepEqual(await callHost(bridge,'sessionGet',{id:'a'},{delay:async()=>{delay++;}}),{session:{id:'a'}});
  assert.equal(calls.length,2); assert.equal(delay,1); assert.deepEqual(calls[0],calls[1]);
});
test('permanent read failures and unknown errors do not retry', async () => {
  const { callHost } = await mod;
  for(const code of ['PERMISSION_DENIED','NOT_FOUND','SECRET-CODE']) {
    let n=0; const bridge={channels:{invoke:{projectGroupMemoryGet:'get'}},invoke:async()=>{n++;return{ok:false,error:{code,message:'SECRET'}};}};
    await assert.rejects(callHost(bridge,'projectGroupMemoryGet',{}),e=>e.step==='projectGroupMemoryGet'&&!e.message.includes('SECRET'));
    assert.equal(n,1);
  }
});
test('save failure is never retried even for transient host code', async () => {
  const { callHost } = await mod; let n=0;
  const bridge={channels:{invoke:{projectGroupMemorySave:'save'}},invoke:async()=>{n++;throw{code:'TIMEOUT',message:'SECRET'};}};
  await assert.rejects(callHost(bridge,'projectGroupMemorySave',{}),e=>e.code==='HOST_TIMEOUT');assert.equal(n,1);
});
test('retry stops after unload and never spins indefinitely', async () => {
  const {callHost}=await mod;let n=0,stopped=false;
  const bridge={channels:{invoke:{sessionGet:'session'}},invoke:async()=>{n++;return{ok:false,error:{code:'BUSY'}};}};
  await assert.rejects(callHost(bridge,'sessionGet',{}, {guard(){if(stopped)throw Object.assign(Error(),{code:'UNLOADED'});},delay:async()=>{stopped=true;}}),e=>e.code==='UNLOADED');assert.equal(n,1);
  await assert.rejects(callHost(bridge,'sessionGet',{}, {delay:async()=>{}}),e=>e.code==='HOST_BUSY');assert.equal(n,3);
});
test('host default INTERNAL remains distinguishable without copying its message',async()=>{
  const {callHost}=await mod;
  await assert.rejects(callHost({channels:{invoke:{projectGroupMemoryGet:'get'}},invoke:async()=>({ok:false,error:{code:'INTERNAL',message:'PRIVATE HOST MESSAGE'}})},'projectGroupMemoryGet',{}),error=>error.code==='HOST_INTERNAL'&&error.step==='projectGroupMemoryGet'&&!error.message.includes('PRIVATE'));
});

const flush = () => new Promise(resolve => setImmediate(resolve));

test('native reads continue dispatching beyond four unresolved IPC calls', async t => {
  const { runNativeJob } = await native;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const calls = [];
  const bridge = {
    channels: { invoke: { sessionGet: 'session' } },
    invoke(channel, { id }) { return new Promise(resolve => { calls.push({ id, resolve }); }); },
  };
  const run = (sessionId, expiresAt = Date.now() + 100) => runNativeJob(bridge, { operation: 'session', sessionId, expiresAt });
  const success = id => ({ ok: true, data: { session: { id, projectPath: 'D:/a' } } });
  assert.equal((await run('expired', Date.now())).errorCode, 'EXPIRED_OR_UNLOADED');
  assert.equal(calls.length, 0);

  const timedOut = [];
  for (const id of ['first', 'second', 'third', 'fourth', 'fifth', 'sixth']) {
    const job = run(id);
    await flush();
    assert.equal(calls.at(-1).id, id);
    t.mock.timers.tick(100);
    timedOut.push(await job);
  }
  assert.ok(timedOut.every(result => result.errorCode === 'EXPIRED_OR_UNLOADED'));
  assert.deepEqual(timedOut.map(result => result.timings.pendingReadJobs), [1, 2, 3, 4, 5, 6]);

  calls[0].resolve(success('first'));
  await flush();
  const healthy = run('healthy');
  await flush();
  assert.equal(calls.at(-1).id, 'healthy');
  calls.at(-1).resolve(success('healthy'));
  assert.equal((await healthy).status, 'session');
  for (const call of calls.slice(1, 6)) call.resolve(success(call.id));
  await flush();
});

test('an in-flight native write keeps the shared queue until the save settles', async t => {
  const { runNativeJob, snapshot } = await native;
  const { createMemoryAccess } = await import('../renderer/memory-editor.mjs');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const memory = { content: '', entries: [] };
  const calls = [];
  let releaseSave;
  const save = new Promise(resolve => { releaseSave = resolve; });
  const bridge = {
    channels: { invoke: { sessionGet: 'session', projectGroupList: 'groups', projectGroupMemoryGet: 'get', projectGroupMemorySave: 'save' } },
    invoke(channel, input) {
      calls.push(channel);
      if (channel === 'save') return save;
      const data = channel === 'session' ? { session: { id: input.id, projectPath: 'D:/a' } }
        : channel === 'groups' ? { groups: [{ id: 'group', roots: [{ path: 'D:/a' }] }] } : { memory };
      return { ok: true, data };
    },
  };
  const access = createMemoryAccess(bridge);
  const write = access.run(() => runNativeJob(bridge, {
    operation: 'append', sessionId: 'a', projectPath: 'D:/a', expiresAt: 1100,
    stamp: snapshot({ memory }).stamp, items: [{ id: `knowstack-${'a'.repeat(32)}`, title: '标题', content: '正文' }],
  }));
  const following = access.run(() => runNativeJob(bridge, { operation: 'session', sessionId: 'b', expiresAt: 1300 }));
  await flush();
  const beforeSave = ['session', 'groups', 'get', 'session', 'groups', 'get', 'save'];
  assert.deepEqual(calls, beforeSave);
  t.mock.timers.tick(100);
  await flush();
  assert.deepEqual(calls, beforeSave); // 不能因超时释放队列或重试保存。

  releaseSave({ ok: true, data: {} });
  const result = await write;
  assert.equal(result.status, 'unverified');
  assert.equal(result.errorCode, 'EXPIRED_OR_UNLOADED');
  assert.equal((await following).status, 'session');
  assert.deepEqual(calls, [...beforeSave, 'session']); // 晚到的保存响应不会触发回读。
});

test('a hung host invoke times out and retries once for reads', async () => {
  const { callHost } = await mod;
  let calls = 0;
  const bridge = { channels: { invoke: { sessionGet: 'session' } }, invoke() {
    calls += 1;
    return calls === 1 ? new Promise(() => {}) : Promise.resolve({ ok: true, data: { session: { id: 'a' } } });
  } };
  const value = await callHost(bridge, 'sessionGet', { id: 'a' }, { timeoutMs: 20, delay: async () => {} });
  assert.deepEqual(value, { session: { id: 'a' } });
  assert.equal(calls, 2, '挂起的只读 IPC 超时后应重试一次');
});

test('a hung write invoke is never retried', async () => {
  const { callHost } = await mod;
  let calls = 0;
  const bridge = { channels: { invoke: { projectGroupMemorySave: 'save' } }, invoke() { calls += 1; return new Promise(() => {}); } };
  await assert.rejects(callHost(bridge, 'projectGroupMemorySave', {}, { timeoutMs: 20 }), error => error.code === 'HOST_IPC_TIMEOUT');
  assert.equal(calls, 1, '写入超时后绝不能重试');
});
