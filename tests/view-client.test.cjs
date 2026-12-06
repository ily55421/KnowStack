'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const modulePromise=import('../renderer/view-client.mjs');
async function rig(t){
  const {createViewClient}=await modulePromise;let active={sessionId:'a',projectPath:'D:/A'},counter=0;const config={autoSave:true,autoDelete:false},calls=[];
  const entries=[{id:'one',title:'仓库地址',content:'https://example.org/repo'}];let poll,modeError;
  const bridge={async invoke(channel,args){calls.push({channel,args});
    if(channel==='memory.context'){if(!active)throw Error('NO_PANEL_PROJECT');return{...active};}
    if(args.sessionId!==active?.sessionId)throw Error('PANEL_CONTEXT_CHANGED');
    if(channel==='memory.mode'){if(modeError)throw modeError;if(args.action==='set')for(const key of ['autoSave','autoDelete','autoDeprecate'])if(key in args)config[key]=args[key];return{...config};}
    if(channel==='memory.editor'){if(args.action==='save'){entries.splice(0,entries.length,...structuredClone(args.entries));return{status:'replaced'};}return{status:'read',entries:structuredClone(entries),readToken:'token'+counter++,project:{key:'group:'+active.sessionId,path:active.projectPath.toLowerCase(),name:active.sessionId,paths:[active.projectPath.toLowerCase()]}};}
    throw Error('unknown');
  }};
  const client=createViewClient(bridge,{schedule(fn){poll=fn;return 1;},unschedule(){poll=null;}});t.after(()=>client.stop());await client.refresh();
  return{client,calls,config,entries,setActive:value=>{active=value;},failModes:value=>{modeError=value;},poll:()=>poll?.()};
}
test('view settings share backend and refresh both directions without memory writes',async t=>{
  const r=await rig(t);assert.equal(r.client.modes.getState().autoDelete,false);
  await r.client.modes.set('autoDelete',true);assert.equal(r.config.autoDelete,true);assert.equal(r.client.modes.getState().autoSave,true);
  assert.equal(r.client.modes.getState().autoDeprecate,false);
  await r.client.modes.set('autoDeprecate',true);
  assert.deepEqual(r.calls.at(-1),{channel:'memory.mode',args:{action:'set',sessionId:'a',autoDeprecate:true}});
  r.config.autoSave=false;await r.client.refresh();assert.equal(r.client.modes.getState().autoSave,false);
  assert.equal(r.client.modes.getState().autoDeprecate,true);assert.equal(r.client.modes.getState().autoDelete,true);
  assert.ok(!r.calls.some(c=>c.channel==='memory.editor'));
});
test('view read and successive user saves refresh one-use read tokens',async t=>{
  const r=await rig(t);const selected=r.client.context.get();const current=await r.client.access.current(selected);const basis=await r.client.access.read(current.project);
  const result=await r.client.access.save(basis,[{...r.entries[0],content:'长期规则已更新'}],{selection:selected,isCurrent:()=>true});
  assert.equal(result.status,'saved');assert.notEqual(result.basis.readToken,basis.readToken);assert.equal(result.basis.entries[0].id,'one');
});
test('project switch invalidates old selection and never redirects old draft',async t=>{
  const r=await rig(t);const selected=r.client.context.get();await r.client.access.current(selected);const basis=await r.client.access.read({key:'group:a'});
  r.setActive({sessionId:'b',projectPath:'D:/B'});await r.client.refresh();
  const result=await r.client.access.save(basis,[],{selection:selected,isCurrent:()=>true});assert.equal(result.errorCode,'PANEL_CONTEXT_CHANGED');
  assert.ok(!r.calls.some(c=>c.channel==='memory.editor'&&c.args.action==='save'));
});
test('missing project disables switches and returns no arbitrary fallback',async t=>{
  const r=await rig(t);r.setActive(null);await r.client.refresh();assert.throws(()=>r.client.context.get(),/NO_PANEL_PROJECT/);assert.equal(r.client.modes.getState().loaded,false);
});

test('context and editor become ready while a slow mode request is still pending',async t=>{
  const {createViewClient}=await modulePromise;let release;const slow=new Promise(r=>{release=r;});const calls=[];
  const client=createViewClient({async invoke(channel){calls.push(channel);if(channel==='memory.context')return{sessionId:'a',projectPath:'D:/A'};if(channel==='memory.mode')return slow;if(channel==='memory.editor')return{status:'read',readToken:'t',project:{key:'a'},entries:[]};}},{schedule:()=>0,unschedule(){}});
  t.after(()=>{release({autoSave:true,autoDelete:false});client.stop();});
  const ready=client.context.ready();let selected;void ready.then(v=>{selected=v;});
  await new Promise(r=>setImmediate(r));assert.ok(selected,'mode response must not gate project identity');
  await client.access.current(selected);assert.ok(calls.includes('memory.editor'));assert.equal(client.modes.getState().loaded,false);
  release({autoSave:true,autoDelete:false});await client.refresh();assert.equal(client.modes.getState().loaded,true);
});

test('unload ignores late context and mode responses',async t=>{
  const {createViewClient}=await modulePromise;let release;const slow=new Promise(r=>{release=r;});
  const client=createViewClient({invoke:()=>slow},{schedule:()=>0,unschedule(){}});t.after(()=>client.stop());
  const pending=client.refresh();client.stop();release({sessionId:'a',projectPath:'D:/A'});await pending;
  assert.throws(()=>client.context.get(),/UNLOADED/);assert.equal(client.modes.getState().loaded,false);
});

test('mode failure after early memory load preserves draft and permits a trusted manual save',async t=>{
  const {createViewClient}=await modulePromise;const {createMemoryEditor}=await import('../renderer/memory-editor.mjs');
  let rejectMode,writes=0,token=0;const slow=new Promise((resolve,reject)=>{rejectMode=reject;});
  let entries=[{id:'one',title:'规则',content:'原内容'}];
  const client=createViewClient({async invoke(channel,args){
    if(channel==='memory.context')return{sessionId:'a',projectPath:'D:/A'};
    if(channel==='memory.mode')return slow;
    if(channel==='memory.editor'){
      assert.equal(args.sessionId,'a');
      if(args.action==='save'){assert.equal(args.readToken,'t0');writes++;entries=structuredClone(args.entries);return{status:'replaced'};}
      return{status:'read',readToken:'t'+token++,project:{key:'a',path:'d:/a'},entries:structuredClone(entries)};
    }
  }},{schedule:()=>0,unschedule(){}});
  const editor=createMemoryEditor(client.access,{context:client.context});t.after(()=>{rejectMode(Error('offline'));editor.stop();client.stop();});
  await editor.load();assert.equal(editor.getState().loaded,true);assert.equal(client.modes.getState().loaded,false);
  editor.update('one','content','保留草稿');rejectMode(Error('offline'));await client.refresh();
  assert.equal(editor.getState().entries[0].content,'保留草稿');assert.equal(editor.getState().dirty,true);assert.equal(editor.getState().needsRefresh,false);
  assert.equal(client.modes.getState().loaded,false);assert.match(client.modes.getState().error,/开关/);
  await editor.save();assert.equal(writes,1);assert.equal(editor.getState().dirty,false);assert.equal(entries[0].content,'保留草稿');
});

test('consecutive mode errors retain selection and cache, and recovery clears only the mode error',async t=>{
  const r=await rig(t);const {createMemoryEditor}=await import('../renderer/memory-editor.mjs');
  const editor=createMemoryEditor(r.client.access,{context:r.client.context});t.after(()=>editor.stop());await editor.load();
  const selected=r.client.context.get();const basis=await r.client.access.read({key:'group:a'});
  let changes=0;r.client.context.subscribe(()=>changes++);editor.update('one','content','连续错误中的草稿');
  r.failModes(Error('offline'));
  for(let i=0;i<4;i++){
    await r.client.refresh();assert.strictEqual(r.client.context.get(),selected);
    assert.strictEqual(await r.client.access.read(basis.project),basis);assert.equal(changes,0);
    assert.equal(r.client.modes.getState().loaded,false);assert.ok(r.client.modes.getState().error);
    assert.equal(editor.getState().needsRefresh,false);assert.equal(editor.getState().dirty,true);
  }
  r.failModes(null);r.config.autoDelete=true;await r.client.refresh();
  assert.equal(r.client.modes.getState().loaded,true);assert.equal(r.client.modes.getState().error,'');assert.equal(r.client.modes.getState().autoDelete,true);
  assert.equal(editor.getState().entries[0].content,'连续错误中的草稿');assert.equal(editor.getState().dirty,true);assert.equal(changes,0);
});

test('mode errors without a draft retain list context and keep refresh requests bounded without timers',async t=>{
  const {createViewClient}=await modulePromise;const {createMemoryEditor}=await import('../renderer/memory-editor.mjs');
  let contextReads=0,modeReads=0,editorReads=0,changes=0;
  const client=createViewClient({async invoke(channel){
    if(channel==='memory.context'){
      // 回归失败时切断重入链，防止微任务循环挂住测试进程。
      if(++contextReads>8)throw Error('context request budget exceeded');
      return{sessionId:'a',projectPath:'D:/A'};
    }
    if(channel==='memory.mode'){modeReads++;throw Error('offline');}
    if(channel==='memory.editor'){editorReads++;return{status:'read',readToken:'t',project:{key:'a',path:'d:/a'},entries:[{id:'one',title:'规则',content:'已有记忆'}]};}
  }},{schedule:()=>0,unschedule(){}});
  const editor=createMemoryEditor(client.access,{context:client.context});t.after(()=>{editor.stop();client.stop();});
  await editor.load();await new Promise(r=>setImmediate(r));
  const selected=client.context.get(),before={contextReads,modeReads,editorReads};client.context.subscribe(()=>changes++);
  const pending=client.refresh();assert.strictEqual(client.refresh(),pending);await pending;
  for(let i=0;i<3;i++)await new Promise(r=>setImmediate(r));
  assert.equal(contextReads,before.contextReads+1);assert.equal(modeReads,before.modeReads+1);assert.equal(editorReads,before.editorReads);
  assert.equal(changes,0);assert.strictEqual(client.context.get(),selected);
  assert.equal(editor.getState().dirty,false);assert.equal(editor.getState().loaded,true);assert.equal(editor.getState().needsRefresh,false);
  assert.equal(editor.getState().projectKey,'a');assert.equal(editor.getState().projects[0].path,'d:/a');assert.equal(editor.getState().entries[0].content,'已有记忆');
});

test('identity failure still retains drafts and blocks manual saves after a mode error',async t=>{
  const r=await rig(t);const {createMemoryEditor}=await import('../renderer/memory-editor.mjs');
  const editor=createMemoryEditor(r.client.access,{context:r.client.context});t.after(()=>editor.stop());await editor.load();
  editor.update('one','content','身份失效时保留');r.failModes(Error('offline'));await r.client.refresh();
  assert.equal(editor.getState().needsRefresh,false);
  r.setActive(null);await r.client.refresh();assert.throws(()=>r.client.context.get(),/NO_PANEL_PROJECT/);
  assert.equal(editor.getState().needsRefresh,true);assert.equal(editor.getState().entries[0].content,'身份失效时保留');
  await editor.save();assert.ok(!r.calls.some(c=>c.channel==='memory.editor'&&c.args.action==='save'));
});
test('a hung host call times out instead of wedging the panel forever', async t => {
  const {createViewClient}=await modulePromise;
  const client=createViewClient({invoke(){return new Promise(()=>{});}},{schedule:()=>0,unschedule(){},timeoutMs:20});
  t.after(()=>client.stop());
  // 旧行为：invoke 永不返回会让 context.ready() 永不结束，编辑器永久停在 busy。
  await assert.rejects(client.context.ready(),error=>['HOST_TIMEOUT','PANEL_CONTEXT_UNAVAILABLE','PANEL_CONTEXT_CHANGING'].includes(error?.code||error?.message));
});

const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function lifecycleRig(t) {
  const {createViewClient}=await modulePromise;
  const events=new Map(),visibleEvents=new Map(),focusEvents=new Map(),timers=new Map(),calls=[];
  let active={sessionId:'a',projectPath:'D:/A'},serial=0;
  const doc={hidden:false,addEventListener:(name,fn)=>visibleEvents.set(name,fn),removeEventListener:name=>visibleEvents.delete(name),
    defaultView:{addEventListener:(name,fn)=>focusEvents.set(name,fn),removeEventListener:name=>focusEvents.delete(name)}};
  const client=createViewClient({on(name,fn){assert.equal(name,'session:activated');events.set(name,fn);return()=>events.delete(name);},
    async invoke(channel,args){calls.push({channel,args});
      if(channel==='memory.context')return{...active};
      if(channel==='memory.mode')return{autoSave:true};
      if(channel==='memory.editor')return{status:'read',project:{key:active.sessionId,path:active.projectPath.toLowerCase()},readToken:'token',entries:[{id:'one',title:'规则',content:'正文'}]};
      throw Error('unexpected channel');
    }},{document:doc,now:()=>1000,schedule(fn,ms){const id=++serial;timers.set(id,{fn,ms});return id;},unschedule:id=>timers.delete(id)});
  t.after(()=>client.stop());await client.refresh();
  return{client,doc,events,visibleEvents,focusEvents,timers,calls,setActive:value=>{active=value;},
    visibility(hidden){doc.hidden=hidden;visibleEvents.get('visibilitychange')?.();},
    activate(value){active=value;events.get('session:activated')?.(value);}};
}

test('文档隐藏释放兜底定时器，恢复时立刻核对身份并忽略已清理回调', async t => {
  const r=await lifecycleRig(t);assert.equal([...r.timers.values()][0].ms,15000);
  const oldTick=[...r.timers.values()][0].fn;r.visibility(true);assert.equal(r.timers.size,0);
  const before=r.calls.length;oldTick();await tick();assert.equal(r.calls.length,before);
  r.setActive({sessionId:'b',projectPath:'D:/B'});r.visibility(false);
  assert.equal(r.calls.at(-1).channel,'memory.context','恢复可见立即调用，不等待定时器');
  await tick();assert.equal(r.client.context.get().sessionId,'b');assert.equal(r.timers.size,1);
  r.client.stop();assert.equal(r.timers.size,0);assert.equal(r.events.size,0);assert.equal(r.visibleEvents.size,0);assert.equal(r.focusEvents.size,0);
  oldTick();await tick();assert.equal(r.calls.at(-1).channel,'memory.mode');
});

test('记忆子页隐藏降低频率但保留身份核验，漏掉激活事件也能恢复', async t => {
  const r=await lifecycleRig(t);r.client.setActive(false);assert.equal([...r.timers.values()][0].ms,60000);
  r.setActive({sessionId:'b',projectPath:'D:/B'});[...r.timers.values()][0].fn();await tick();
  assert.equal(r.client.context.get().sessionId,'b');
  r.calls.length=0;r.client.setActive(true);assert.equal(r.calls[0].channel,'memory.context');assert.equal([...r.timers.values()][0].ms,15000);
  await tick();
});

test('激活检查完成后 context.ready 复用同次身份结果，mode 仍在后台执行', async t => {
  const r=await lifecycleRig(t);r.calls.length=0;r.activate({sessionId:'b',projectPath:'D:/B'});
  assert.equal(r.calls.filter(call=>call.channel==='memory.context').length,1);
  await tick();assert.equal((await r.client.context.ready()).sessionId,'b');
  assert.equal(r.calls.filter(call=>call.channel==='memory.context').length,1);
  r.activate({sessionId:'b',projectPath:'D:/B',activeTurn:'next'});await tick();
  assert.equal(r.calls.filter(call=>call.channel==='memory.context').length,1,'轮次变化不产生身份轮询');
});

test('同窗口写后提示合并刷新，干净列表重读、脏草稿保留并锁定', async t => {
  const r=await lifecycleRig(t),{notifyRendererChange}=await modulePromise;
  const {createMemoryEditor}=await import('../renderer/memory-editor.mjs');
  const editor=createMemoryEditor(r.client.access,{context:r.client.context});t.after(()=>editor.stop());await editor.load();await r.client.refresh();r.calls.length=0;
  for(let i=0;i<5;i++)notifyRendererChange({kind:i%2?'settings':'memory',sessionId:'a'});
  await tick();
  assert.equal(r.calls.filter(call=>call.channel==='memory.context').length,1);
  assert.equal(r.calls.filter(call=>call.channel==='memory.mode').length,1);
  assert.equal(r.calls.filter(call=>call.channel==='memory.editor').length,1);assert.equal(editor.getState().loaded,true);
  editor.update('one','content','必须保留的草稿');r.calls.length=0;
  notifyRendererChange({kind:'memory',sessionId:'other'});await tick();assert.equal(r.calls.length,0,'其他会话提示不影响当前草稿');
  notifyRendererChange({kind:'memory',sessionId:'a'});notifyRendererChange({kind:'memory',sessionId:'a'});await tick();
  assert.equal(editor.getState().entries[0].content,'必须保留的草稿');assert.equal(editor.getState().needsRefresh,true);
  assert.equal(r.calls.filter(call=>call.channel==='memory.editor').length,0);await editor.save();assert.ok(!r.calls.some(call=>call.args?.action==='save'));
});

test('显式刷新不复用返回页面时已经捕获旧项目的后台查询', async t => {
  const {createViewClient}=await modulePromise;
  let active={sessionId:'a',projectPath:'D:/A'}, hold=false, release, captured;
  const client=createViewClient({invoke(channel){
    if(channel==='memory.context'){
      if(!active)throw Error('NO_PANEL_PROJECT');
      const value={...active};
      if(hold){hold=false;return new Promise(resolve=>{captured=true;release=()=>resolve(value);});}
      return Promise.resolve(value);
    }
    return Promise.resolve({autoSave:true});
  }},{schedule:()=>0,unschedule(){}});
  t.after(()=>{release?.();client.stop();});
  await client.refresh();client.setActive(false);hold=true;client.setActive(true);assert.ok(captured);
  active=null;await client.refresh();assert.throws(()=>client.context.get(),/NO_PANEL_PROJECT/);
  release();await new Promise(resolve=>setImmediate(resolve));
  assert.throws(()=>client.context.get(),/NO_PANEL_PROJECT/);assert.equal(client.modes.getState().loaded,false);
});
