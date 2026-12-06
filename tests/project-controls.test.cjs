'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createProjectSettings } = require('../project-settings.js');
const tick = () => new Promise(resolve => setImmediate(resolve));
const modules = import('../renderer/project-controls.mjs');
const alpha = { name: '甲项目', primaryPath: 'D:/Alpha', roots: [{path:'D:/Alpha'}, {path:'D:/Library'}] };
const beta = { name: '乙项目', roots: [{path:'D:/Beta'}] };

async function rig(t) {
  const { createProjectController } = await modules;
  const config = { backend: 'native', route: 'native', powerContextBaseUrl: 'http://127.0.0.1:18473', nativeConcurrency: 2, nativeReadTimeout: 30000, autoSave: true, autoDelete: false, projectModes: '{}', projectDeleteModes: '{}' }; const calls = [], backendCalls = [];
  const store = createProjectSettings({ getSettings: async () => ({...config}), setSettings: async patch => Object.assign(config,patch) });
  let groups = [alpha]; let fail = false; let failSave = false; let failBackendRead = false; let interval; let changed; let removed = 0;
  const bridge = { channels:{invoke:{projectGroupList:'groups'},event:{sessionsChanged:'changed'}},
    async invoke(channel) { assert.equal(channel,'groups'); if (fail) throw new Error('offline'); return {ok:true,data:{groups:structuredClone(groups)}}; },
    on(channel,fn) { assert.equal(channel,'changed'); changed=fn; return () => {removed++;}; },
  };
  const controller = createProjectController({bridge,
    schedule(fn,ms){assert.equal(ms,2000);interval=fn;return 1;},unschedule(id){assert.equal(id,1);removed++;},
    async call(method,args){
      if(method==='backend'){
        backendCalls.push(args);
        assert.ok(['get','set'].includes(args.action));
        if(args.action==='get' && failBackendRead)throw new Error('backend unavailable');
        if(args.action==='set'){
          assert.ok(Object.keys(args).length>1);
          assert.ok(Object.keys(args).every(key=>['action','backend','powerContextBaseUrl','nativeConcurrency','nativeReadTimeout'].includes(key)));
          if(failSave)throw new Error('refused');
          if(args.backend!==undefined){
            assert.ok(['native','powercontext','auto'].includes(args.backend));
            config.backend=args.backend;
          }
          if(args.powerContextBaseUrl!==undefined)config.powerContextBaseUrl=args.powerContextBaseUrl;
          if(args.nativeConcurrency!==undefined){
            assert.ok(Number.isInteger(args.nativeConcurrency)&&args.nativeConcurrency>=1&&args.nativeConcurrency<=4);
            config.nativeConcurrency=args.nativeConcurrency;
          }
          if(args.nativeReadTimeout!==undefined){
            assert.ok(Number.isInteger(args.nativeReadTimeout)&&args.nativeReadTimeout>=5000&&args.nativeReadTimeout<=60000);
            config.nativeReadTimeout=args.nativeReadTimeout;
          }
        }
        return {backend:config.backend,configuredBackend:config.backend,route:config.route,powerContextBaseUrl:config.powerContextBaseUrl,nativeConcurrency:config.nativeConcurrency,nativeReadTimeout:config.nativeReadTimeout};
      }
      assert.equal(method,'projects');calls.push(args);
      if(args.action==='sync')return store.sync(args.projects);
      if(args.action==='get')return store.get();
      if(failSave)throw new Error('refused');
      if(args.action==='default')return Object.hasOwn(args,'autoDelete') ? store.setDeleteDefault(args.autoDelete) : store.setDefault(args.autoSave);
      if(args.action==='set'){
        const patch = Object.fromEntries(['autoSave','autoDelete'].filter(k => Object.hasOwn(args,k)).map(k => [k,args[k]]));
        await store.patchMode(args.path,patch,true);
        return store.get();
      }
      throw new Error('unexpected action');
    },
  });
  t.after(()=>controller.stop()); await controller.refresh();
  return { controller,config,calls,backendCalls,store,interval:()=>interval(),changed:()=>changed(),removed:()=>removed,
    setGroups:value=>{groups=value;},fail:value=>{fail=value;},failSave:value=>{failSave=value;},failBackendRead:value=>{failBackendRead=value;},setRoute:value=>{config.route=value;},setBackend:value=>{config.backend=value;} };
}

test('project scan groups folders into one named row and excludes remote projects',async()=>{
  const {scanProjects}=await modules;
  const projects=await scanProjects({channels:{invoke:{projectGroupList:'groups'}},invoke:async()=>({ok:true,data:{groups:[alpha,{remote:{hostKey:'h'},primaryPath:'remote-project:x',roots:[]}]}})});
  assert.deepEqual(projects,[{name:'甲项目',path:'d:/alpha',paths:['d:/alpha','d:/library']}]);
});

test('malformed scans reject instead of returning a destructive empty catalog',async()=>{
  const {scanProjects}=await modules;
  for(const response of [{ok:false},{ok:true,data:{}},{ok:true,data:{groups:[{}]}},{ok:true,data:{groups:[alpha,alpha]}}]) {
    await assert.rejects(scanProjects({channels:{invoke:{projectGroupList:'groups'}},invoke:async()=>response}));
  }
});

test('startup, creation, removal and default inheritance synchronize without memory APIs',async t=>{
  const r=await rig(t);assert.equal(r.controller.getState().projects.length,1);
  assert.equal(r.controller.getState().autoSave, true);
  assert.equal(r.controller.getState().autoDelete, false);
  await r.controller.setProject('d:/alpha',false);
  await r.controller.setProject('d:/alpha',true,'autoDelete');
  assert.deepEqual(JSON.parse(r.config.projectModes),{'d:/alpha':false,'d:/library':false});
  assert.deepEqual(JSON.parse(r.config.projectDeleteModes),{'d:/alpha':true,'d:/library':true});
  await r.controller.setDefault(false);
  await r.controller.setDefault(true,'autoDelete');
  r.setGroups([alpha,beta]);r.interval();await tick();
  assert.equal(r.controller.getState().projects.find(p=>p.path==='d:/beta').autoSave,false);
  assert.equal(r.controller.getState().projects.find(p=>p.path==='d:/beta').autoDelete,true);
  r.setGroups([beta]);r.changed();await tick();
  assert.deepEqual(JSON.parse(r.config.projectModes),{'d:/beta':false});
  assert.deepEqual(JSON.parse(r.config.projectDeleteModes),{'d:/beta':true});
  assert.ok(r.calls.every(call=>['sync','get','set','default'].includes(call.action)));
});

test('queue serializes autoSave and autoDelete toggles without mutual overwrite',async t=>{
  const r=await rig(t);
  await Promise.all([
    r.controller.setProject('d:/alpha',false,'autoSave'),
    r.controller.setProject('d:/alpha',true,'autoDelete'),
    r.controller.setBackend('powercontext')
  ]);
  const alphaProj=r.controller.getState().projects.find(p=>p.path==='d:/alpha');
  assert.equal(alphaProj.autoSave,false);
  assert.equal(alphaProj.autoDelete,true);
  assert.equal(r.controller.getState().backend,'powercontext');
  assert.deepEqual(JSON.parse(r.config.projectModes),{'d:/alpha':false,'d:/library':false});
  assert.deepEqual(JSON.parse(r.config.projectDeleteModes),{'d:/alpha':true,'d:/library':true});
});

test('scan errors keep prior list and persisted choices; failed saves do not claim success',async t=>{
  const r=await rig(t);const before=r.config.projectModes;const count=r.calls.length;
  r.fail(true);await assert.rejects(r.controller.refresh());assert.equal(r.calls.length,count);
  assert.equal(r.config.projectModes,before);assert.equal(r.controller.getState().projects.length,1);
  r.fail(false);r.failSave(true);await r.controller.setProject('d:/alpha',false);
  assert.equal(r.controller.getState().message,'');assert.match(r.controller.getState().error,/未能确认保存/);
  assert.equal(r.controller.getState().projects[0].autoSave,true);
});

test('coalesced refresh, duplicate click suppression and unload release resources',async t=>{
  const r=await rig(t);const n=r.calls.length;
  await Promise.all([r.controller.refresh(),r.controller.refresh()]);assert.equal(r.calls.length,n+1);
  const start=r.calls.filter(c=>c.action==='set').length;
  await Promise.all([r.controller.setProject('d:/alpha',false),r.controller.setProject('d:/alpha',false)]);
  assert.equal(r.calls.filter(c=>c.action==='set').length,start+1);
  r.controller.stop();assert.equal(r.removed(),2);await assert.rejects(r.controller.refresh(),/unloaded/);
});

test('unchanged catalogs use get and suppress identical state while polling external mode changes',async t=>{
  const r=await rig(t),states=[];r.controller.subscribe(state=>states.push(state));
  const original=r.controller.getState();
  await r.controller.refresh();r.interval();await tick();r.changed();await tick();
  assert.equal(states.length,1);assert.strictEqual(r.controller.getState(),original);
  assert.equal(r.calls.filter(c=>c.action==='sync').length,1);assert.equal(r.calls.filter(c=>c.action==='get').length,3);
  r.config.autoSave=false;r.config.projectModes=JSON.stringify({'d:/alpha':false,'d:/library':false});
  r.config.projectDeleteModes=JSON.stringify({'d:/alpha':true,'d:/library':true});r.interval();await tick();
  assert.equal(states.length,2);assert.equal(r.controller.getState().autoSave,false);
  assert.equal(r.controller.getState().projects[0].autoSave,false);assert.equal(r.controller.getState().projects[0].autoDelete,true);
  r.config.autoDelete=true;r.config.projectModes=JSON.stringify({'d:/alpha':true,'d:/library':true});r.changed();await tick();
  assert.equal(states.length,3);assert.equal(r.controller.getState().autoDelete,true);assert.equal(r.controller.getState().projects[0].autoSave,true);
  assert.equal(r.calls.filter(c=>c.action==='sync').length,1);
  r.setGroups([{...alpha,roots:[...alpha.roots].reverse()}]);await r.controller.refresh();
  assert.equal(r.calls.filter(c=>c.action==='sync').length,1,'root ordering alone must not resync');
  r.setGroups([{...alpha,name:'新名称'}]);await r.controller.refresh();
  assert.equal(r.calls.filter(c=>c.action==='sync').length,2);assert.equal(r.controller.getState().projects[0].name,'新名称');
});

test('deduplication retains busy, error recovery and saved message notifications',async t=>{
  const r=await rig(t),states=[];r.controller.subscribe(state=>states.push(structuredClone(state)));
  r.fail(true);await assert.rejects(r.controller.refresh());assert.equal(states.length,2);assert.ok(states.at(-1).error);
  await assert.rejects(r.controller.refresh());assert.equal(states.length,2,'duplicate errors must be quiet');
  r.fail(false);await r.controller.refresh();assert.equal(states.length,3);assert.equal(states.at(-1).error,'');
  await r.controller.setProject('d:/alpha',true);
  assert.deepEqual(states.slice(3).map(state=>[state.busy,state.message]),[[true,''],[true,'已保存'],[false,'已保存']]);
  const count=states.length;await r.controller.refresh();assert.equal(states.length,count);
  r.failSave(true);await r.controller.setProject('d:/alpha',false);
  assert.ok(states.at(-2).error);assert.equal(states.at(-1).busy,false);assert.equal(states.at(-1).message,'');
  r.failSave(false);await r.controller.refresh();assert.equal(states.at(-1).error,'');
});

test('backend refresh reads the selection, URL and native options without changing project choices',async t=>{
  const r=await rig(t),original=r.controller.getState(),modes=r.config.projectModes;
  assert.equal(original.backend,'native');assert.equal(original.powerContextBaseUrl,'http://127.0.0.1:18473');
  assert.equal(original.nativeConcurrency,2);assert.equal(original.nativeReadTimeout,30000);
  assert.deepEqual(r.backendCalls,[{action:'get'}]);
  r.config.backend='powercontext';r.config.powerContextBaseUrl='http://127.0.0.1:19473';
  r.config.nativeConcurrency=4;r.config.nativeReadTimeout=45000;
  r.interval();await tick();
  assert.equal(r.controller.getState().backend,'powercontext');
  assert.equal(r.controller.getState().powerContextBaseUrl,'http://127.0.0.1:19473');
  assert.equal(r.controller.getState().nativeConcurrency,4);assert.equal(r.controller.getState().nativeReadTimeout,45000);
  assert.deepEqual(r.controller.getState().projects,original.projects);assert.equal(r.config.projectModes,modes);
  assert.equal(r.calls.filter(c=>c.action==='sync').length,1);assert.equal(r.backendCalls.length,2);
});

test('backend switching uses set, coalesces duplicate choices and publishes busy and saved state',async t=>{
  const r=await rig(t),states=[],before={save:r.config.projectModes,del:r.config.projectDeleteModes};
  r.controller.subscribe(state=>states.push(structuredClone(state)));
  const first=r.controller.setBackend('powercontext'),duplicate=r.controller.setBackend('powercontext');
  assert.strictEqual(first,duplicate);await Promise.all([first,duplicate]);
  assert.deepEqual(r.backendCalls,[{action:'get'},{action:'set',backend:'powercontext'},{action:'get'}]);
  assert.equal(r.controller.getState().backend,'powercontext');assert.equal(r.config.backend,'powercontext');
  assert.equal(r.controller.getState().powerContextBaseUrl,'http://127.0.0.1:18473');
  assert.deepEqual(states.slice(1).map(s=>[s.busy,s.message]),[[true,''],[true,'已保存'],[false,'已保存']]);
  assert.deepEqual({save:r.config.projectModes,del:r.config.projectDeleteModes},before);
  assert.ok(r.calls.every(c=>['sync','get'].includes(c.action)));
  await r.controller.setBackend('native');
  assert.equal(r.controller.getState().backend,'native');
  assert.deepEqual(r.backendCalls.filter(c=>c.action==='set'),[{action:'set',backend:'powercontext'},{action:'set',backend:'native'}]);
});

test('native options save both values, coalesce duplicates and refresh confirmed state',async t=>{
  const r=await rig(t),states=[];r.controller.subscribe(state=>states.push(structuredClone(state)));
  const options={nativeConcurrency:4,nativeReadTimeout:45000};
  const first=r.controller.setNativeOptions(options),duplicate=r.controller.setNativeOptions(options);
  assert.strictEqual(first,duplicate);await Promise.all([first,duplicate]);
  assert.deepEqual(r.backendCalls,[{action:'get'},{action:'set',...options},{action:'get'}]);
  assert.equal(r.controller.getState().nativeConcurrency,4);assert.equal(r.controller.getState().nativeReadTimeout,45000);
  assert.equal(r.config.nativeConcurrency,4);assert.equal(r.config.nativeReadTimeout,45000);
  assert.equal(r.controller.getState().message,'已保存');
  assert.deepEqual(states.slice(1).map(s=>[s.busy,s.message]),[[true,''],[true,'已保存'],[false,'已保存']]);
  assert.ok(r.calls.every(call=>['sync','get'].includes(call.action)));
});

test('native option failures retain previous values and recover through refresh',async t=>{
  const r=await rig(t),before=r.controller.getState();
  r.failSave(true);await r.controller.setNativeOptions({nativeConcurrency:3,nativeReadTimeout:60000});
  assert.equal(r.controller.getState().nativeConcurrency,before.nativeConcurrency);assert.equal(r.controller.getState().nativeReadTimeout,before.nativeReadTimeout);
  assert.equal(r.config.nativeConcurrency,2);assert.equal(r.config.nativeReadTimeout,30000);
  assert.equal(r.controller.getState().busy,false);assert.equal(r.controller.getState().message,'');assert.match(r.controller.getState().error,/未能确认保存/);
  r.failSave(false);r.config.nativeConcurrency=3;r.config.nativeReadTimeout=60000;await r.controller.refresh();
  assert.equal(r.controller.getState().nativeConcurrency,3);assert.equal(r.controller.getState().nativeReadTimeout,60000);assert.equal(r.controller.getState().error,'');
  await r.controller.setNativeOptions({nativeConcurrency:1,nativeReadTimeout:5000});
  assert.equal(r.controller.getState().nativeConcurrency,1);assert.equal(r.controller.getState().nativeReadTimeout,5000);
});

test('backend failures retain the confirmed selection and URL and recover through refresh',async t=>{
  const r=await rig(t),before=r.controller.getState();
  r.failSave(true);await r.controller.setBackend('powercontext');
  assert.equal(r.controller.getState().backend,'native');assert.equal(r.config.backend,'native');
  assert.equal(r.controller.getState().busy,false);assert.equal(r.controller.getState().message,'');
  assert.match(r.controller.getState().error,/未能确认保存/);
  r.failSave(false);r.failBackendRead(true);await assert.rejects(r.controller.refresh(),/PROJECT_SYNC_FAILED/);
  assert.equal(r.controller.getState().backend,before.backend);assert.equal(r.controller.getState().powerContextBaseUrl,before.powerContextBaseUrl);
  assert.deepEqual(r.controller.getState().projects,before.projects);
  r.failBackendRead(false);await r.controller.refresh();assert.equal(r.controller.getState().error,'');
  await r.controller.setBackend('powercontext');assert.equal(r.controller.getState().backend,'powercontext');
  assert.equal(r.controller.getState().message,'已保存');
});
test('backend route still refreshes when project scanning fails',async t=>{
  const r=await rig(t);
  r.setBackend('auto');r.setRoute('auto-fallback');
  r.fail(true);
  const before=r.backendCalls.length;
  r.interval();await tick();
  assert.ok(r.backendCalls.length>before,'项目扫描失败也必须查询后端状态');
  assert.equal(r.controller.getState().backend,'auto');
  assert.equal(r.controller.getState().route,'auto-fallback');
  r.setRoute('auto');r.interval();await tick();
  assert.equal(r.controller.getState().route,'auto','恢复后的路由必须覆盖旧降级状态');
  assert.match(r.controller.getState().error,/项目列表/);
});

test('惰性控制器无订阅及仅工具卡订阅时不扫描，最后一个设置订阅关闭后释放', async t => {
  const {createProjectController}=await modules;
  const {notifyRendererChange}=await import('../renderer/view-client.mjs');
  const timers=new Map(),events=new Map(),calls=[];let scans=0,serial=0;
  const controller=createProjectController({lazy:true,
    bridge:{channels:{invoke:{projectGroupList:'groups'},event:{sessionsChanged:'changed'}},
      async invoke(){scans++;return{ok:true,data:{groups:[alpha]}};},
      on(name,fn){events.set(name,fn);return()=>events.delete(name);}},
    schedule(fn,ms){const id=++serial;timers.set(id,{fn,ms});return id;},unschedule:id=>timers.delete(id),
    async call(method,args){calls.push([method,args.action]);return method==='backend'?{backend:'json-file'}:{autoSave:true,projects:[{path:'d:/alpha',name:'甲项目',autoSave:true}]};},
  });t.after(()=>controller.stop());
  await tick();assert.equal(scans,0);assert.equal(timers.size,0);assert.equal(events.size,0);
  const light=[];const stopCard=controller.subscribe(state=>light.push(state),{scan:false});
  notifyRendererChange({kind:'settings'});await tick();
  assert.equal(scans,0);assert.equal(timers.size,0);assert.equal(events.size,0);assert.equal(light.at(-1).modeVersion,1);
  const closeA=controller.subscribe(()=>{}),closeB=controller.subscribe(()=>{});await tick();
  assert.equal(scans,1);assert.equal(timers.size,1);assert.equal(events.size,1);assert.equal([...timers.values()][0].ms,15000);
  const staleTick=[...timers.values()][0].fn,staleEvent=events.get('changed');
  closeA();assert.equal(timers.size,1);closeB();closeB();assert.equal(timers.size,0);assert.equal(events.size,0);
  staleTick();staleEvent();notifyRendererChange({kind:'settings'});await tick();
  assert.equal(scans,1);assert.equal(calls.length,2,'无人订阅时不执行宿主扫描或后台调用');
  const closeAgain=controller.subscribe(()=>{});await tick();assert.equal(scans,2);closeAgain();stopCard();
  assert.equal(timers.size,0);assert.equal(events.size,0);
});

test('关闭设置后丢弃迟到扫描，不再同步项目；重开不复用旧扫描', async t => {
  const {createProjectController}=await modules;
  let release,scans=0;const calls=[];
  const first=new Promise(resolve=>{release=resolve;});
  const controller=createProjectController({lazy:true,
    bridge:{channels:{invoke:{projectGroupList:'groups'}},invoke(){return++scans===1?first:Promise.resolve({ok:true,data:{groups:[beta]}});}},
    schedule:()=>1,unschedule(){},
    async call(method,args){calls.push([method,args]);return method==='backend'?{backend:'json-file'}:{projects:args.projects};},
  });t.after(()=>controller.stop());
  const close=controller.subscribe(()=>{});close();
  const reopen=controller.subscribe(()=>{});await tick();
  assert.equal(scans,2);assert.equal(controller.getState().projects[0].path,'d:/beta');
  const count=calls.length;release({ok:true,data:{groups:[alpha]}});await tick();
  assert.equal(calls.length,count);assert.equal(controller.getState().projects[0].path,'d:/beta');reopen();
});

test('惰性扫描失败保留项目且通过低频兜底恢复丢失事件', async t => {
  const {createProjectController}=await modules;let fail=false,groups=[alpha],poll;
  const controller=createProjectController({lazy:true,
    bridge:{channels:{invoke:{projectGroupList:'groups'}},async invoke(){if(fail)throw Error('offline');return{ok:true,data:{groups}};}},
    schedule(fn){poll=fn;return 1;},unschedule(){poll=null;},
    async call(method,args){return method==='backend'?{backend:'json-file'}:{projects:args.projects??controller.getState().projects};},
  });t.after(()=>controller.stop());const close=controller.subscribe(()=>{});await tick();
  fail=true;poll();await tick();assert.equal(controller.getState().projects[0].path,'d:/alpha');assert.ok(controller.getState().error);
  fail=false;groups=[beta];poll();await tick();assert.equal(controller.getState().projects[0].path,'d:/beta');assert.equal(controller.getState().error,'');close();
});
