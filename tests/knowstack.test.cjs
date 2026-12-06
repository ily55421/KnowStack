'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createService, validateItems, novel } = require('../memory-service.js');
const manifest = require('../manifest.json');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const nativeModule = import(pathToFileURL(path.join(__dirname, '../renderer/native-memory.mjs')).href);
const clone = x => JSON.parse(JSON.stringify(x));
const tick = () => new Promise(resolve => setImmediate(resolve));
const lesson = { title: '缓存结构升级', content: '缓存结构升级后，必须清理旧缓存再运行。', evidence: '用户允许保存长期项目事实' };
const old = { id: 'manual-old', title: '保留原有约定', content: '原有手写记忆必须完整保留。' };

async function rig(t, options = {}) {
  const native = await nativeModule;
  const sessions = { a: 'D:/alpha', b: 'D:/beta', c: 'D:/alpha' };
  const groups = [{ id: 'ga', legacy: false, roots: [{path:'D:/alpha'}] }, { id:'gb', legacy:false, roots:[{path:'D:/beta'}] }];
  const stores = new Map([['ga', clone(options.entries ?? [old])], ['gb', []]]);
  const revisions = new Map(); const calls = [];
  const config = { autoSave: options.autoSave ?? true, projectModes: '{}', ...(options.storageBackend ? { storageBackend: options.storageBackend } : {}) };
  let clock = Date.now();
  const service = createService({
    getSession: options.nativeSession ? undefined : async ({sessionId}) => ({sessionId,projectPath:sessions[sessionId],source:'created'}),
    getLlmContext: options.getLlmContext ?? (async operation => ({
      sessionId: operation.sessionId, messages: [{ role: 'user', content: options.userMessage ?? '用户允许保存长期项目事实。另一条新的记忆。另一规则 不能在结果不确定时继续写。上次写入未确认前不能继续写入新的项目事实。并发候选必须重新比较。禁止补写 上次写入未确认前不能继续写入新的项目事实。缓存结构升级后，必须清理旧缓存再运行。' }],
    })),
    getSettings: async () => clone(config), setSettings: async partial => Object.assign(config, partial),
    now: () => clock, rpcTimeout: options.rpcTimeout ?? 1000, powerContext: options.powerContext ?? null,
    ...(options.routeCheckMs ? { routeCheckMs: options.routeCheckMs } : {}),
  });
  t.after(() => service.stop());
  const keys=['sessionGet','projectGroupList','projectGroupMemoryGet','projectGroupMemorySave','projectMemoryGet','projectMemorySave'];
  const bridge = { channels:{invoke:Object.fromEntries(keys.map(k=>[k,k]))}, invoke:async (key,input) => {
    calls.push({key,input:clone(input ?? {})});
    await options.hook?.({key,input,calls,sessions,stores,groups});
    if (key==='sessionGet') return {ok:true,data:{session:{id:input.id,projectPath:sessions[input.id],source:'desktop'}}};
    if (key==='projectGroupList') return {ok:true,data:{groups:clone(groups)}};
    const id = input.groupId ?? (input.projectPath.toLowerCase().includes('alpha') ? 'ga':'gb');
    if (key.endsWith('Save')) {
      stores.set(id,clone(input.entries)); revisions.set(id,(revisions.get(id)??0)+1);
      if (options.loseSaveResponse) throw new Error('private host error SECRET');
    }
    const entries=clone(stores.get(id)??[]);
    const memory={entries,content:entries.map(e=>`# ${e.title}\n${e.content}`).join('\n\n'),updatedAt:String(revisions.get(id)??0)};
    if (options.memory) Object.assign(memory, options.memory);
    if (options.badReadBack && calls.some(c=>c.key.endsWith('Save'))) { memory.entries=[]; memory.content=''; }
    return {ok:true,data:{memory}};
  }};
  const {lease}=await service.renderer('connect',{version:manifest.version});
  const ctx = (sid='a',turn='turn1') => ({sessionId:sid,turnId:turn,mode:'agent'});
  async function pump(promise) {
    let done=false,value,error;
    Promise.resolve(promise).then(x=>{done=true;value=x;},e=>{done=true;error=e;});
    for (let i=0;i<500&&!done;i++) {
      await tick();
      const job=await service.renderer('next',{lease});
      if (job) {
        const options = ['append','update','delete','replace'].includes(job.operation)
          ? { authorize: async () => (await service.renderer('authorize', { lease, id: job.id })).allowed }
          : {};
        await service.renderer('report',{lease,id:job.id,result:await native.runNativeJob(bridge,job,options)});
      }
    }
    if (!done) throw new Error('Test pump did not settle');
    if (error) throw error; return value;
  }
  const read = (sid='a',turn='turn1') => pump(service.read({},ctx(sid,turn)));
  const remember = (basis,items=[lesson],sid='a',turn='turn1') => pump(service.remember({readToken:basis.readToken,items:items.map(item=>({...item,evidence:item.evidence??'用户允许保存长期项目事实'}))},ctx(sid,turn)));
  return {service,bridge,native,sessions,groups,stores,calls,config,lease,ctx,pump,read,remember,
    review:(batch,action='approve',sid='a')=>pump(service.renderer('review',{lease,batchId:batch.batchId,sessionId:sid,action})),
    advance:ms=>{clock+=ms;}, writes:()=>calls.filter(c=>c.key.endsWith('Save'))};
}

test('当前版本声明会话证据核验与独立撤回工具',()=>{
  assert.equal(manifest.version,'0.9.26'); assert.equal(manifest.main,'main.js');
  assert.deepEqual(manifest.contributes.agentTools.map(t=>t.name),['read_memory','search_memory','remember','report_outdated_memory','deprecate_memory','revoke_memory']);
  const replacement = manifest.contributes.agentTools.find(tool=>tool.name==='deprecate_memory').schema.properties.replacement.properties;
  assert.equal(replacement.title.maxLength,24);assert.equal(replacement.content.maxLength,300);
  assert.ok(manifest.permissions.includes('ui.view'));assert.equal(manifest.contributes.views[0].entry,'renderer/memory-view.html');
  // File permissions stay scoped to exactly two workspace files: the diagnostic log and the
  // per-project JSON memory file. Never the whole tree, and never the host's own data directory.
  assert.deepEqual([...manifest.permissions].sort(),['agent.extension','agent.tool.register','fs.read','fs.write','renderer.extension','session.read','ui.view']);
  assert.equal(manifest.fs.read.root,'workspace');
  assert.deepEqual(manifest.fs.read.scope,['.knowstack/timings.jsonl','.knowstack/memory.json']);
  assert.deepEqual(manifest.fs.write.scope,['.knowstack/timings.jsonl','.knowstack/memory.json']);
  // 项目权威文件仍限定为两项；session.read 仅供受信 Agent 工具逐字核验来源。
  assert.equal(manifest.net,undefined);
  assert.ok(!manifest.permissions.some(p=>/^net\./.test(p)));
  assert.equal(manifest.contributes.settings.find(x=>x.key==='storageBackend').default,'json-file');
  assert.equal(manifest.contributes.settings.some(x=>['nativeConcurrency','nativeReadTimeout','powerContextBaseUrl'].includes(x.key)),false);
  assert.deepEqual(manifest.contributes.agentExtensions,['knowstack-extension.js']);
  assert.equal(manifest.contributes.settings.find(x=>x.key==='autoSave').default,true);
  assert.equal(manifest.contributes.settings.some(x=>x.key==='projectModes'),false);
  assert.ok(manifest.rendererCallMethods.includes('projects'));
  assert.ok(manifest.rendererCallMethods.includes('stats'),'timing diagnostics channel not declared');
  assert.ok(manifest.permissions.includes('session.read'));
  assert.equal(manifest.contributes.settings.find(x=>x.key==='projectDeprecateModes').default,'{}');
});
test('search returns a ranked subset backed by a complete same-turn snapshot',async t=>{
  const hiddenDuplicate={id:'hidden-duplicate',title:'隐藏的构建约定',content:'构建流程使用 npm run build。'};
  const relevant={id:'relevant',title:'构建缓存配置',content:'构建时启用本地缓存。'};
  const unrelated={id:'unrelated',title:'发布窗口',content:'周五下午停止部署。'};
  const r=await rig(t,{entries:[hiddenDuplicate,relevant,unrelated]});
  const result=await r.pump(r.service.search({query:'构建缓存',limit:1},r.ctx()));
  assert.equal(result.status,'searched');assert.equal(result.entries.length,1);assert.equal(result.entries[0].id,relevant.id);
  assert.equal(result.totalEntries,3);assert.equal(result.matchedCount,2);assert.equal(result.returnedCount,1);
  assert.equal(Object.hasOwn(result,'sessionId'),false);
  assert.equal(result.hasMore,true);assert.equal(result.truncatedResults,false);
  const duplicate=await r.remember(result,[{title:'换标题',content:hiddenDuplicate.content}]);
  assert.equal(duplicate.status,'skipped','dedupe must inspect the complete basis, not only returned search hits');
  assert.equal(r.writes().length,0);
  const edited=await r.pump(r.service.update({readToken:result.readToken,items:[{
    memoryId:unrelated.id,title:unrelated.title,content:'周五下午暂停发布。',evidence:'周五下午暂停发布。',
  }]},r.ctx()));
  assert.equal(edited.status,'updated','ID validation must use the complete snapshot, not the returned subset');
  assert.equal(r.stores.get('ga').length,3,'editing one ID must preserve every unreturned entry');
  assert.equal(r.stores.get('ga').find(item=>item.id===hiddenDuplicate.id).content,hiddenDuplicate.content);
});
test('search no-hit still returns a fresh write token; invalid query does not read memory',async t=>{
  const r=await rig(t);const before=r.calls.length;
  await assert.rejects(r.service.search({query:'  '},r.ctx()),error=>error.code==='MEMORY_QUERY_EMPTY');
  assert.equal(r.calls.length,before);
  const result=await r.pump(r.service.search({query:'不存在的专用概念'},r.ctx()));
  assert.equal(result.status,'searched');assert.equal(result.entries.length,0);assert.equal(result.matchedCount,0);
  assert.ok(result.readToken);assert.equal(result.totalEntries,1);
});
test('search token remains bound to the issuing turn and expires with the full snapshot',async t=>{
  const r=await rig(t);const result=await r.pump(r.service.search({query:'约定'},r.ctx()));
  await assert.rejects(r.service.remember({readToken:result.readToken,items:[lesson]},r.ctx('c')),/Read current/);
  await assert.rejects(r.service.remember({readToken:result.readToken,items:[lesson]},r.ctx('a','turn2')),/Read current/);
  r.advance(300001);
  await assert.rejects(r.service.remember({readToken:result.readToken,items:[lesson]},r.ctx()),/Read current/);
  assert.equal(r.writes().length,0);
});
test('stable IDs, concise validation, no credential or unknown-field acceptance',async()=>{
  assert.equal((await validateItems([lesson]))[0].id,(await validateItems([{...lesson,title:'新标题'}]))[0].id);
  for(const items of [[{...lesson,title:'字'.repeat(25)}],[{...lesson,content:'字'.repeat(301)}],[{...lesson,content:'token=abcdefghijklmnopqrstuvwxyz'}],[{...lesson,extra:true}]]) await assert.rejects(validateItems(items));
  assert.deepEqual(await validateItems([]),[]);
});
test('no candidates means no session read, bridge call or write',async t=>{
  const r=await rig(t); const result=await r.service.remember({items:[]},{});
  assert.equal(result.status,'skipped'); assert.equal(r.calls.length,0);
});
test('read is bound to trusted session, never active UI; loading writes nothing',async t=>{
  const r=await rig(t); assert.equal(r.calls.length,0);
  const result=await r.read('a'); assert.equal(result.status,'read');assert.equal(result.entries[0].id,old.id);
  assert.ok(r.calls.filter(c=>c.key==='sessionGet').every(c=>c.input.id==='a'));
  assert.equal(r.writes().length,0);assert.equal(r.calls.some(c=>c.key==='projectGet'),false);
});
test('automatic mode appends and verifies, preserving old cards without deletion',async t=>{
  const r=await rig(t);const result=await r.remember(await r.read());
  assert.equal(result.status,'saved');assert.equal(r.writes().length,1);
  assert.deepEqual(r.stores.get('ga')[0],old);assert.deepEqual(result.saved[0],r.stores.get('ga')[1]);
});
test('same content under a different title is skipped without a card or write',async t=>{
  const r=await rig(t,{entries:[{id:'existing',title:lesson.title,content:lesson.content}]});
  const result=await r.remember(await r.read(),[{...lesson,title:'另一标题'}]);
  assert.equal(result.status,'skipped');assert.equal(result.batchId,undefined);assert.equal(r.writes().length,0);
});
test('same-title correction does not rewrite or create another conflicting card',async t=>{
  const r=await rig(t,{entries:[{id:'existing',title:lesson.title,content:lesson.content}]});
  const result=await r.remember(await r.read(),[{...lesson,content:'不同的结论需要明确更新权限。'}]);
  assert.equal(result.skipped[0].reason,'existing_topic');assert.equal(r.writes().length,0);
});
test('within-batch duplicates collapse to a single appended card',async t=>{
  const r=await rig(t);const result=await r.remember(await r.read(),[lesson,{...lesson,title:'换个标题'}]);
  assert.equal(result.saved.length,1);assert.equal(result.skipped.length,1);
});
test('a current-turn readToken is required and cannot cross sessions or turns',async t=>{
  const r=await rig(t); const basis=await r.read();
  for(const [token,ctx] of [['invented',r.ctx()],[basis.readToken,r.ctx('c')],[basis.readToken,r.ctx('a','turn2')]]) {
    await assert.rejects(r.service.remember({readToken:token,items:[lesson]},ctx),/Read current/);
  }
  assert.equal(r.writes().length,0);
});
test('expired readToken cannot generate a save request',async t=>{
  const r=await rig(t);const b=await r.read();r.advance(300001);
  await assert.rejects(r.service.remember({readToken:b.readToken,items:[lesson]},r.ctx()),/Read current/);
});
test('session moved since reading cannot redirect the saved memory',async t=>{
  const r=await rig(t);const b=await r.read();r.sessions.a='D:/beta';
  await assert.rejects(r.service.remember({readToken:b.readToken,items:[lesson]},r.ctx()),/Read current/);
  assert.equal(r.writes().length,0);
});
test('move between native initial read and final preflight stops saving',async t=>{
  let enabled=false;let sessionsRead=0;
  const r=await rig(t,{hook:({key,sessions})=>{if(enabled&&key==='sessionGet'&&++sessionsRead===2)sessions.a='D:/beta';}});
  const b=await r.read();enabled=true;const result=await r.remember(b);
  assert.equal(result.status,'failed');assert.equal(result.errorCode,'SESSION_MOVED');assert.equal(r.writes().length,0);
});
test('changed project-group membership cannot redirect a stale proposal',async t=>{
  const r=await rig(t);const b=await r.read();r.groups[0].id='new-group';
  const result=await r.remember(b);assert.equal(result.errorCode,'PROJECT_MEMBERSHIP_CHANGED');assert.equal(r.writes().length,0);
});
test('concurrent additions after model read invalidate the basis',async t=>{
  const r=await rig(t);const b=await r.read();r.stores.get('ga').push({id:'external',title:'外部变更',content:'另一会话的新内容。'});
  const result=await r.remember(b);assert.equal(result.errorCode,'STALE_BASIS');assert.equal(r.writes().length,0);
});
test('a fresh same-target read can re-propose a definite append conflict without replaying a save', async t => {
  const r = await rig(t);
  const older = await r.read();
  const basis = await r.read();
  const external = { id: 'external', title: '外部变更', content: '必须保留另一会话的记忆。' };
  r.stores.get('ga').push(external);
  const failed = await r.remember(basis);
  assert.equal(failed.errorCode, 'STALE_BASIS');
  assert.deepEqual(await r.remember(basis), failed);
  assert.deepEqual(await r.remember(older), failed);
  assert.equal(r.writes().length, 0);
  const fresh = await r.read();
  const saved = await r.remember(fresh);
  assert.equal(saved.status, 'saved');
  assert.notEqual(saved.batchId, failed.batchId);
  assert.deepEqual(await r.review(failed, 'get'), failed);
  assert.deepEqual(await r.remember(await r.read()), saved);
  assert.equal(r.writes().length, 1);
  assert.deepEqual(r.stores.get('ga').slice(0, 2), [old, external]);
});
test('a fresh snapshot after a manual approval conflict still requires approval', async t => {
  const r = await rig(t, { autoSave: false });
  const first = await r.remember(await r.read());
  r.stores.get('ga').push({ id: 'external', title: '新规则', content: '第一份提案的快照已失效。' });
  assert.equal((await r.review(first)).errorCode, 'STALE_BASIS');
  const next = await r.remember(await r.read());
  assert.equal(next.status, 'awaiting_review');
  assert.notEqual(next.batchId, first.batchId);
  assert.equal(r.writes().length, 0);
  assert.equal((await r.review(next)).status, 'saved');
});
test('changes immediately before saving stop the whole-list write',async t=>{
  let enabled=false;let reads=0;
  const r=await rig(t,{hook:({key,stores})=>{if(enabled&&key==='projectGroupMemoryGet'&&++reads===2)stores.get('ga').push({id:'external',title:'并发变更',content:'不能覆盖。'});}});
  const b=await r.read();enabled=true;const result=await r.remember(b);
  assert.equal(result.errorCode,'CONCURRENT_CHANGE');assert.equal(r.writes().length,0);
});
test('manual mode requires genuine renderer approval; no write while pending',async t=>{
  const r=await rig(t,{autoSave:false});const batch=await r.remember(await r.read());
  assert.equal(batch.status,'awaiting_review');assert.equal(r.writes().length,0);
  const result=await r.review(batch);assert.equal(result.status,'saved');assert.equal(r.writes().length,1);
});
test('manual rejection and ignored cards never save',async t=>{
  const r=await rig(t,{autoSave:false});const batch=await r.remember(await r.read());
  const result=await r.review(batch,'reject');assert.equal(result.status,'rejected');
  await r.review(batch,'approve');assert.equal(r.writes().length,0);
});
test('receipt capacity reclaims a settled record without evicting an approval in progress', async t => {
  const r = await rig(t, { autoSave: false });
  const basis = await r.read();
  const held = await r.remember(basis);
  const items = i => [{ title: `候选${i}`, content: `这是唯一模拟条目${i}。` }];
  for (let i = 0; i < 199; i++) {
    const receipt = await r.remember(basis, items(i));
    assert.equal((await r.review(receipt, 'reject')).status, 'rejected');
  }
  assert.equal(r.service._records.size, 200);
  const next = await r.remember(basis, items(199));
  assert.equal(next.status, 'awaiting_review');
  assert.equal((await r.review(held, 'get')).status, 'awaiting_review');
  assert.equal(r.service._records.size, 200);
  assert.equal(r.writes().length, 0);
});
test('approval is session-isolated, expires, and cannot duplicate on double-click',async t=>{
  const r=await rig(t,{autoSave:false});const b=await r.remember(await r.read());
  await assert.rejects(r.review(b,'approve','b'),/another session/);
  const p1=r.service.renderer('review',{lease:r.lease,batchId:b.batchId,sessionId:'a',action:'approve'});
  const p2=r.service.renderer('review',{lease:r.lease,batchId:b.batchId,sessionId:'a',action:'approve'});
  await r.pump(Promise.all([p1,p2]));assert.equal(r.writes().length,1);
  const r2=await rig(t,{autoSave:false});const b2=await r2.remember(await r2.read());r2.advance(900001);
  assert.equal((await r2.review(b2)).status,'expired');assert.equal(r2.writes().length,0);
});
test('manual proposal cannot save after its native basis changes',async t=>{
  const r=await rig(t,{autoSave:false});const b=await r.remember(await r.read());
  r.stores.get('ga').push({id:'other',title:'新规则',content:'原有记忆更新了。'});
  assert.equal((await r.review(b)).errorCode,'STALE_BASIS');assert.equal(r.writes().length,0);
});
test('project switch persists per project and never contains memory text',async t=>{
  const r=await rig(t);
  await r.service.renderer('mode',{lease:r.lease,sessionId:'a',action:'set',autoSave:false});
  assert.equal((await r.service.renderer('mode',{lease:r.lease,sessionId:'a',action:'get'})).autoSave,false);
  assert.equal((await r.service.renderer('mode',{lease:r.lease,sessionId:'b',action:'get'})).autoSave,true);
  assert.deepEqual(JSON.parse(r.config.projectModes),{'d:/alpha':false});assert.equal(r.calls.length,0);
});
test('turning off auto-save while job is queued prevents its write',async t=>{
  const r=await rig(t);const b=await r.read();
  const promise=r.service.remember({readToken:b.readToken,items:[lesson]},r.ctx());
  for(let i=0;i<5;i++)await tick();
  r.config.autoSave=false;
  const result=await r.pump(promise);assert.equal(r.writes().length,0);assert.ok(['awaiting_review','failed'].includes(result.status));
});
test('same request while saving does not enqueue a second write',async t=>{
  const r=await rig(t);const b=await r.read();const args={readToken:b.readToken,items:[lesson]};
  const first=r.service.remember(args,r.ctx());for(let i=0;i<5;i++)await tick();
  const second=await r.service.remember(args,r.ctx());assert.equal(second.status,'saving');
  await r.pump(first);assert.equal(r.writes().length,1);
});
test('lost save response is unverified, never cleaned up, and blocks further writes',async t=>{
  const r=await rig(t,{loseSaveResponse:true});const result=await r.remember(await r.read());
  assert.equal(result.status,'unverified');assert.equal(r.writes().length,1);assert.equal(r.stores.get('ga').length,2);
  assert.deepEqual(await r.remember(await r.read()), result);
  const next=await r.remember(await r.read(),[{title:'另一规则',content:'不能在结果不确定时继续写。'}]);
  assert.equal(next.errorCode,'PREVIOUS_WRITE_UNVERIFIED');assert.equal(r.writes().length,1);
});
test('read-back mismatch does not trigger deletion or overwrite rollback',async t=>{
  const r=await rig(t,{badReadBack:true});const result=await r.remember(await r.read());
  assert.equal(result.status,'unverified');assert.equal(result.errorCode,'READ_BACK_MISMATCH');assert.equal(r.writes().length,1);
});
test('host error details are sanitized and do not trigger fallback',async t=>{
  const r=await rig(t,{hook:({key})=>{if(key==='projectGroupMemoryGet')throw new Error('SECRET_PRIVATE_TEXT');}});
  const result=await r.read();assert.equal(result.status,'failed');assert.ok(!JSON.stringify(result).includes('SECRET'));assert.equal(r.writes().length,0);
});
test('unstructured legacy memory, including an empty entries array, is rejected',async t=>{
  for(const entries of [undefined,[]]) {
    const r=await rig(t,{entries:[],memory:{entries,content:'Legacy content that must never be discarded'}});
    const result=await r.read();assert.equal(result.status,'failed');assert.equal(r.writes().length,0);
  }
});
test('unknown native entry metadata is rejected, never silently dropped',async t=>{
  const r=await rig(t,{entries:[{...old,extra:'preserve me'}]});assert.equal((await r.read()).status,'failed');assert.equal(r.writes().length,0);
});
test('legacy group uses its exact project path and preserves original cards',async t=>{
  const r=await rig(t);r.groups[0].legacy=true;
  const result=await r.remember(await r.read());assert.equal(result.status,'saved');
  assert.equal(r.writes()[0].key,'projectMemorySave');assert.equal(r.writes()[0].input.projectPath,'D:/alpha');
});
test('ambiguous membership is rejected',async t=>{
  const r=await rig(t);r.groups.push({id:'duplicate',roots:[{path:'D:/alpha'}]});
  assert.equal((await r.read()).errorCode,'AMBIGUOUS_PROJECT');assert.equal(r.writes().length,0);
});
test('unload settles queued reads and invalidates renderer leases',async t=>{
  const r=await rig(t);const pending=r.service.read({},r.ctx());await tick();r.service.stop();
  assert.equal((await pending).errorCode,'PLUGIN_UNLOADED');await assert.rejects(r.service.renderer('next',{lease:r.lease}),/lease expired/);
});
test('a claimed append timeout is unverified and cannot be accepted as a successful receipt',async t=>{
  const r=await rig(t,{rpcTimeout:20});const b=await r.read();
  const pending=r.service.remember({readToken:b.readToken,items:[lesson]},r.ctx());await tick();await tick();
  const job=await r.service.renderer('next',{lease:r.lease});assert.equal(job.operation,'append');
  const result=await pending;assert.equal(result.status,'unverified');
  assert.deepEqual(await r.service.renderer('report',{lease:r.lease,id:job.id,result:{status:'saved',saved:job.items,skipped:[]}}),{accepted:false});
});
test('parallel sessions sharing a group cannot overwrite each other locally',async t=>{
  const r=await rig(t);const a=await r.read('a');const c=await r.read('c');
  const values=await r.pump(Promise.all([
    r.service.remember({readToken:a.readToken,items:[lesson]},r.ctx('a')),
    r.service.remember({readToken:c.readToken,items:[{title:'另一结论',content:'并发候选必须重新比较。'}]},r.ctx('c')),
  ]));
  assert.equal(values.filter(x=>x.status==='saved').length,1);assert.equal(r.writes().length,1);assert.deepEqual(r.stores.get('ga')[0],old);
});
test('extension guidance and receipts never add a second memory store or claim unsaved data',()=>{
  const hooks=require('../knowstack-extension.js')._internals;
  assert.match(hooks.beforeStart({systemPrompt:'base'}).systemPrompt,/No new knowledge means no remember call/);
  const name='plugin_local_project_memory_api_probe_remember';
  assert.equal(hooks.receipt({toolName:name,details:{status:'awaiting_review',saved:[]}}),undefined);
  assert.equal(hooks.receipt({toolName:name,details:{status:'unverified',saved:[]}}),undefined);
  assert.match(hooks.receipt({toolName:name,details:{status:'saved',saved:[lesson]},content:[]}).content[0].text,/缓存结构升级/);
});
test('receipt unwrap supports SDK details and text envelopes without claiming success',async()=>{
  const {unwrapResult,STATUS_LABELS}=await import('../renderer/receipt-state.mjs');
  assert.equal(unwrapResult({content:[{type:'text',text:JSON.stringify({status:'awaiting_review'})}]}).status,'awaiting_review');
  assert.equal(unwrapResult({details:{status:'saved'}}).status,'saved');
  assert.equal(unwrapResult({content:[{type:'text',text:'not json'}]}),null);
  assert.match(STATUS_LABELS.unverified,/不要(?:重试|重复提交)/);
});

test('ordinary chat ownership resolves over the fixed renderer channel without plugin-owned session SDK', async t => {
  const r = await rig(t, { nativeSession: true });
  const basis = await r.read();
  assert.equal(basis.status, 'read');
  assert.equal(r.writes().length, 0);
  const result = await r.remember(basis);
  assert.equal(result.status, 'saved');
  assert.equal(r.writes().length, 1);
  assert.deepEqual(r.stores.get('ga')[0], old);
});

test('historical cards coalesce concurrent same-session metadata checks without filling the queue', async t => {
  const r = await rig(t, { nativeSession: true });
  const modes = await r.pump(Promise.all(Array.from({ length: 16 }, () =>
    r.service.renderer('mode', { lease: r.lease, sessionId: 'a', action: 'get' }))));
  assert.ok(modes.every(mode => mode.autoSave === true));
  assert.equal(r.calls.filter(c => c.key === 'sessionGet').length, 1);
  assert.equal(r.writes().length, 0);
  r.sessions.a = 'D:/beta';
  const next = await r.pump(r.service.renderer('mode', { lease: r.lease, sessionId: 'a', action: 'get' }));
  assert.equal(next.autoSave, true);
  assert.equal(r.calls.filter(c => c.key === 'sessionGet').length, 2);
});

const obsolete = { memoryId: old.id, reason: '旧约定已被当前项目规则取代', evidence: '用户明确说明该约定已废弃，并要求核对后手动删除。' };
const reportOld = async (r, basis, items=[obsolete], sid='a', turn='turn1') => r.pump(r.service.reportOutdated({readToken:basis.readToken,items},r.ctx(sid,turn)));
const inspectOld = (r, report, action='get', memoryId=old.id, sid='a') => r.pump(r.service.renderer('outdated',{lease:r.lease,reportId:report.reportId,sessionId:sid,action,memoryId}));
test('outdated reporting, inspection, opening and ignoring never save, even with autoSave ON',async t=>{
  const r=await rig(t,{nativeSession:true});const initial=clone([...r.stores]);
  const result=await reportOld(r,await r.read());assert.equal(result.status,'reported');
  assert.equal(result.items[0].title,old.title);assert.equal(result.items[0].content,old.content);assert.deepEqual(result.saved,[]);
  const opened=await inspectOld(r,result,'open');assert.equal(opened.target.projectKey,'group:ga');assert.deepEqual(opened.target.memory,old);
  assert.equal(opened.target.sessionId,'a');assert.equal((await inspectOld(r,result)).items[0].state,'pending');
  assert.equal((await inspectOld(r,result,'dismiss')).items[0].state,'dismissed');
  assert.equal((await inspectOld(r,result,'open')).target,undefined);
  assert.equal(r.writes().length,0);assert.deepEqual([...r.stores],initial);
});
test('outdated reports reject invalid IDs, cross-session/turn tokens, expiration and forged deletion fields',async t=>{
  const r=await rig(t);const basis=await r.read();
  for(const [token,sid,turn] of [['fake','a','turn1'],[basis.readToken,'c','turn1'],[basis.readToken,'a','turn2']]) await assert.rejects(reportOld(r,{readToken:token},[obsolete],sid,turn),/Read current/);
  await assert.rejects(reportOld(r,basis,[{...obsolete,memoryId:'invented'}]),/Unknown memory/);
  for(const item of [{...obsolete,action:'delete'},{...obsolete,evidence:''},{...obsolete,title:'forged'},{...obsolete,reason:'字'.repeat(301)},{...obsolete,evidence:'token=abcdefghijklmnopqrstuvwxyz'}]) await assert.rejects(reportOld(r,basis,[item]));
  await assert.rejects(reportOld(r,basis,[obsolete,obsolete]));
  await assert.rejects(r.service.reportOutdated({readToken:basis.readToken,items:[obsolete],projectPath:'D:/beta'},r.ctx()));
  r.advance(300001);await assert.rejects(reportOld(r,basis),/Read current/);assert.equal(r.writes().length,0);
});
test('memory changes, session moves and group replacement invalidate reports without writes',async t=>{
  for(const change of ['content','session','group']) {
    const r=await rig(t);const basis=await r.read();
    if(change==='content')r.stores.get('ga')[0].content='新内容';
    if(change==='session')r.sessions.a='D:/beta';
    if(change==='group'){r.groups[0].id='replacement';r.stores.set('replacement',[old]);}
    if(change==='session')await assert.rejects(reportOld(r,basis),/Read current/);
    else assert.equal((await reportOld(r,basis)).status,'failed');
    assert.equal(r.writes().length,0);
  }
});
test('same unchanged memory is suppressed across rephrasing, turns and concurrent submissions in one session',async t=>{
  const r=await rig(t);const basis=await r.read();
  const results=await r.pump(Promise.all([r.service.reportOutdated({readToken:basis.readToken,items:[obsolete]},r.ctx()),r.service.reportOutdated({readToken:basis.readToken,items:[{...obsolete,reason:'换一种说法'}]},r.ctx())]));
  assert.deepEqual(results.map(v=>v.status).sort(),['reported','skipped']);
  const report=results.find(v=>v.status==='reported');await inspectOld(r,report,'dismiss');
  assert.equal((await reportOld(r,await r.read('a','turn2'),[obsolete],'a','turn2')).status,'skipped');
  assert.equal((await reportOld(r,await r.read('c'),[obsolete],'c')).status,'reported');assert.equal(r.writes().length,0);
});
test('review requires renderer lease and originating session; delete and approve actions do not exist',async t=>{
  const r=await rig(t);const result=await reportOld(r,await r.read());
  await assert.rejects(inspectOld(r,result,'get',old.id,'b'),/another session/);
  await assert.rejects(r.service.renderer('outdated',{reportId:result.reportId,sessionId:'a',action:'get'}),/lease/);
  for(const action of ['delete','approve','replace'])await assert.rejects(inspectOld(r,result,action),/not supported/);
  await assert.rejects(inspectOld(r,result,'open','forged'),/Unknown reminder/);assert.equal(r.writes().length,0);
});
test('old reminders detect changed or removed entries and never target replacements',async t=>{
  for(const mode of ['changed','missing','moved','expired','group']) {
    const r=await rig(t);const result=await reportOld(r,await r.read());
    if(mode==='changed')r.stores.get('ga')[0].content='已纠正';
    if(mode==='missing')r.stores.set('ga',[]);
    if(mode==='moved')r.sessions.a='D:/beta';
    if(mode==='expired')r.advance(900001);
    if(mode==='group'){r.groups[0].id='replacement';r.stores.set('replacement',[old]);}
    const opened=await inspectOld(r,result,'open');assert.equal(opened.target,undefined);
    if(['changed','missing'].includes(mode))assert.equal(opened.items[0].state,mode);else assert.ok(opened.errorCode);
    assert.equal(r.writes().length,0);
  }
});
test('unrelated new memories do not invalidate the exact unchanged reminder target',async t=>{
  const r=await rig(t);const result=await reportOld(r,await r.read());r.stores.get('ga').push({id:'other',title:lesson.title,content:lesson.content});
  assert.deepEqual((await inspectOld(r,result,'open')).target.memory,old);assert.equal(r.writes().length,0);
});
test('unloaded/recreated service has no actionable old reminder and loading never writes',async t=>{
  const r=await rig(t);const result=await reportOld(r,await r.read());r.service.stop();
  await assert.rejects(inspectOld(r,result),/lease/);
  const next=await rig(t);await assert.rejects(inspectOld(next,result),/expired/);assert.equal(next.writes().length,0);
});
test('guidance forbids GUI/shell deletion and distinguishes obsolescence evidence from age',()=>{
  const {GUIDANCE,receipt}=require('../knowstack-extension.js')._internals;
  assert.match(GUIDANCE,/plugin_local_project_memory_api_probe_report_outdated_memory/);
  assert.match(GUIDANCE,/Never use shell, GUI automation, database access or another tool to bypass/);assert.match(GUIDANCE,/Age, non-use/);
  assert.equal(receipt({toolName:'plugin_local_project_memory_api_probe_report_outdated_memory',details:{status:'reported'}}),undefined);
});

test('report returns a final-answer receipt bound to its real ID, skipped reports have no marker',async t=>{
  const r=await rig(t);const result=await reportOld(r,await r.read());
  assert.match(result.finalReminder,/⚠️ 知栈/);assert.ok(result.finalReminder.includes(old.title));
  const {finalReminderIds}=await import('../renderer/outdated-ui.mjs');
  assert.deepEqual(finalReminderIds({role:'assistant',content:result.finalReminder}),[result.reportId]);
  assert.equal((await reportOld(r,await r.read())).finalReminder,undefined);
  assert.equal(r.writes().length,0);
  const {GUIDANCE}=require('../knowstack-extension.js')._internals;
  assert.match(GUIDANCE,/finalReminder VERBATIM/);assert.match(GUIDANCE,/FINAL answer/);assert.match(GUIDANCE,/Do not invent report IDs/);
});

test('opening read and end-of-turn assessment with no novel lesson leave native memory unchanged',async t=>{
  const r=await rig(t);const before=clone([...r.stores]);
  for(const turn of ['turn1','turn2']) {
    const opening=await r.read('a',turn);assert.equal(opening.status,'read');assert.equal(opening.autoSave,true);
    assert.deepEqual(opening.entries,[old]);
  }
  assert.equal(r.writes().length,0);assert.deepEqual([...r.stores],before);
});
test('start reminder and end automatic save coexist without deleting the original entry',async t=>{
  const r=await rig(t);const opening=await r.read();const reminder=await reportOld(r,opening);
  assert.equal(reminder.status,'reported');assert.equal(r.writes().length,0);
  r.advance(300001);const closing=await r.read();const saved=await r.remember(closing);
  assert.equal(saved.status,'saved');assert.equal(r.writes().length,1);assert.deepEqual(r.stores.get('ga')[0],old);
  assert.equal((await inspectOld(r,reminder)).items[0].state,'pending');
  assert.equal((await r.remember(await r.read('a','turn2'),[lesson],'a','turn2')).status,'skipped');
  assert.equal(r.writes().length,1);
});
test('long turn refreshes expired opening basis and preserves a concurrent user memory before saving',async t=>{
  const r=await rig(t);const opening=await r.read();r.advance(300001);
  await assert.rejects(r.remember(opening),/Read current configured project memory/);
  r.stores.get('ga').push({id:'user-extra',title:'用户新增约定',content:'长任务期间用户新增的约定必须保留。'});
  const closing=await r.read();assert.equal(closing.entries.length,2);
  assert.equal((await r.remember(closing)).status,'saved');assert.equal(r.stores.get('ga').length,3);
  assert.equal(r.stores.get('ga')[1].id,'user-extra');assert.equal(r.writes().length,1);
});
test('start check does not override manual mode at end-of-turn save',async t=>{
  const r=await rig(t,{autoSave:false});assert.equal((await r.read()).autoSave,false);
  const result=await r.remember(await r.read());assert.equal(result.status,'awaiting_review');
  assert.equal(r.writes().length,0);assert.equal(r.config.autoSave,false);
});

test('updates preserve ID and unrelated memories, without an enable switch',async t=>{
  const r=await rig(t,{autoSave:false});const b=await r.read();
  const result=await r.pump(r.service.update({readToken:b.readToken,items:[{memoryId:old.id,title:'长期项目约束',content:'仓库主分支调整，但不可修改宿主的约束仍然适用。',evidence:'用户明确更新了分支约定。'}]},r.ctx()));
  assert.equal(result.status,'updated');assert.equal(result.updated[0].id,old.id);assert.equal(r.stores.get('ga')[0].id,old.id);assert.equal(r.writes().length,1);
});
test('autonomous deletion is refused by default, then only deletes named IDs',async t=>{
  const r=await rig(t);let b=await r.read();
  const args={readToken:b.readToken,items:[{memoryId:old.id,reason:'明确废弃',evidence:'用户明确取消该约定。'}]};
  assert.equal((await r.pump(r.service.delete(args,r.ctx()))).errorCode,'AUTO_DELETE_DISABLED');assert.equal(r.writes().length,0);
  r.config.autoDelete=true;b=await r.read();args.readToken=b.readToken;
  const result=await r.pump(r.service.delete(args,r.ctx()));assert.equal(result.status,'deleted');assert.deepEqual(result.deleted,[old]);assert.equal(r.stores.get('ga').length,0);
});
test('mutation needs evidence, known ID and fresh same-session basis',async t=>{
  const r=await rig(t);r.config.autoDelete=true;const b=await r.read();
  for(const items of [[{memoryId:'missing',reason:'明确废弃',evidence:'用户说明'}],[{memoryId:old.id,reason:'过时',evidence:''}]])await assert.rejects(r.service.delete({readToken:b.readToken,items},r.ctx()));
  await assert.rejects(r.service.update({readToken:b.readToken,items:[{memoryId:old.id,...lesson,evidence:'已验证'}]},r.ctx('b')));
  assert.equal(r.writes().length,0);
});
test('concurrent native edits refuse mutation instead of overwriting',async t=>{
  const r=await rig(t);const b=await r.read();r.stores.get('ga').push({id:'other',title:'其他条目',content:'保留我'});
  const result=await r.pump(r.service.update({readToken:b.readToken,items:[{memoryId:old.id,...lesson,evidence:'用户更新'}]},r.ctx()));
  assert.equal(result.status,'failed');assert.equal(result.errorCode,'STALE_BASIS');assert.equal(r.writes().length,0);
});

test('turning deletion off while queued prevents autonomous write',async t=>{
  const r=await rig(t);r.config.autoDelete=true;const b=await r.read();
  const pending=r.service.delete({readToken:b.readToken,items:[{memoryId:old.id,reason:'规则废弃',evidence:'用户明确取消'}]},r.ctx());await tick();await tick();r.config.autoDelete=false;
  const result=await r.pump(pending);assert.equal(result.errorCode,'AUTO_DELETE_DISABLED');assert.equal(r.writes().length,0);
});
test('update and deletion lost response each block further writes without replay',async t=>{
  for(const op of ['update','delete']){
    const r=await rig(t,{loseSaveResponse:true});r.config.autoDelete=true;const b=await r.read();
    const items=op==='update'?[{memoryId:old.id,...lesson,evidence:'新事实已验证'}]:[{memoryId:old.id,reason:'明确废弃',evidence:'用户明确说明'}];
    const result=await r.pump(r.service[op]({readToken:b.readToken,items},r.ctx()));assert.equal(result.status,'unverified');assert.equal(r.writes().length,1);
    const next=await r.remember(await r.read(),[{title:'禁止补写',content:'上次写入未确认前不能继续写入新的项目事实。'}]);
    assert.equal(next.errorCode,'PREVIOUS_WRITE_UNVERIFIED');assert.equal(r.writes().length,1);
  }
});
test('editor saves use fresh native snapshots, one-use tokens and preserve user IDs',async t=>{
  const r=await rig(t);const context={sessionId:'a',turnId:'editor:a'};
  const b=await r.pump(r.service.editor({action:'read'},context));assert.equal(b.project.key,'group:ga');
  const entries=[{...old,content:'用户修改后的长期约束'}];const args={action:'save',readToken:b.readToken,entries};
  const result=await r.pump(r.service.editor(args,context));assert.equal(result.status,'replaced');assert.equal(r.stores.get('ga')[0].id,old.id);
  assert.equal((await r.pump(r.service.editor(args,context))).errorCode,'STALE_BASIS');assert.equal(r.writes().length,1);
});
test('update preserves every unrelated entry and queued renderer job cannot be claimed twice',async t=>{
  const extra={id:'keep',title:'独立项目约束',content:'不可修改宿主源码'};const r=await rig(t,{entries:[old,extra]});const b=await r.read();
  const pending=r.service.update({readToken:b.readToken,items:[{memoryId:old.id,...lesson,evidence:'新事实已核对'}]},r.ctx());await tick();await tick();
  const jobs=await Promise.all([r.service.renderer('next',{lease:r.lease}),r.service.renderer('next',{lease:r.lease})]);assert.equal(jobs.filter(Boolean).length,1);
  const job=jobs.find(Boolean);await r.service.renderer('report',{lease:r.lease,id:job.id,result:await r.native.runNativeJob(r.bridge,job)});
  assert.equal((await pending).status,'updated');assert.deepEqual(r.stores.get('ga')[1],extra);
});
test('permission revoked just before delete save is enforced by final renderer authorization',async t=>{
  const r=await rig(t);r.config.autoDelete=true;const b=await r.read();
  const pending=r.service.delete({readToken:b.readToken,items:[{memoryId:old.id,reason:'已废弃',evidence:'用户明确说明'}]},r.ctx());await tick();await tick();
  const job=await r.service.renderer('next',{lease:r.lease});r.config.autoDelete=false;
  const result=await r.native.runNativeJob(r.bridge,job,{authorize:async()=> (await r.service.renderer('authorize',{lease:r.lease,id:job.id})).allowed});
  await r.service.renderer('report',{lease:r.lease,id:job.id,result});assert.equal((await pending).errorCode,'AUTO_DELETE_DISABLED');assert.equal(r.writes().length,0);
});

test('two renderers cannot claim the same append while awaiting settings',async t=>{
  const r=await rig(t);const b=await r.read();const pending=r.service.remember({readToken:b.readToken,items:[lesson]},r.ctx());await tick();await tick();
  const jobs=await Promise.all([r.service.renderer('next',{lease:r.lease}),r.service.renderer('next',{lease:r.lease})]);
  assert.equal(jobs.filter(Boolean).length,1);const job=jobs.find(Boolean);
  await r.service.renderer('report',{lease:r.lease,id:job.id,result:await r.native.runNativeJob(r.bridge,job)});assert.equal((await pending).status,'saved');assert.equal(r.writes().length,1);
});
test('read returns the trusted source session ID for durable conversation indexes',async t=>{
  const r=await rig(t);const result=await r.read('a');assert.equal(result.sessionId,'a');assert.equal(result.autoDelete,false);assert.equal(r.writes().length,0);
});

test('editor displays the existing host project name instead of its directory path',async t=>{
  const r=await rig(t);r.groups[0].name='用户重命名的项目';
  const result=await r.pump(r.service.editor({action:'read'},r.ctx()));
  assert.equal(result.status,'read');assert.equal(result.project.name,'用户重命名的项目');
  assert.equal(result.project.path,'d:/alpha');assert.equal(r.writes().length,0);
});

test('append capacity is checked after deduplication and before any native save', async t => {
  const entries = n => Array.from({length:n},(_,i)=>({id:'existing-'+i,title:'条目'+i,content:'内容'+i}));
  for (const [count, items] of [[2000,[lesson]],[1999,[lesson,{title:'另一条',content:'另一条新的记忆'}]]]) {
    const r = await rig(t,{entries:entries(count)}), result = await r.remember(await r.read(),items);
    assert.equal(result.errorCode,'MEMORY_CAPACITY_EXCEEDED'); assert.equal(result.status,'failed');
    assert.equal(r.writes().length,0); assert.equal((await r.read()).entries.length,count);
  }
  const full = await rig(t,{entries:[{id:'existing',title:lesson.title,content:lesson.content},...entries(1999)]});
  assert.equal((await full.remember(await full.read())).status,'skipped'); assert.equal(full.writes().length,0);
  const room = await rig(t,{entries:entries(1999)});
  assert.equal((await room.remember(await room.read())).status,'saved'); assert.equal(room.stores.get('ga').length,2000);
});
test('native bridge independently refuses an append that would exceed capacity', async t => {
  const r = await rig(t,{entries:Array.from({length:2000},(_,i)=>({id:'entry-'+i,title:'旧条目'+i,content:'旧内容'+i}))});
  const job = {operation:'read',sessionId:'a',projectPath:'D:/alpha',expiresAt:Date.now()+1000};
  const basis = await r.native.runNativeJob(r.bridge,job);
  const result = await r.native.runNativeJob(r.bridge,{...job,operation:'append',binding:basis.binding,stamp:basis.stamp,items:await validateItems([lesson])});
  assert.equal(result.status,'failed'); assert.equal(result.errorCode,'MEMORY_CAPACITY_EXCEEDED'); assert.equal(r.writes().length,0);
});
test('editor validation rejects changed invalid fields without consuming the token', async t => {
  const r = await rig(t), context={sessionId:'a',turnId:'editor:a'};
  const basis=await r.pump(r.service.editor({action:'read'},context));
  for (const patch of [{title:'字'.repeat(25)},{content:'字'.repeat(301)},{title:'标题\n换行'},{content:'token=abcdefghijklmnopqrstuvwxyz'}]) {
    const result=await r.pump(r.service.editor({action:'save',readToken:basis.readToken,entries:[{...old,...patch}]},context));
    assert.equal(result.errorCode,'INVALID_ENTRIES'); assert.equal(r.writes().length,0);
  }
  const result=await r.pump(r.service.editor({action:'save',readToken:basis.readToken,entries:[{...old,content:'修正后的正文'}]},context));
  assert.equal(result.status,'replaced'); assert.equal(r.writes().length,1);
});
test('legacy long fields remain readable and can be repaired one field at a time', async t => {
  const legacy={id:'legacy',title:'字'.repeat(25),content:'字'.repeat(301)}, r=await rig(t,{entries:[legacy,old]}), context=r.ctx();
  let basis=await r.pump(r.service.editor({action:'read'},context));
  let result=await r.pump(r.service.editor({action:'save',readToken:basis.readToken,entries:[legacy,{...old,content:'只改另一条'}]},context));
  assert.equal(result.status,'replaced'); assert.deepEqual(r.stores.get('ga')[0],legacy);
  basis=await r.pump(r.service.editor({action:'read'},context));
  result=await r.pump(r.service.editor({action:'save',readToken:basis.readToken,entries:[{...legacy,title:'修正标题'},r.stores.get('ga')[1]]},context));
  assert.equal(result.status,'replaced'); assert.equal(r.stores.get('ga')[0].content,legacy.content);
});
test('expired editor token is explicitly rejected even when no other request sweeps it',async t=>{
  const r=await rig(t),context=r.ctx(),basis=await r.pump(r.service.editor({action:'read'},context)); r.advance(300001);
  const result=await r.pump(r.service.editor({action:'save',readToken:basis.readToken,entries:[{...old,content:'过期提交'}]},context));
  assert.equal(result.errorCode,'READ_TOKEN_EXPIRED'); assert.equal(result.status,'failed'); assert.equal(r.writes().length,0);
});
test('waiting renderer is awakened by enqueue without waiting for the idle timeout',async t=>{
  const r=await rig(t); let settled=false;
  const next=r.service.renderer('next',{lease:r.lease,waitMs:1000}).then(job=>{settled=true;return job;});
  await tick(); assert.equal(settled,false);
  const reading=r.service.read({},r.ctx()),job=await next;
  assert.equal(job.operation,'read');
  await r.service.renderer('report',{lease:r.lease,id:job.id,result:await r.native.runNativeJob(r.bridge,job)});
  assert.equal((await reading).status,'read');
  const waiting=r.service.renderer('next',{lease:r.lease,waitMs:1000});
  await r.service.stop(); assert.equal(await waiting,null);
});
test('idle long poll is bounded and concurrent waiters cannot claim the same task',async t=>{
  const r=await rig(t);
  assert.equal(await r.service.renderer('next',{lease:r.lease,waitMs:5}),null);
  const polls=[r.service.renderer('next',{lease:r.lease,waitMs:1000}),r.service.renderer('next',{lease:r.lease,waitMs:1000})];
  const reading=r.service.read({},r.ctx()),jobs=await Promise.all(polls),job=jobs.find(Boolean);
  assert.equal(jobs.filter(Boolean).length,1);
  await r.service.renderer('report',{lease:r.lease,id:job.id,result:await r.native.runNativeJob(r.bridge,job)});
  assert.equal((await reading).status,'read');
});

test('formal view refreshes an expired editor token but never overwrites a changed revision',async t=>{
  const {createViewClient}=await import('../renderer/view-client.mjs');
  const {createMemoryEditor}=await import('../renderer/memory-editor.mjs');
  for(const concurrent of [false,true]) {
    const r=await rig(t),context={sessionId:'a',turnId:'editor:a'};
    const client=createViewClient({async invoke(channel,args){
      if(channel==='memory.context')return{sessionId:'a',projectPath:'D:/alpha'};
      if(channel==='memory.mode')return{autoSave:true,autoDelete:false};
      if(channel==='memory.editor')return r.pump(r.service.editor(args,context));
      throw Error('Unexpected test channel');
    }},{schedule:()=>0,unschedule(){}});
    const editor=createMemoryEditor(client.access,{context:client.context});t.after(()=>{editor.stop();client.stop();});
    await editor.load();editor.update(old.id,'content','长时间编辑后的草稿');r.advance(300001);
    if(concurrent)r.stores.get('ga')[0].content='另一窗口的新原文';
    await editor.save();assert.equal(r.writes().length,concurrent?0:1);
    assert.equal(editor.getState().entries[0].content,'长时间编辑后的草稿');
    assert.equal(editor.getState().dirty,concurrent);
    if(concurrent)assert.equal(editor.getState().needsRefresh,true);
  }
});
test('missing review receipts return explicit expiry only for read-only lookup',async t=>{
  const r=await rig(t),args={lease:r.lease,sessionId:'a',batchId:'missing',action:'get'};
  assert.equal((await r.service.renderer('review',args)).status,'expired');
  await assert.rejects(r.service.renderer('review',{...args,action:'approve'}),/expired/);
  assert.equal(r.writes().length,0);
});

test('旧原生服务仍保留未变化的历史字段，只校验变更值',async t=>{
  for(const [legacy,patch] of [
    [{...old,title:'字'.repeat(25)},{content:'只修正正文'}],
    [{...old,title:'旧\n标题'},{content:'只修正正文'}],
    [{...old,title:''},{content:'只修正正文'}],
    [{...old,content:'字'.repeat(301)},{title:'只修正标题'}],
  ]) {
    const r=await rig(t,{entries:[legacy]}),basis=await r.read(),item={memoryId:old.id,title:legacy.title,content:legacy.content,...patch,evidence:'已核对这次修改，只修正变化字段。'};
    const result=await r.pump(r.service.update({readToken:basis.readToken,items:[item]},r.ctx()));
    assert.equal(result.status,'updated');assert.equal(r.writes().length,1);
    assert.deepEqual(r.stores.get('ga')[0],{id:old.id,title:item.title,content:item.content});
    const fresh=await r.read();
    await assert.rejects(r.pump(r.service.update({readToken:fresh.readToken,items:[{...item,title:'新'.repeat(25)}]},r.ctx())));
    await assert.rejects(r.pump(r.service.update({readToken:fresh.readToken,items:[{...item,content:'新'.repeat(301)}]},r.ctx())));
    assert.equal(r.writes().length,1);
  }
});
test('一键同步把原生记忆并入 PowerContext，重复执行幂等且不改原生', async t => {
  const store = []; const appended = [];
  const powerContext = {
    async read(owner) {
      return { status: 'read', scopeId: 'scp-sync',
        binding: { kind: 'powercontext', identity: 'sync', baseUrl: 'http://127.0.0.1:18473', projectPath: owner.projectPath, name: 'alpha' },
        entries: store.map((entry, index) => ({ id: `p-${index}`, ...entry })), refs: {}, stamp: `stamp-${store.length}` };
    },
    async append(owner, basis, items) {
      appended.push(...clone(items));
      store.push(...items.map(({ title, content }) => ({ title, content })));
      return { after: { ...basis, entries: store.map((entry, index) => ({ id: `p-${index}`, ...entry })), stamp: `stamp-${store.length}` }, saved: [], created: new Map() };
    },
  };
  const r = await rig(t, { storageBackend: 'powercontext', powerContext });
  const first = await r.pump(r.service.renderer('sync', { lease: r.lease, sessionId: 'a' }));
  assert.equal(first.status, 'synced', JSON.stringify(first));
  assert.equal(first.added, 1);
  assert.equal(appended[0].title, old.title);
  assert.equal(appended[0].content, old.content);

  const second = await r.pump(r.service.renderer('sync', { lease: r.lease, sessionId: 'a' }));
  assert.equal(second.added, 0);
  assert.equal(second.duplicates, 1);
  assert.equal(store.length, 1);
  assert.equal(r.writes().length, 0, '同步不应改动原生记忆');
});
test('未选择 PowerContext 时同步被拒绝，不写任何后端', async t => {
  const r = await rig(t);
  const result = await r.pump(r.service.renderer('sync', { lease: r.lease, sessionId: 'a' }));
  assert.equal(result.errorCode, 'SYNC_REQUIRES_POWERCONTEXT');
  assert.equal(r.writes().length, 0);
});
test('同步遇到结果不明立即中止，并把该目标标记为待核对', async t => {
  let calls = 0;
  const powerContext = {
    async read(owner) {
      return { status: 'read', scopeId: 'scp-sync',
        binding: { kind: 'powercontext', identity: 'sync', baseUrl: 'http://127.0.0.1:18473', projectPath: owner.projectPath, name: 'alpha' },
        entries: [], refs: {}, stamp: 'stamp-0' };
    },
    async append() {
      calls++;
      throw Object.assign(new Error('timeout'), { code: 'POWERCONTEXT_TIMEOUT', powerContextAttempted: true });
    },
  };
  const r = await rig(t, { storageBackend: 'powercontext', powerContext });
  const first = await r.pump(r.service.renderer('sync', { lease: r.lease, sessionId: 'a' }));
  assert.equal(first.status, 'unverified', JSON.stringify(first));
  assert.equal(first.errorCode, 'POWERCONTEXT_TIMEOUT');
  assert.equal(first.added, 0);
  assert.equal(first.remaining, 0);
  assert.equal(calls, 1);
  const second = await r.pump(r.service.renderer('sync', { lease: r.lease, sessionId: 'a' }));
  assert.equal(second.errorCode, 'PREVIOUS_WRITE_UNVERIFIED');
  assert.equal(calls, 1, '待核对的目标必须阻止后续同步写入');
  assert.equal(r.writes().length, 0);
});
function autoPower(readError = null, entries = []) {
  return {
    async read(owner) {
      const error = typeof readError === 'function' ? readError() : readError;
      if (error) throw Object.assign(new Error(error), { code: error });
      return { status: 'read', scopeId: 'scp-auto',
        binding: { kind: 'powercontext', identity: 'auto', baseUrl: 'http://127.0.0.1:18473', projectPath: owner.projectPath, name: 'alpha' },
        entries: entries.map((entry, index) => ({ id: `p-${index}`, ...entry })), refs: {}, stamp: 'stamp-auto' };
    },
  };
}
test('自动模式在服务正常时路由到 PowerContext，并在读取结果里标注 route', async t => {
  const r = await rig(t, { storageBackend: 'auto', powerContext: autoPower(null, [{ title: '远端条目', content: '来自 PowerContext。' }]) });
  const read = await r.read();
  assert.equal(read.status, 'read', JSON.stringify(read));
  assert.equal(read.backend, 'powercontext');
  assert.equal(read.configuredBackend, 'auto');
  assert.equal(read.route, 'auto');
  assert.equal(read.fallbackReason, undefined);
  assert.equal(r.calls.length, 0, '健康时不应读取原生记忆');
});
test('自动模式下服务不可达时降级到原生并标注原因', async t => {
  const r = await rig(t, { storageBackend: 'auto', powerContext: autoPower('POWERCONTEXT_UNAVAILABLE') });
  const read = await r.read();
  assert.equal(read.status, 'read', JSON.stringify(read));
  assert.equal(read.backend, 'native');
  assert.equal(read.route, 'auto-fallback');
  assert.equal(read.fallbackReason, 'POWERCONTEXT_UNAVAILABLE');
  assert.ok(read.entries.some(entry => entry.id === old.id), '降级后应读到原生记忆');
});
test('自动模式降级期间写入只进原生，恢复后旧读取凭证失效', async t => {
  let healthy = false;
  const r = await rig(t, { storageBackend: 'auto',
    powerContext: autoPower(() => healthy ? null : 'POWERCONTEXT_UNAVAILABLE') });
  const degraded = await r.read();
  assert.equal(degraded.route, 'auto-fallback');
  const saved = await r.remember(degraded);
  assert.equal(saved.status, 'saved', JSON.stringify(saved));
  assert.equal(r.writes().length, 1, '降级期间的新记忆必须落到原生');
  healthy = true;
  r.advance(31000);
  const recovered = await r.read();
  assert.equal(recovered.backend, 'powercontext');
  assert.equal(recovered.route, 'auto');
  await assert.rejects(r.remember(degraded), /Read current configured project memory/);
});
test('显式 PowerContext 不可达时仍失败关闭，绝不回退原生', async t => {
  const r = await rig(t, { storageBackend: 'powercontext',
    powerContext: { health: async () => ({ ok: false, code: 'POWERCONTEXT_UNAVAILABLE' }),
      async read() { throw Object.assign(new Error('down'), { code: 'POWERCONTEXT_UNAVAILABLE' }); } } });
  const read = await r.read();
  assert.equal(read.errorCode, 'POWERCONTEXT_UNAVAILABLE');
  assert.equal(r.calls.length, 0, '显式模式不得读取原生记忆');
});
test('未设置 storageBackend 时默认是自动路由', async t => {
  const r = await rig(t, { powerContext: autoPower(null, [{ title: '远端条目', content: '来自 PowerContext。' }]) });
  const read = await r.read();
  assert.equal(read.status, 'read', JSON.stringify(read));
  assert.equal(read.configuredBackend, 'auto', '默认必须是自动模式');
  assert.equal(read.route, 'auto');
  assert.equal(read.backend, 'powercontext');
});
test('后台定时释放降级结论后，真实读取恢复时自动切回 PowerContext', async t => {
  let healthy = false, attempts = 0;
  const powerContext = {
    async read(owner) {
      attempts += 1;
      if (!healthy) throw Object.assign(new Error('down'), { code: 'POWERCONTEXT_UNAVAILABLE' });
      return { status: 'read', scopeId: 'scp-auto',
        binding: { kind: 'powercontext', identity: 'auto', baseUrl: 'http://127.0.0.1:18473', projectPath: owner.projectPath },
        entries: [], refs: {}, stamp: 'stamp-auto' };
    },
  };
  const r = await rig(t, { powerContext, routeCheckMs: 5 });
  const first = await r.read();
  assert.equal(first.route, 'auto-fallback', '服务不可用时应先降级');
  healthy = true;
  await new Promise(resolve => setTimeout(resolve, 60));
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.ok(attempts >= 1, '必须先经过真实读取才能确认降级');
  const after = await r.read();
  assert.ok(attempts >= 2, '释放降级结论后必须重新尝试真实 PowerContext 读取');
  assert.equal(after.backend, 'powercontext');
  assert.equal(after.route, 'auto');
});
test('后端设置可保存新的回环 Local Server 地址并拒绝非回环地址', async t => {
  const r = await rig(t, { storageBackend: 'native' });
  const saved = await r.service.renderer('backend', { lease: r.lease, action: 'set', powerContextBaseUrl: 'http://127.0.0.1:18481/' });
  assert.equal(saved.powerContextBaseUrl, 'http://127.0.0.1:18481');
  assert.equal(r.config.storageBackend, 'native', '只改地址不得改变后端选择');
  await assert.rejects(r.service.renderer('backend', { lease: r.lease, action: 'set', powerContextBaseUrl: 'http://example.com:18473' }),
    { code: 'POWERCONTEXT_INVALID_URL' });
  await assert.rejects(r.service.renderer('backend', { lease: r.lease, action: 'set', powerContextBaseUrl: 'http://127.0.0.1:18481/path' }),
    { code: 'POWERCONTEXT_INVALID_URL' });
  assert.equal(r.config.powerContextBaseUrl, 'http://127.0.0.1:18481', '非法地址不得覆盖有效设置');
});
test('自动模式忽略独立健康探测失败，只用正式 PowerContext 读取决定路由', async t => {
  let healthCalls = 0;
  const powerContext = autoPower(null, [{ title: '远端', content: '正式 API 可读。' }]);
  powerContext.health = async () => { healthCalls += 1; throw new Error('host GET probe failed'); };
  const r = await rig(t, { storageBackend: 'auto', powerContext });
  const read = await r.read();
  assert.equal(read.backend, 'powercontext', '健康探测失败不得覆盖正式 API 的成功');
  assert.equal(healthCalls, 0, '自动路由不得再调用独立健康探测');
});
test('自动模式遇到未授权或权限拒绝时失败关闭，不降级到原生', async t => {
  for (const code of ['POWERCONTEXT_UNAUTHORIZED', 'POWERCONTEXT_PERMISSION_DENIED']) {
    const r = await rig(t, { storageBackend: 'auto', powerContext: autoPower(code) });
    const read = await r.read();
    assert.equal(read.errorCode, code);
    assert.equal(r.calls.length, 0, '鉴权失败不得静默读取原生');
  }
});
