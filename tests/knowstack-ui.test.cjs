'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const root = path.join(__dirname, '..');
const manifest = require('../manifest.json');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function rendererHarness(handler = async method => method === 'mode' ? {autoSave:false} : null, bridge, { poll = false, capabilities, onConnect } = {}) {
  const {unwrapResult,STATUS_LABELS,OPERATION_ERRORS}=await import('../renderer/receipt-state.mjs');
  const {SETTINGS_CSS}=await import('../renderer/settings-ui.mjs');
  const {createMemoryAccess}=await import('../renderer/memory-editor.mjs');
  const {MEMORY_CSS}=await import('../renderer/memory-ui.mjs');
  const {THEME_CSS}=await import('../renderer/theme.mjs');
  const {notifyRendererChange}=await import('../renderer/view-client.mjs');
  const {makeOutdatedCard,makeOutdatedEntry,createReminderEditor,OUTDATED_CSS}=await import('../renderer/outdated-ui.mjs');
  const source=fs.readFileSync(path.join(root,'renderer/knowstack.mjs'),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'')
    .replace("import('./legacy-native-worker.mjs')", 'loadLegacyNativeWorker()');
  const values=[]; const deps=new Map(); const cleanups=new Map(); const effects=[];
  let cursor=0; const timeouts=new Set(); const registrations=[]; let disposed=0; let updates=0; const calls=[];
  let accessCreated=0,workerImports=0;
  const React={
    createElement:(type,props,...children)=>({type,props:props??{},children:children.flat()}),
    useState(initial){const i=cursor++;if(!(i in values))values[i]=typeof initial==='function'?initial():initial;return[values[i],v=>{updates++;values[i]=typeof v==='function'?v(values[i]):v;}];},
    useRef(initial){const i=cursor++;if(!(i in values))values[i]={current:initial};return values[i];},
    useEffect(fn,next){const i=cursor++;const previous=deps.get(i);if(!previous||next.some((v,n)=>v!==previous[n])){deps.set(i,next);effects.push(()=>{cleanups.get(i)?.();cleanups.set(i,fn());});}},
  };
  const timers={
    setTimeout(fn,ms){const timer={fn(){timeouts.delete(timer);return fn();},ms,unref(){}};timeouts.add(timer);return timer;},
    clearTimeout(timer){timeouts.delete(timer);},
  };
  const sandbox={module:{exports:{}},React,unwrapResult,STATUS_LABELS,OPERATION_ERRORS,notifyRendererChange,SETTINGS_CSS,MEMORY_CSS,THEME_CSS,makeOutdatedCard,makeOutdatedEntry,createReminderEditor,OUTDATED_CSS,
    piDesktop:bridge,console,...timers,
    async loadLegacyNativeWorker(){
      workerImports++;
      const workerSource=fs.readFileSync(path.join(root,'renderer/legacy-native-worker.mjs'),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'');
      const worker={module:{exports:{}},...timers,
        createMemoryAccess(value){accessCreated++;return createMemoryAccess(value);},
        runNativeJob:bridge ? (await import('../renderer/native-memory.mjs')).runNativeJob : async()=>{throw Error('No native job expected in UI-only tests');},
      };
      vm.runInNewContext(workerSource+'\nmodule.exports={startLegacyNativeWorker};',worker);
      return worker.module.exports;
    },
  };
  vm.runInNewContext(source+'\nmodule.exports={onLoad,onUnload,makeCard};',sandbox);
  const pi={
    dispatch:async(action,payload)=>{
      assert.equal(action,'plugin.call');calls.push(payload);
      if(payload.method==='connect'){
        assert.equal(payload.args.version,manifest.version);
        await onConnect?.({calls,timeouts,accessCreated:()=>accessCreated,workerImports:()=>workerImports});
        return{lease:'lease',...(capabilities===undefined?{}:{capabilities})};
      }
      if(payload.method==='next'&&!poll)return null;
      return handler(payload.method,payload.args);
    },
    ui:{injectStyle(css){assert.match(css,/focus-visible/);assert.ok(css.includes(THEME_CSS),'主题样式必须继续注入');return()=>{disposed++;};}},
    slots:{register(definition){registrations.push(definition);return()=>{disposed++;};}},
  };
  await sandbox.module.exports.onLoad(pi);
  return {calls,timeouts,registrations,accessCreated:()=>accessCreated,workerImports:()=>workerImports,
    runTimers(ms){for(const timer of [...timeouts])if(timer.ms===ms)timer.fn();},
    stateUpdates:()=>updates,
    render(props, tool='read_memory'){cursor=0;const registration=registrations.find(r=>tool==='entryExtra'?r.slot===tool:r.toolName===tool);let tree=registration.component(props);const expand=node=>{if(!node||typeof node!=='object')return node;if(typeof node.type==='function')return expand(node.type(node.props));return{...node,children:node.children.map(expand)};};tree=expand(tree);while(effects.length)effects.shift()();return tree;},
    cleanup(){for(const fn of cleanups.values())if(typeof fn==='function')fn();cleanups.clear();sandbox.module.exports.onUnload();},
    disposed:()=>disposed,
  };
}
function nodes(tree,type) {
  if(!tree||typeof tree!=='object')return[];
  return [...(tree.type===type?[tree]:[]),...(tree.children??[]).flatMap(child=>nodes(child,type))];
}
function text(tree) {
  if(typeof tree==='string')return tree;
  if(!tree||typeof tree!=='object')return'';
  return(tree.children??[]).map(text).join(' ');
}
const lesson={title:'缓存结构升级',content:'缓存结构升级后，必须清理旧缓存再运行。'};
const manual={batchId:'batch',sessionId:'a',status:'awaiting_review',items:[lesson],saved:[],skipped:[]};
const props=result=>({sessionId:'a',toolStatus:'success',toolResult:result});
function deferred() {
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
const reviews=(r,action)=>r.calls.filter(c=>c.method==='review'&&c.args.action===action);

test('回执区分候选持久化、审核记录与旧条目待核验状态',async()=>{
  const {STATUS_LABELS}=await import('../renderer/receipt-state.mjs');
  const {GOVERNANCE_STATUS_LABELS}=await import('../renderer/memory-ui.mjs');
  for(const status of ['confirmed','candidate','rejected','revoked','unverified'])assert.ok(STATUS_LABELS[status]);
  assert.match(STATUS_LABELS.confirmed,/已确认/);
  assert.equal(STATUS_LABELS.candidate,'已保存为候选 · 尚未生效');assert.equal(STATUS_LABELS.awaiting_review,STATUS_LABELS.candidate);
  assert.match(STATUS_LABELS.rejected,/已拒绝.*保留审核记录/);assert.match(STATUS_LABELS.revoked,/已撤回/);
  assert.match(STATUS_LABELS.unverified,/操作结果待确认.*项目记忆/);assert.doesNotMatch(STATUS_LABELS.unverified,/原生/);
  assert.match(GOVERNANCE_STATUS_LABELS.unverified,/待核验.*旧条目/);assert.notEqual(STATUS_LABELS.unverified,GOVERNANCE_STATUS_LABELS.unverified);
});

test('JSON 握手等待期间及加载完成后都不导入 worker、不创建原生队列、不领取或回报',async()=>{
  const r=await rendererHarness(async()=>{throw Error('JSON UI 不应访问原生服务');},undefined,{
    capabilities:{nativeWorker:false,backend:'json-file'},
    async onConnect(state){
      await tick();
      assert.deepEqual(state.calls.map(call=>call.method),['connect']);
      assert.equal(state.accessCreated(),0);assert.equal(state.workerImports(),0);assert.equal(state.timeouts.size,0);
    },
  });
  try{
    await tick();r.runTimers(0);r.runTimers(300);await tick();
    assert.equal(r.calls.filter(call=>['next','authorize','report'].includes(call.method)).length,0);
    assert.equal(r.accessCreated(),0);assert.equal(r.workerImports(),0);assert.equal(r.timeouts.size,0);
  }finally{r.cleanup();}
});

test('稳定文件错误码在回执卡上提供可操作中文说明',async()=>{
  const {OPERATION_ERRORS}=await import('../renderer/receipt-state.mjs');
  const r=await rendererHarness();
  try{for(const errorCode of ['JSON_FILE_TIMEOUT','JSON_FILE_BUSY','MEMORY_QUEUE_TIMEOUT','MEMORY_CANCELLED','PLUGIN_UNLOADED','MEMORY_STORAGE_LIMIT']){
    const input=props({status:'failed',errorCode});r.render(input);const tree=r.render(input);
    assert.ok(text(tree).includes(OPERATION_ERRORS[errorCode]));assert.doesNotMatch(text(tree),/回读验证成功/);
  }}finally{r.cleanup();}
});

test('renderer loads only new cards, polls no write on load, disposes registrations',async()=>{
  const r=await rendererHarness();
  assert.deepEqual(r.registrations.filter(x=>x.slot==='toolCard').map(x=>x.toolName),['read_memory','search_memory','remember','deprecate_memory','revoke_memory','report_outdated_memory']);
  assert.equal(r.registrations.filter(x=>x.slot==='entryExtra').length,1);
  assert.equal(r.calls.some(x=>['review','report'].includes(x.method)),false);
  await tick();
  assert.equal(r.calls.filter(x=>x.method==='next').length,1,'首个领取立即启动');
  assert.equal(r.calls.at(-1).args.waitMs,1000);
  assert.equal(r.timeouts.size,1);assert.equal([...r.timeouts][0].ms,0);
  r.runTimers(0);await tick();
  assert.equal(r.calls.filter(x=>x.method==='next').length,2);
  r.cleanup();assert.equal(r.timeouts.size,0);assert.equal(r.disposed(),8);
});
test('search card shows ranked subset, size guidance, and no writable project-mode controls',async()=>{
  const r=await rendererHarness(async(method,args)=>{assert.notEqual(method,'mode');return null;});
  try{
    const result={status:'searched',sessionId:'a',readToken:'token',totalEntries:2000,matchedCount:17,returnedCount:1,
      truncatedResults:true,entries:[{id:'hit',title:'构建缓存',content:'命中正文',matchedFields:['title','content']}]};
    const tree=r.render(props(result),'search_memory');
    assert.match(text(tree),/匹配 17 条/);assert.match(text(tree),/项目共 2000 条/);assert.match(text(tree),/命中正文/);
    assert.match(text(tree),/调用 read_memory/);assert.equal(nodes(tree,'input').length,0);
    assert.equal(r.calls.some(call=>call.method==='mode'),false);
  }finally{r.cleanup();}
});
test('poll and shared memory queue recover from a hung read or session job', async t => {
  for (const operation of ['read', 'session']) await t.test(operation, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
    let release;
    const hung = new Promise(resolve => { release = resolve; });
    const success = data => ({ ok: true, data });
    const session = id => success({ session: { id, projectPath: 'D:/a' } });
    const invoked = []; let hungCalls = 0;
    const bridge = {
      channels: { invoke: { sessionGet: 'session', projectGroupList: 'groups', projectGroupMemoryGet: 'memory' } },
      invoke(channel, input) {
        invoked.push([channel, input?.id]);
        if (channel === 'session' && input.id === 'hung' && ++hungCalls === 1) return hung;
        if (channel === 'session') return session(input.id);
        if (channel === 'groups') return success({ groups: [{ id: 'group', roots: [{ path: 'D:/a' }] }] });
        return success({ memory: { content: '', entries: [] } });
      },
    };
    // 读取应可并发；超时只结束当前回执，底层迟到结果不能恢复作业。
    const jobs = [
      { id: 'first', operation, sessionId: 'hung', projectPath: 'D:/a', expiresAt: 1100 },
      operation === 'session'
        ? { id: 'following', operation: 'session', sessionId: 'hung', projectPath: 'D:/a', expiresAt: 1300 }
        : { id: 'following', operation: 'read', sessionId: 'healthy', projectPath: 'D:/a', expiresAt: 1300 },
    ];
    const reports = [];
    const r = await rendererHarness(async (method, args) => {
      if (method === 'next') return jobs.shift();
      assert.equal(method, 'report');
      reports.push([args.id, args.result.status, args.result.errorCode]);
      return { accepted: args.id !== 'first' }; // 主进程可能已删除超时作业。
    }, bridge, { poll: true });
    try {
      await tick();
      const expectedInvoked = operation === 'session'
        ? [['session', 'hung'], ['session', 'hung']]
        : [['session', 'hung'], ['session', 'healthy'], ['groups', undefined], ['memory', undefined]];
      assert.deepEqual(invoked, expectedInvoked, '同项目读取不应等待 Renderer 车道');
      assert.ok(r.calls.filter(x => x.method === 'next').length >= 2, '领取循环应持续消费后续作业');
      for (let i = 0; i < 5 && reports.length === 0; i++) await tick();
      assert.deepEqual(reports, [['following', operation, undefined]]);

      t.mock.timers.tick(99);
      r.runTimers(0);
      await tick();
      assert.deepEqual(reports, [['following', operation, undefined]]);
      assert.deepEqual(invoked, expectedInvoked);

      t.mock.timers.tick(1);
      await tick();
      r.runTimers(0);
      await tick();
      assert.deepEqual(reports, [['following', operation, undefined], ['first', 'failed', 'EXPIRED_OR_UNLOADED']]);
      assert.deepEqual(invoked, expectedInvoked);

      t.mock.timers.setTime(1000); // 即使墙钟回拨，迟到的成功响应也不能继续作业。
      release(session('hung'));
      await tick();
      assert.equal(invoked.length, operation === 'session' ? 2 : 4);
      assert.equal(reports.length, 2);
    } finally { r.cleanup(); }
  });
});
test('poll starts reads for different projects concurrently', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const hung = deferred();
  const success = data => ({ ok: true, data });
  const session = id => success({ session: { id, projectPath: id === 'hung-a' ? 'D:/a' : 'D:/b' } });
  const invoked = []; const reports = [];
  const bridge = {
    channels: { invoke: { sessionGet: 'session', projectGroupList: 'groups', projectGroupMemoryGet: 'memory' } },
    invoke(channel, input) {
      invoked.push([channel, input?.id]);
      if (channel === 'session') return input.id === 'hung-a' ? hung.promise : session(input.id);
      if (channel === 'groups') return success({ groups: [
        { id: 'group-a', roots: [{ path: 'D:/a' }] },
        { id: 'group-b', roots: [{ path: 'D:/b' }] },
      ] });
      return success({ memory: { content: '', entries: [] } });
    },
  };
  const jobs = [
    { id: 'first', operation: 'read', sessionId: 'hung-a', projectPath: 'D:/a', expiresAt: 1100 },
    { id: 'second', operation: 'read', sessionId: 'healthy-b', projectPath: 'D:/b', expiresAt: 1100 },
  ];
  const r = await rendererHarness(async (method, args) => {
    if (method === 'next') return jobs.shift();
    assert.equal(method, 'report');
    reports.push([args.id, args.result.status, args.result.errorCode]);
    return { accepted: true };
  }, bridge, { poll: true });
  try {
    await tick();
    assert.deepEqual(invoked, [['session', 'hung-a'], ['session', 'healthy-b'], ['groups', undefined], ['memory', undefined]], 'A/B 两个不同项目的读取应同时开始');
    assert.deepEqual(reports, [['second', 'read', undefined]], '不同绑定不应等待挂起的读取');
    t.mock.timers.tick(100);
    await tick();
    assert.deepEqual(reports, [['second', 'read', undefined], ['first', 'failed', 'EXPIRED_OR_UNLOADED']]);
    hung.resolve(session('hung-a'));
    await tick();
    assert.deepEqual(reports, [['second', 'read', undefined], ['first', 'failed', 'EXPIRED_OR_UNLOADED']], 'A 的迟到响应只能保留超时失败回执');
    assert.equal(invoked.length, 4, '迟到响应不能继续已超时作业');
  } finally { r.cleanup(); }
});
test('a next reply received after unload never executes native work', async () => {
  const replies = []; let nativeCalls = 0;
  const bridge = { channels: { invoke: {} }, invoke() { nativeCalls++; throw Error('卸载后不能执行原生调用'); } };
  const r = await rendererHarness(async method => {
    assert.equal(method, 'next');
    const reply = deferred(); replies.push(reply); return reply.promise;
  }, bridge, { poll: true });
  try {
    await tick();
    assert.equal(replies.length, 1);
    r.cleanup();
    replies[0].resolve({ id: 'late', operation: 'read', sessionId: 'a', projectPath: 'D:/a', expiresAt: Date.now() + 10000 });
    await tick();
    assert.equal(nativeCalls, 0);
    assert.equal(r.calls.filter(call => call.method === 'report').length, 0);
    assert.equal(r.timeouts.size, 0);
  } finally { r.cleanup(); }
});
test('manual card shows exact content, not success; approve changes only after reply',async()=>{
  const r=await rendererHarness(async(method,args)=>{
    if(method==='mode')return{autoSave:false};
    if(method==='review'&&args.action==='approve')return{...manual,status:'saved',items:[],saved:[lesson]};
    return manual;
  });
  try {
    let tree=r.render(props(manual));await tick();tree=r.render(props(manual));
    assert.match(text(tree),/已保存为候选.*尚未生效/);assert.ok(!text(tree).includes('回读验证成功'));assert.match(text(tree),/缓存结构升级/);
    const approve=nodes(tree,'button').find(n=>text(n)==='批准并启用');assert.ok(approve);
    await approve.props.onClick();tree=r.render(props(manual));
    assert.match(text(tree),/回读验证成功/);assert.equal(nodes(tree,'button').length,0);
    assert.equal(r.calls.filter(x=>x.method==='review'&&x.args.action==='approve').length,1);
  }finally{r.cleanup();}
});
test('reject uses the original session and removes approval controls',async()=>{
  const r=await rendererHarness(async(method,args)=>method==='mode'?{autoSave:false}:{...manual,status:args.action==='reject'?'rejected':'awaiting_review',items:[]});
  try{
    let tree=r.render(props(manual));await tick();tree=r.render(props(manual));
    await nodes(tree,'button').find(n=>text(n)==='拒绝候选').props.onClick();tree=r.render(props(manual));
    assert.match(text(tree),/已拒绝/);assert.equal(r.calls.find(x=>x.args.action==='reject').args.sessionId,'a');
  }finally{r.cleanup();}
});
test('per-project checkbox dispatches an explicit persisted mode change',async()=>{
  const r=await rendererHarness(async(method,args)=>method==='mode'?{autoSave:args.action==='set'?args.autoSave:false}:null);
  const result={status:'read',entries:[]};const p=props(result);
  try{
    let tree=r.render(p);await tick();tree=r.render(p);
    const checkbox=nodes(tree,'input')[0];assert.equal(checkbox.props.checked,false);assert.equal(checkbox.props.disabled,false);
    await checkbox.props.onChange();tree=r.render(p);assert.equal(nodes(tree,'input')[0].props.checked,true);
    assert.equal(r.calls.find(x=>x.args.action==='set').args.sessionId,'a');
  }finally{r.cleanup();}
});

test('candidate governance card retains review buttons and sends batch/session/action',async()=>{
  const candidate={...manual,status:'awaiting_review',items:[{...lesson,governance:{status:'candidate',evidenceStatus:'unverified',semanticKey:'build.cache'}}]};
  const r=await rendererHarness(async(method,args)=>{
    if(method==='mode')return{autoSave:false};
    if(method==='review'&&args.action==='reject')return{...candidate,status:'rejected',items:[],saved:[]};
    return candidate;
  });
  try{
    let tree=r.render(props(candidate));
    assert.match(text(tree),/已保存为候选.*尚未生效/);assert.doesNotMatch(text(tree),/回读验证成功/);assert.match(text(tree),/拒绝候选会保留审核记录/);
    assert.deepEqual(nodes(tree,'button').map(n=>text(n)),['批准并启用','拒绝候选']);
    await nodes(tree,'button').find(n=>text(n)==='批准并启用').props.onClick();
    tree=r.render(props(candidate));assert.equal(nodes(tree,'button').length,2);
    assert.deepEqual(JSON.parse(JSON.stringify(r.calls.find(c=>c.method==='review'&&c.args.action==='approve').args)),{batchId:'batch',sessionId:'a',action:'approve',lease:'lease'});
    await nodes(tree,'button').find(n=>text(n)==='拒绝候选').props.onClick();
    const review=r.calls.find(c=>c.method==='review'&&c.args.action==='reject');
    assert.deepEqual(JSON.parse(JSON.stringify(review.args)),{batchId:'batch',sessionId:'a',action:'reject',lease:'lease'});
    const result=r.render(props(candidate));assert.equal(nodes(result,'button').length,0);assert.match(text(result),/已拒绝/);
  }finally{r.cleanup();}
});

test('普通候选的审批冲突保留拒绝入口并展示原因', async () => {
  const r = await rendererHarness(async (method, args) => {
    if (method === 'mode') return { autoSave: false };
    if (args.action === 'approve') return { status: 'failed', errorCode: 'MEMORY_REVIEW_CONFLICT', reviewPending: true };
    if (args.action === 'reject') return { ...manual, status: 'rejected', items: [] };
    return manual;
  });
  try {
    const input = props(manual);
    const button = label => nodes(r.render(input), 'button').find(node => text(node) === label);
    await button('批准并启用').props.onClick();
    assert.match(text(r.render(input)), /仍有冲突/);
    await button('拒绝候选').props.onClick();
    assert.match(text(r.render(input)), /已拒绝/);
  } finally { r.cleanup(); }
});

test('替代审核明确写前失败时保留待审卡和拒绝入口',async()=>{
  const candidate={...manual,operation:'deprecate',prior:{id:'old',title:'旧构建',content:'使用旧版本。'},items:[lesson]};
  const r=await rendererHarness(async(method,args)=>{
    if(method==='review'&&args.action==='approve')return{status:'failed',errorCode:'AUTO_DEPRECATE_DISABLED',reviewPending:true};
    if(method==='review'&&args.action==='reject')return{...candidate,status:'rejected'};
    return candidate;
  });
  const input=props(candidate),render=()=>r.render(input,'deprecate_memory');
  try{
    let tree=render();
    assert.match(text(tree),/原结论.*旧构建.*拟替代的结论/);
    await nodes(tree,'button').find(n=>text(n)==='批准弃用并替代').props.onClick();
    tree=render();
    assert.match(text(tree),/待审核.*AUTO_DEPRECATE_DISABLED/);
    await nodes(tree,'button').find(n=>text(n)==='拒绝替代').props.onClick();
    tree=render();
    assert.match(text(tree),/替代提案已拒绝/);
    assert.equal(nodes(tree,'button').length,0);
  }finally{r.cleanup();}
});

class UiElement {
  constructor(doc,tag){this.doc=doc;this.tagName=tag;this.children=[];this.parentNode=null;this.dataset={};this.attributes=new Map();this.events=new Map();this._text='';this.className='';this.hidden=false;this.disabled=false;this.value='';}
  get textContent(){return this._text+this.children.map(node=>node.textContent).join('');}
  set textContent(value){this.replaceChildren();this._text=String(value);}
  get lastElementChild(){return this.children.at(-1)??null;}
  get isConnected(){return this.doc.body.contains(this);}
  setAttribute(name,value){this.attributes.set(name,String(value));}
  getAttribute(name){return this.attributes.get(name)??null;}
  append(...nodes){for(const node of nodes)this.insertBefore(node,null);}
  insertBefore(node,reference){node.remove();const i=reference===null?this.children.length:this.children.indexOf(reference);this.children.splice(i,0,node);node.parentNode=this;}
  replaceChildren(...nodes){for(const node of [...this.children])node.remove();this._text='';this.append(...nodes);}
  remove(){if(!this.parentNode)return;const i=this.parentNode.children.indexOf(this);this.parentNode.children.splice(i,1);this.parentNode=null;}
  contains(node){return this===node||this.children.some(child=>child.contains(node));}
  addEventListener(name,fn){if(!this.events.has(name))this.events.set(name,[]);this.events.get(name).push(fn);}
  fire(name){for(const fn of this.events.get(name)??[])fn({target:this});}
  focus(){this.doc.activeElement=this;}
  querySelectorAll(selector){const match=node=>selector.startsWith('.')?node.className.split(' ').includes(selector.slice(1)):node.tagName===selector;
    return this.children.flatMap(node=>[...(match(node)?[node]:[]),...node.querySelectorAll(selector)]);}
  querySelector(selector){return this.querySelectorAll(selector)[0]??null;}
  setCustomValidity(){}
  scrollIntoView(){}
}
function uiDocument(){
  const doc={createElement(tag){return new UiElement(doc,tag);},createElementNS(_ns,tag){return new UiElement(doc,tag);},defaultView:{crypto:{randomUUID:()=> 'test-confirm'}}};
  doc.body=new UiElement(doc,'body');doc.activeElement=doc.body;return doc;
}
test('sidebar uses governance projected by the production editor and excludes it from save payload',async()=>{
  const {mountMemoryEditor}=await import('../renderer/memory-ui.mjs');
  const {createMemoryEditor}=await import('../renderer/memory-editor.mjs');
  const hostile='<img src=x onerror=bad()>',entry={id:'id',title:'规则',content:'正文',governance:{status:'confirmed',evidenceStatus:'verified',semanticKey:hostile}};
  const candidate={id:'candidate',title:'候选',content:'候选正文',governance:{status:'candidate'}};
  let removed=0,savedPayload,deletedIds;
  const project={key:'json-file:project',name:'项目',path:'/project'};
  const controller=createMemoryEditor({projects:async()=>[project],read:async()=>({project,entries:[entry,candidate],recallIds:['id'],stamp:'basis'}),save:async(_basis,entries,options)=>{savedPayload=entries;deletedIds=options.deletedIds;return{status:'saved',basis:{project,entries:entries.map(item=>({...item,governance:item.id==='id'?entry.governance:candidate.governance})),recallIds:['id'],stamp:'after'}};}});
  await controller.load();
  assert.equal(controller.getState().governance.candidate.status,'candidate');
  const wrapped=Object.create(controller);
  wrapped.remove=id=>{removed++;controller.remove(id);};
  const doc=uiDocument(),container=doc.createElement('div');doc.body.append(container);
  const dispose=mountMemoryEditor(container,wrapped,()=>{},doc);
  try{
    assert.deepEqual(container.querySelectorAll('.km-item').map(row=>row.dataset.id),['id']);
    const governance=container.querySelector('.km-governance');
    assert.match(governance.textContent,/治理状态：已确认.*证据核验：已核验/);
    assert.ok(governance.textContent.includes(hostile));
    assert.equal(container.querySelectorAll('img').length,0,'语义键按纯文本显示');
    controller.update('id','content','编辑后的正文');
    await controller.save();
    assert.deepEqual(Object.keys(savedPayload[0]).sort(),['content','id','title'],'保存 payload 不能包含治理字段');
    assert.equal(controller.getState().error,'');
    assert.equal(controller.getState().governance.candidate.status,'candidate');
    assert.deepEqual(savedPayload.map(item=>item.id),['id','candidate'],'当前视图保存不会丢弃隐藏候选');
    assert.deepEqual(deletedIds,[]);
    container.querySelector('.km-filter-other').fire('click');
    assert.match(container.querySelector('.km-governance').textContent,/治理状态：已保存为候选.*尚未生效/);
    assert.equal(container.querySelector('textarea').readOnly,true);
    container.querySelector('.km-filter-active').fire('click');
    const erase=container.querySelector('.km-delete');
    assert.equal(erase.getAttribute('aria-label'),'物理删除第 1 条记忆');
    erase.fire('click');
    const confirmation=container.querySelector('.knowstack-memory-confirm');
    assert.match(confirmation.textContent,/物理删除/);
    assert.match(confirmation.textContent,/保存记忆/);
    assert.equal(removed,0);
    confirmation.querySelector('.km-confirm-accept').fire('click');
    assert.equal(removed,1,'确认只修改草稿');
    assert.deepEqual(deletedIds,[],'确认不会立即提交');
    await controller.save();
    assert.deepEqual(deletedIds,['id']);assert.deepEqual(savedPayload.map(item=>item.id),['candidate']);
  }finally{dispose();controller.stop();}
});

test('sidebar save retry uses the same three-field payload and retains governance',async()=>{
  const {createMemoryEditor}=await import('../renderer/memory-editor.mjs');
  const project={key:'json-file:project',name:'项目',path:'/project'};
  const entry={id:'id',title:'规则',content:'正文',governance:{status:'confirmed',evidenceStatus:'verified'}};
  const payloads=[];
  const controller=createMemoryEditor({
    projects:async()=>[project],
    read:async()=>({project,entries:[entry],stamp:'basis'}),
    save:async(_basis,entries)=>{
      payloads.push(entries);
      if(payloads.length===1)return{status:'failed',errorCode:'READ_TOKEN_EXPIRED'};
      return{status:'saved',basis:{project,entries:entries.map(item=>({...item,governance:{...entry.governance,status:'unverified'}})),stamp:'after'}};
    },
  });
  try{
    await controller.load();
    controller.update('id','content','更新后的正文');
    await controller.save();
    assert.equal(payloads.length,2);
    for(const payload of payloads)assert.deepEqual(payload,[{id:'id',title:'规则',content:'更新后的正文'}]);
    assert.equal(controller.getState().error,'');
    assert.equal(controller.getState().dirty,false);
    assert.equal(controller.getState().governance.id.status,'unverified','按保存回读刷新治理状态');
  }finally{controller.stop();}
});

test('unknown or failed auto-save lookup is not presented as disabled',async()=>{
  const r=await rendererHarness(async()=>{throw Error('offline');});const p=props({status:'read',entries:[],autoSave:true});
  try{
    let tree=r.render(p);assert.ok(!text(tree).includes('已关闭'),'pending state is not false');
    await tick();tree=r.render(p);assert.ok(!text(tree).includes('已关闭'),'failed lookup is not false');
    assert.equal(nodes(tree,'input')[0].props.disabled,true);assert.match(text(tree),/未确认|无法读取/);
  }finally{r.cleanup();}
});

test('tool completion rechecks enabled mode and clears a previous lookup error',async()=>{
  let available=false;const r=await rendererHarness(async()=>{if(!available)throw Error('not ready');return{autoSave:true};});
  try{
    const first=props({status:'read',entries:[]});r.render(first);await tick();assert.match(text(r.render(first)),/无法读取项目开关/);
    r.render({sessionId:'a',toolStatus:'running'});await tick();available=true;
    const p=props({status:'read',sessionId:'a',entries:[],autoSave:true});r.render(p);await tick();const tree=r.render(p);
    assert.equal(nodes(tree,'input')[0].props.checked,true);assert.match(text(tree),/已开启/);assert.ok(!text(tree).includes('无法读取项目开关'));
  }finally{r.cleanup();}
});
test('unverified, errors, empty duplicates, and cross-session results never appear saved',async()=>{
  for(const result of [{status:'unverified',saved:[],skipped:[],errorCode:'HOST_CALL_FAILED'}, {status:'failed',saved:[],skipped:[]}, {status:'skipped',saved:[],skipped:[]}, {...manual,sessionId:'b'}]) {
    const r=await rendererHarness();try{const tree=r.render(props(result));assert.ok(!text(tree).includes('回读验证成功'));if(result.status==='skipped')assert.equal(tree,null);}finally{r.cleanup();}
  }
  const r=await rendererHarness();try{const tree=r.render(props({status:'skipped',saved:[],skipped:[{title:lesson.title,reason:'existing_topic'}]}));assert.match(text(tree),/已有同主题记忆/);}finally{r.cleanup();}
});
test('memory HTML remains text; no raw HTML injection API is used',async()=>{
  const r=await rendererHarness();try{
    const tree=r.render(props({...manual,items:[{title:'<script>bad()</script>',content:'<img src=x onerror=bad()>'}]}));
    assert.equal(nodes(tree,'script').length,0);assert.equal(nodes(tree,'img').length,0);
    assert.ok(!fs.readFileSync(path.join(root,'renderer/knowstack.mjs'),'utf8').includes('dangerouslySetInnerHTML'));
  }finally{r.cleanup();}
});
test('new main registers only formal tools and forwards trusted context',async()=>{
  const registered=[];const removed=[];const events=[];let stopped=0;
  const source=fs.readFileSync(path.join(root,manifest.main),'utf8');
  const realRequire=createRequire(path.join(root,manifest.main));
  const fakeService={deprecate(args,ctx){events.push({kind:'deprecate',args,ctx});return{status:'deprecated'};},revoke(){return{status:'revoked'};},stop(){stopped++;},read(args,ctx){events.push({kind:'read',args,ctx});return{status:'read'};},search(args,ctx){events.push({kind:'search',args,ctx});return{status:'searched'};},remember(args,ctx){events.push({kind:'remember',args,ctx});return{status:'skipped'};},reportOutdated(args,ctx){events.push({kind:'outdated',args,ctx});return{status:'reported'};},renderer(method,args){return{method,args};}};
  const sandbox={module:{exports:{}},require:name=>name==='./memory-service.js'?{createService:()=>fakeService}:realRequire(name),pi:{agent:{registerTool:async x=>registered.push(x),unregisterTool:async name=>removed.push(name)}}};
  vm.runInNewContext(source,sandbox);await sandbox.module.exports.onLoad();
  assert.deepEqual(registered.map(t=>t.name),manifest.contributes.agentTools.map(t=>t.name));assert.equal(events.length,0);
  const ctx={sessionId:'real-session',turnId:'real-turn'};
  for(const [name,args] of [['read_memory',{}],['search_memory',{query:'build'}],['remember',{items:[]}],['report_outdated_memory',{items:[]}],['deprecate_memory',{readToken:'token',memoryId:'old',reason:'changed',evidence:'old rule is obsolete'}]]){
    await registered.find(tool=>tool.name===name).execute(args,ctx);
  }
  assert.ok(events.every(e=>e.ctx===ctx));assert.deepEqual(events.map(e=>e.kind),['read','search','remember','outdated','deprecate']);
  await sandbox.module.exports.onUnload();assert.equal(stopped,1);assert.deepEqual(removed,manifest.contributes.agentTools.map(t=>t.name));
  await assert.rejects(sandbox.module.exports.onRendererCall('next',{}),/not loaded/);
});
test('生产主入口拒绝旧 worker 与同步调用，不进入兼容服务', async () => {
  const calls = [];
  const source = fs.readFileSync(path.join(root, manifest.main), 'utf8');
  const realRequire = createRequire(path.join(root, manifest.main));
  const fakeService = { read() { return { status: 'read' }; }, search() { return { status: 'searched' }; }, remember() { return { status: 'skipped' }; }, deprecate() { return { status: 'deprecated' }; },
    revoke() { return { status: 'revoked' }; }, reportOutdated() { return { status: 'reported' }; },
    renderer(method, args) { calls.push({ method, args }); return { status: 'synced' }; }, stop() { return Promise.resolve(); } };
  const state = { active: { sessionId: 'real-session', projectPath: 'd:/a', source: 'desktop' } };
  const sandbox = { module: { exports: {} }, require: name => name === './memory-service.js' ? { createService: () => fakeService } : realRequire(name),
    pi: { agent: { registerTool: async () => {}, unregisterTool: async () => {} }, session: { getActive: async () => state.active } } };
  vm.runInNewContext(source, sandbox); await sandbox.module.exports.onLoad();
  for(const method of ['next','report','authorize','sync']) {
    await assert.rejects(sandbox.module.exports.onRendererCall(method,{sessionId:'spoofed',lease:'lease'}),/PLUGIN_METHOD_UNAVAILABLE/);
  }
  state.active = { projectPath: 'd:/a' };
  await assert.rejects(sandbox.module.exports.onRendererCall('sync', {}), /PLUGIN_METHOD_UNAVAILABLE/);
  assert.equal(calls.length, 0, '旧生产入口不能到达兼容服务');
  await sandbox.module.exports.onUnload();
});

const warning={status:'reported',reportId:'report',sessionId:'a',items:[{memoryId:'old',title:'旧构建规则',content:'项目使用旧工具。',reason:'配置已迁移',evidence:'package.json 已核对',state:'pending'}],saved:[]};
test('outdated card exposes only inspect and ignore, never delete or save',async()=>{
  const r=await rendererHarness(async(method,args)=>{assert.equal(method,'outdated');return{...warning,items:warning.items.map(i=>({...i,state:args.action==='dismiss'?'dismissed':'pending'}))};});
  try{
    const p=props(warning);let tree=r.render(p,'report_outdated_memory');await tick();tree=r.render(p,'report_outdated_memory');
    assert.match(text(tree),/疑似过时/);assert.match(text(tree),/仅供核对.*是否弃用/);assert.match(text(tree),/依据（模型提供/);
    assert.deepEqual(nodes(tree,'button').map(n=>text(n)),['打开记忆并定位','本次忽略']);assert.equal(nodes(tree,'input').length,0);
    await nodes(tree,'button').find(n=>text(n)==='本次忽略').props.onClick();tree=r.render(p,'report_outdated_memory');
    assert.match(text(tree),/本次已忽略/);assert.equal(nodes(tree,'button').length,0);assert.ok(r.calls.every(c=>['connect','next','outdated'].includes(c.method)));
  }finally{r.cleanup();}
});
test('stale/moved reminder card cannot open and failed refresh keeps controls disabled',async()=>{
  for(const failure of ['expired','offline']) {
    const r=await rendererHarness(async()=>{if(failure==='offline')throw Error('offline');return{...warning,status:'expired',errorCode:'SESSION_MOVED',items:warning.items.map(i=>({...i,state:'unavailable'}))};});
    try{const p=props(warning);r.render(p,'report_outdated_memory');await tick();const tree=r.render(p,'report_outdated_memory');
      assert.ok(nodes(tree,'button').every(n=>n.props.disabled));assert.match(text(tree),/失效|不可用/);
    }finally{r.cleanup();}
  }
});
test('cross-session reminders issue no inspection call and render no actionable controls',async()=>{
  const r=await rendererHarness();try{const tree=r.render(props({...warning,sessionId:'other'}),'report_outdated_memory');await tick();
    assert.match(text(tree),/不匹配/);assert.equal(nodes(tree,'button').length,0);assert.equal(r.calls.some(c=>c.method==='outdated'),false);
  }finally{r.cleanup();}
});
test('outdated reason/evidence are rendered as text, including HTML-like payloads',async()=>{
  const value={...warning,items:[{...warning.items[0],reason:'<img src=x onerror=bad()>',evidence:'<script>bad()</script>'}]};
  const r=await rendererHarness(async()=>value);try{const tree=r.render(props(value),'report_outdated_memory');
    assert.equal(nodes(tree,'img').length,0);assert.equal(nodes(tree,'script').length,0);assert.match(text(tree),/<script>/);
  }finally{r.cleanup();}
});

const finalId='12345678-1234-1234-1234-123456789abc';
const marker=`<!-- knowstack-outdated:${finalId} -->`;
const finalProps=(content=`任务结束。\n${marker}`)=>({sessionId:'a',messageId:'final',message:{id:'final',role:'assistant',content}});
test('final-answer entry independently loads the real report with tool cards never mounted',async()=>{
  const value={...warning,reportId:finalId};
  const r=await rendererHarness(async(method,args)=>{assert.equal(method,'outdated');assert.equal(args.reportId,finalId);assert.equal(args.sessionId,'a');return{...value,items:value.items.map(i=>({...i,state:args.action==='dismiss'?'dismissed':'pending'}))};});
  try{
    let tree=r.render(finalProps(),'entryExtra');assert.match(text(tree),/正在核对提醒/);assert.equal(nodes(tree,'button').length,0);
    await tick();tree=r.render(finalProps(),'entryExtra');assert.match(text(tree),/过时记忆待检查/);assert.match(text(tree),/旧构建规则/);
    assert.equal(nodes(tree,'section')[0].props['aria-live'],'polite');assert.equal(nodes(tree,'details').length,2);
    assert.deepEqual(nodes(tree,'button').map(n=>text(n)),['打开记忆并定位','本次忽略']);
    const calls=r.calls.length;tree=r.render(finalProps(),'entryExtra');await tick();assert.equal(r.calls.length,calls,'new props object must not refetch on every stream update');
    await nodes(tree,'button')[1].props.onClick();tree=r.render(finalProps(),'entryExtra');assert.match(text(tree),/本次已忽略/);assert.equal(nodes(tree,'button').length,0);
  }finally{r.cleanup();}
});
test('unmarked, malformed, mismatched and user messages render no final card and make no lookup',async()=>{
  const r=await rendererHarness();try{
    for(const p of [finalProps('普通结果'),finalProps('<!-- knowstack-outdated:invented -->'),{...finalProps(),messageId:'wrong'},{...finalProps(),sessionId:''},{...finalProps(),message:{...finalProps().message,role:'user'}}])assert.equal(r.render(p,'entryExtra'),null);
    assert.equal(r.calls.some(c=>c.method==='outdated'),false);
  }finally{r.cleanup();}
});
test('copied cross-session marker and unloaded final reminder never reveal original memory or enable controls',async()=>{
  for(const cause of ['another session','expired']){
    const r=await rendererHarness(async()=>{throw Error(cause);});try{
      r.render(finalProps(),'entryExtra');await tick();const tree=r.render(finalProps(),'entryExtra');
      assert.match(text(tree),/提醒已失效或连接不可用/);assert.doesNotMatch(text(tree),/旧构建规则/);assert.equal(nodes(tree,'button').length,0);
    }finally{r.cleanup();}
  }
});
test('final marker extraction accepts host text parts, deduplicates and bounds report cards',async()=>{
  const {finalReminderIds}=await import('../renderer/outdated-ui.mjs');
  assert.deepEqual(finalReminderIds({role:'assistant',content:[{type:'thinking',text:marker},{type:'text',text:`${marker}\n${marker}`}]}),[finalId]);
  assert.deepEqual(finalReminderIds({role:'assistant',text:marker}),[finalId]);
  assert.deepEqual(finalReminderIds({role:'assistant',content:[{type:'toolCall',text:marker}]}),[]);
  assert.deepEqual(finalReminderIds({role:'assistant',content:`prefix ${marker}`}),[]);
  assert.equal(finalReminderIds({role:'assistant',content:[1,2,3,4].map(n=>marker.replace('12345678',`1234567${n}`)).join('\n')}).length,3);
});
test('receipt markers inside fenced examples, indented code and quotes do not attach final cards',async()=>{
  const {finalReminderIds}=await import('../renderer/outdated-ui.mjs');
  for(const content of [`\`\`\`html\n${marker}\n\`\`\``,`~~~text\n${marker}\n~~~`,`    ${marker}`,`> ${marker}`])assert.deepEqual(finalReminderIds({role:'assistant',content}),[]);
  assert.deepEqual(finalReminderIds({role:'assistant',content:`\`\`\`\nexample\n\`\`\`\n${marker}`}),[finalId]);
});

test('long poll waits for the current reply and ignores a job arriving after unload',async()=>{
  const pending=[];let nativeCalls=0;
  const bridge={channels:{invoke:{}},invoke(){nativeCalls++;throw Error('卸载后不能执行原生调用');}};
  const r=await rendererHarness(async(method,args)=>{
    assert.equal(method,'next');assert.equal(args.waitMs,1000);
    const reply=deferred();pending.push(reply);return reply.promise;
  },bridge,{poll:true});
  try{
    await tick();assert.equal(pending.length,1);assert.equal(r.timeouts.size,0);
    for(let i=0;i<3;i++){r.runTimers(0);r.runTimers(300);await tick();}
    assert.equal(pending.length,1,'慢领取期间不能发出第二个 next');
    pending[0].resolve(null);await tick();
    assert.equal(pending.length,1);assert.equal([...r.timeouts][0].ms,0);
    r.runTimers(0);await tick();assert.equal(pending.length,2);
    r.cleanup();
    pending[1].resolve({id:'late',operation:'read',sessionId:'a',projectPath:'D:/a',expiresAt:Date.now()+10000});
    await tick();
    assert.equal(nativeCalls,0);assert.equal(r.timeouts.size,0);
    assert.equal(r.calls.filter(c=>c.method==='report').length,0);
    assert.equal(pending.length,2);
  }finally{r.cleanup();}
});
test('poll recovers after a rejected next without overlapping requests',async()=>{
  let attempts=0;
  const r=await rendererHarness(async method=>{
    assert.equal(method,'next');
    if(++attempts===1)throw Error('offline');
    return null;
  },undefined,{poll:true});
  try{
    await tick();assert.equal(attempts,1);
    assert.equal(r.timeouts.size,1);assert.equal([...r.timeouts][0].ms,300);
    r.runTimers(0);await tick();assert.equal(attempts,1);
    r.runTimers(300);await tick();assert.equal(attempts,2);
    assert.equal(r.timeouts.size,1);assert.equal([...r.timeouts][0].ms,0);
  }finally{r.cleanup();}
});
test('slow review queries finish before the next query is scheduled',async()=>{
  const slow=deferred();let gets=0;
  const r=await rendererHarness(async(method,args)=>{
    if(method==='mode')return{autoSave:false};
    assert.equal(args.action,'get');
    return ++gets===1?slow.promise:{...manual,status:'saved',items:[],saved:[lesson]};
  });
  const p=props(manual);
  try{
    r.render(p);await tick();assert.equal(gets,0);
    r.runTimers(1000);await tick();assert.equal(gets,1);
    for(let i=0;i<4;i++){r.runTimers(1000);await tick();}
    assert.equal(gets,1,'跨越多个查询周期仍只允许一个在途查询');
    assert.equal([...r.timeouts].filter(t=>t.ms===1000).length,0);
    slow.resolve({...manual,status:'saving',items:[]});await tick();
    assert.equal(nodes(r.render(p),'span')[0].props['data-state'],'saving');
    assert.equal([...r.timeouts].filter(t=>t.ms===1000).length,1);
    r.runTimers(1000);await tick();
    assert.match(text(r.render(p)),/回读验证成功/);assert.equal(gets,2);
    assert.equal([...r.timeouts].filter(t=>t.ms===1000).length,0);
  }finally{r.cleanup();}
});
test('temporary review failures preserve the real state and recover through query-only retry',async t=>{
  for(const status of ['awaiting_review','saving'])await t.test(status,async()=>{
    const recovery=deferred();let gets=0;
    const r=await rendererHarness(async(method,args)=>{
      if(method==='mode')return{autoSave:false};
      assert.equal(args.action,'get');
      if(++gets<=2)throw Error('temporary disconnect');
      return recovery.promise;
    });
    const p=props({...manual,status});
    try{
      r.render(p);await tick();
      r.runTimers(1000);await tick();let tree=r.render(p);
      assert.equal(nodes(tree,'span')[0].props['data-state'],status);
      assert.match(text(tree),/暂时无法查询/);assert.doesNotMatch(text(tree),/过期|失效/);
      assert.equal([...r.timeouts].filter(t=>t.ms===1000).length,1);
      r.runTimers(1000);await tick();tree=r.render(p);assert.equal(gets,2,'临时失败后继续有节奏地查询');
      const retry=nodes(tree,'button').find(n=>text(n)==='重试查询');assert.ok(retry);
      const first=retry.props.onClick();const second=retry.props.onClick();
      await tick();assert.equal(gets,3,'连续重试复用进行中的查询');
      r.runTimers(1000);await tick();assert.equal(gets,3);
      recovery.resolve({...manual,status:'saved',items:[],saved:[lesson]});
      await Promise.all([first,second]);await tick();tree=r.render(p);
      assert.match(text(tree),/回读验证成功/);assert.doesNotMatch(text(tree),/暂时无法查询/);
      assert.equal(nodes(tree,'button').length,0);
      assert.equal(reviews(r,'approve').length,0);assert.equal(reviews(r,'reject').length,0);
    }finally{r.cleanup();}
  });
});
test('late pre-action review replies and errors cannot replace approval or rejection results',async t=>{
  for(const [action,status] of [['approve','saved'],['reject','rejected'],['approve','saving']]){
    for(const late of ['reply','error'])await t.test(`${action}/${status}/${late}`,async()=>{
      const old=deferred();
      const r=await rendererHarness(async(method,args)=>{
        if(method==='mode')return{autoSave:false};
        if(args.action==='get')return old.promise;
        assert.equal(args.action,action);
        return{...manual,status,items:[],saved:status==='saved'?[lesson]:[]};
      });
      const p=props(manual);
      try{
        r.render(p);await tick();r.runTimers(1000);await tick();
        const tree=r.render(p);
        await nodes(tree,'button').find(n=>text(n)===(action==='approve'?'批准并启用':'拒绝候选')).props.onClick();
        // 故意在下一次渲染/Effect 清理之前送达旧响应，覆盖真实的竞争窗口。
        if(late==='reply')old.resolve(manual);else old.reject(Error('late disconnect'));
        await tick();const after=r.render(p);
        assert.equal(nodes(after,'span')[0].props['data-state'],status);
        assert.doesNotMatch(text(after),/暂时无法查询|过期|失效/);
        assert.equal(reviews(r,'get').length,1);assert.equal(reviews(r,action).length,1);
        assert.equal([...r.timeouts].filter(t=>t.ms===1000).length,status==='saving'?1:0);
      }finally{r.cleanup();}
    });
  }
});
test('an explicit expired review stops polling and removes query retry controls',async()=>{
  let gets=0;
  const r=await rendererHarness(async(method,args)=>{
    if(method==='mode')return{autoSave:false};
    assert.equal(args.action,'get');
    if(++gets===1)throw Error('offline');
    return{...manual,status:'expired',items:[],saved:[]};
  });
  const p=props(manual);
  try{
    r.render(p);await tick();r.runTimers(1000);await tick();
    assert.match(text(r.render(p)),/暂时无法查询/);
    r.runTimers(1000);await tick();const tree=r.render(p);
    assert.equal(nodes(tree,'span')[0].props['data-state'],'expired');assert.match(text(tree),/已过期/);
    assert.equal(nodes(tree,'button').length,0);assert.doesNotMatch(text(tree),/暂时无法查询/);
    for(let i=0;i<3;i++){r.runTimers(1000);await tick();}
    assert.equal(gets,2);assert.equal([...r.timeouts].filter(t=>t.ms===1000).length,0);
  }finally{r.cleanup();}
});
test('unmounted cards ignore late review queries and approval replies, including failures',async t=>{
  for(const action of ['get','approve'])for(const outcome of ['success','error'])await t.test(`${action}/${outcome}`,async()=>{
    const pending=deferred();
    const r=await rendererHarness(async(method,args)=>{
      if(method==='mode')return{autoSave:false};
      assert.equal(args.action,action);return pending.promise;
    });
    const p=props(manual);
    try{
      r.render(p);await tick();let act;
      if(action==='get')r.runTimers(1000);
      else act=nodes(r.render(p),'button').find(n=>text(n)==='批准并启用').props.onClick();
      await tick();assert.equal(reviews(r,action).length,1);
      r.cleanup();const updates=r.stateUpdates();const calls=r.calls.length;
      if(outcome==='success')pending.resolve({...manual,status:'saved',items:[],saved:[lesson]});
      else pending.reject(Error('late offline'));
      await act;await tick();
      assert.equal(r.stateUpdates(),updates,'卸载后不能更新组件状态');
      assert.equal(r.calls.length,calls);assert.equal(r.timeouts.size,0);
    }finally{r.cleanup();}
  });
});
test('an uncertain approval is never replayed by automatic or manual query retries',async()=>{
  let gets=0;
  const r=await rendererHarness(async(method,args)=>{
    if(method==='mode')return{autoSave:false};
    if(args.action==='approve')throw Error('approval reply lost');
    assert.equal(args.action,'get');
    if(++gets===1)throw Error('query offline');
    return{...manual,status:'saved',items:[],saved:[lesson]};
  });
  const p=props(manual);
  try{
    r.render(p);await tick();
    await nodes(r.render(p),'button').find(n=>text(n)==='批准并启用').props.onClick();
    assert.match(text(r.render(p)),/操作未确认.*不要重复提交/);
    r.runTimers(1000);await tick();let tree=r.render(p);
    assert.match(text(tree),/暂时无法查询/);
    await nodes(tree,'button').find(n=>text(n)==='重试查询').props.onClick();
    tree=r.render(p);assert.match(text(tree),/回读验证成功/);
    assert.equal(reviews(r,'approve').length,1);assert.equal(reviews(r,'get').length,2);
    assert.equal(reviews(r,'reject').length,0);
  }finally{r.cleanup();}
});
