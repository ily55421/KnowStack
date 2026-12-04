'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const manifest=require('../manifest.json');
async function rig(t){
 let active={sessionId:'a',projectPath:'D:/A',source:'desktop'};const calls=[],tools=[];
 const service={stop(){},read(){},search(){return{status:'searched'};},remember(){},lease:()=>'lease-1',update(args,ctx){calls.push({kind:'update',args,ctx});return{status:'updated'};},delete(args,ctx){calls.push({kind:'delete',args,ctx});return{status:'deleted'};},revoke(args,ctx){calls.push({kind:'revoke',args,ctx});return{status:'revoked'};},reportOutdated(){},renderer(method,args){calls.push({kind:'renderer',method,args});if(method==='stats')return{timings:[],waits:[],jobs:0,blocked:0};},editor(args,ctx){calls.push({kind:'editor',args,ctx});return{status:'read'};},mode(args){calls.push({kind:'mode',args});return{autoSave:true,autoDelete:false};}};
 service.deprecate=(args,ctx)=>{calls.push({kind:'deprecate',args,ctx});return{status:'deprecated'};};
 service.backendInfo=async()=>({backend:'native',powerContextBaseUrl:'http://127.0.0.1:18473',storageKey:'native-1'});
 const log={start(){},stop(){return Promise.resolve(false)},records(){return[]},status(){return{enabled:false,path:'.knowstack/timings.jsonl',lines:0}},append(){return null}};
 const sandbox={module:{exports:{}},require:name=>name==='node:crypto'?require(name):name==='./manifest.json'?manifest:name==='./timing-log.js'?{createTimingLog:()=>log}:{createService:()=>service},pi:{session:{getActive:async()=>active},agent:{registerTool:async tool=>tools.push(tool),unregisterTool:async()=>{}}}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../main.js'),'utf8'),sandbox);const main=sandbox.module.exports;await main.onLoad();t.after(()=>main.onUnload());return{main,calls,tools,setActive:value=>{active=value;}};
}
test('view context returns only host-selected metadata; unknown and cross-session requests reject',async t=>{
 const r=await rig(t);assert.deepEqual(JSON.parse(JSON.stringify(await r.main.onPanelInvoke('memory.context'))),{sessionId:'a',projectPath:'D:/A',backend:'native',powerContextBaseUrl:'http://127.0.0.1:18473',storageKey:'native-1'});assert.equal(r.calls.length,0);
 await assert.rejects(r.main.onPanelInvoke('memory.editor',{sessionId:'b',action:'read'}),/PANEL_CONTEXT_CHANGED/);
 await assert.rejects(r.main.onPanelInvoke('arbitrary-ipc',{}),/Unknown view request/);assert.equal(r.calls.length,0);
});
test('remote and missing local session never produce an editor request',async t=>{
 const r=await rig(t);for(const active of [null,{sessionId:'r',projectPath:'remote-project:x',source:'remote'},{sessionId:'x'}]){r.setActive(active);await assert.rejects(r.main.onPanelInvoke('memory.context'),/NO_PANEL_PROJECT/);}assert.equal(r.calls.length,0);
});
test('view editor and modes are bound to host-selected session, not supplied project path',async t=>{
 const r=await rig(t);await r.main.onPanelInvoke('memory.editor',{action:'read',sessionId:'a',projectPath:'D:/B'});
 assert.equal(r.calls[0].ctx.sessionId,'a');assert.equal(r.calls[0].ctx.turnId,'editor:a');assert.equal('projectPath' in r.calls[0].ctx,false);
 await r.main.onPanelInvoke('memory.mode',{action:'set',sessionId:'a',autoDeprecate:true});assert.equal(r.calls[1].args.sessionId,'a');
 r.setActive({sessionId:'b',projectPath:'D:/B',source:'desktop'});await assert.rejects(r.main.onPanelInvoke('memory.editor',{action:'save',sessionId:'a',entries:[]}),/PANEL_CONTEXT_CHANGED/);
});
test('new model mutation tools receive unmodified trusted execution context',async t=>{
 const r=await rig(t);const ctx={sessionId:'origin',turnId:'trusted-turn'};
 for(const name of ['deprecate_memory','revoke_memory'])await r.tools.find(tool=>tool.name===name).execute({readToken:'read'},ctx);
 assert.ok(r.calls.every(call=>call.ctx===ctx));assert.deepEqual(r.calls.map(call=>call.kind),['deprecate','revoke']);
 assert.ok(r.tools.every(tool=>!['update_memory','delete_memory'].includes(tool.name)));
});
test('timing diagnostics panel channel is whitelisted, lease-scoped and never reads memory',async t=>{
 const r=await rig(t);
 assert.ok(manifest.rendererCallMethods.includes('stats'),'stats channel not declared');
 const before=r.calls.length;
 assert.deepEqual(await r.main.onPanelInvoke('memory.stats'),{timings:[],waits:[],jobs:0,blocked:0});
 assert.equal(r.calls.length,before+1);
 const call=r.calls.at(-1);
 assert.equal(call.kind,'renderer');assert.equal(call.method,'stats');
 assert.equal(call.args.lease,'lease-1','panel must borrow the current renderer lease');
 assert.deepEqual(Object.keys(call.args),['lease'],'panel cannot supply its own session or turn');
 // Diagnostics never touch memory writes or the editor.
 assert.ok(!r.calls.some(c=>['editor','update','delete'].includes(c.kind)));
 // 无会话、远程项目只允许诊断；记忆与开关通道继续拒绝访问。
 for (const active of [null, {sessionId:'r',projectPath:'remote-project:x',source:'remote'}]) {
   r.setActive(active);
   assert.deepEqual(await r.main.onPanelInvoke('memory.stats'),{timings:[],waits:[],jobs:0,blocked:0});
   await assert.rejects(r.main.onPanelInvoke('memory.editor',{action:'read'}),/NO_PANEL_PROJECT/);
   await assert.rejects(r.main.onPanelInvoke('memory.mode',{action:'get'}),/NO_PANEL_PROJECT/);
 }
 assert.ok(r.calls.every(call=>call.kind==='renderer'&&call.method==='stats'));
});
