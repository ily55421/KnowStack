'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const manifest=require('../manifest.json');
const extension=require('../knowstack-extension.js');
const {GUIDANCE,beforeStart}=extension._internals;
test('every user turn including follow-ups receives ordered read, curate, maintain, receipt guidance',()=>{
  const handlers={};extension({on:(event,fn)=>{handlers[event]=fn;}});assert.equal(handlers.before_agent_start,beforeStart);
  for(const systemPrompt of ['first','follow-up']){
    const text=beforeStart({systemPrompt}).systemPrompt;assert.ok(text.startsWith(systemPrompt));assert.ok(text.endsWith(GUIDANCE));
    const positions=['START of EVERY user turn','END of EVERY user turn','Deprecate, supersede','FINAL answer'].map(s=>text.indexOf(s));assert.ok(positions.every((p,i)=>p>0&&(!i||p>positions[i-1])));
  }assert.equal(beforeStart({}),undefined);
});
test('read failure is not empty memory, scope and evidence constrain curation',()=>{
  for(const pattern of [/For EVERY user message, including follow-ups/,/before substantive task work or your final answer/,/Do this even when there is no new knowledge/,/Search failure is not empty memory/,/Uncertain entries remain unchanged/,/Age, non-use/,/original scope and necessary conditions/])assert.match(GUIDANCE,pattern);
  assert.match(manifest.contributes.agentTools.find(t=>t.name==='search_memory').description,/START of EVERY user turn/);
  assert.match(GUIDANCE,/zero-hit search does not mean the project memory is empty/);
  assert.match(GUIDANCE,/full snapshot/);
});
test('long-term project repository, constraints and locatable conversation indexes replace stage logs',()=>{
  for(const pattern of [/verified repository URL/,/non-negotiable limits/,/Conversation indexes/,/exactly where to find it/,/verified session ID\/title/,/never invent a location/,/Do not save stage summaries/,/routine release\/test counts/,/temporary paths/,/credentials/,/No new knowledge means no remember call/])assert.match(GUIDANCE,pattern);
  assert.equal(manifest.contributes.settings.find(s=>s.key==='autoSave').default,true);
});
test('弃用需项目单独授权，模型通过整体替代维护旧记忆',()=>{
  for(const pattern of [/deprecate_memory/,/autoDeprecate/,/full replacement in the same call/,/Preserve all still-valid constraints/,/Physical erasure is handled by the user/])assert.match(GUIDANCE,pattern);
  assert.doesNotMatch(GUIDANCE,/update_memory|delete_memory/);
  assert.equal(manifest.contributes.settings.find(s=>s.key==='projectDeprecateModes').default,'{}');
});
test('final answer includes only actual saved/mutated receipts and exact reminder marker',()=>{
  for(const pattern of [/report only the changes actually confirmed/,/verified receipts/,/finalReminder VERBATIM/,/standalone HTML comment marker/,/Do not invent report IDs/,/If a save footer and reminder both exist, include both/,/no report, no deletion reminder and no empty reminder card/])assert.match(GUIDANCE,pattern);
});
test('guidance names the JSON authority and does not invent search session metadata',()=>{
  assert.match(GUIDANCE,/authoritative.*\.knowstack\/memory\.json/);
  assert.doesNotMatch(GUIDANCE,/PI native by default|optionally local PowerContext|search_memory's trusted current sessionId/);
  assert.match(GUIDANCE,/search_memory does not expose a sessionId/);
  assert.match(GUIDANCE,/read_memory's trusted current sessionId/);
});

test('保存回执按真实换行分隔标题和条目', () => {
  const { receipt } = extension._internals;
  const toolName = `plugin_${manifest.id.replace(/[^a-zA-Z0-9_]/g, '_')}_remember`;
  const details = { status: 'saved', saved: [{ title: '构建', content: '使用 JDK 17。' }, { title: '测试', content: '运行单元测试。' }] };
  assert.equal(receipt({ toolName, details }).content[0].text, '本轮已保存项目记忆（回读验证）：\n构建：使用 JDK 17。\n测试：运行单元测试。');
});
