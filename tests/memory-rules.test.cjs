'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const rules=import('../memory-rules.mjs');
test('shared rules reject invalid changed fields and credentials in both title and content',async()=>{
  const {cleanEntry,cleanEntries}=await rules;
  const valid={id:'one',title:'合规标题',content:'合规正文'};
  for(const patch of [{title:''},{title:'字'.repeat(25)},{title:'换\n行'},{content:''},{content:'字'.repeat(301)},{content:'token=abcdefghijklmnopqrstuvwxyz'},{title:'password=abcdefghijkl'}]){
    assert.throws(()=>cleanEntry({...valid,...patch}),{code:'INVALID_ENTRIES'});
  }
  assert.throws(()=>cleanEntries([valid,valid]),{code:'INVALID_ENTRIES'});
  assert.throws(()=>cleanEntries([{...valid,extra:true}]),{code:'INVALID_ENTRIES'});
  assert.deepEqual(cleanEntries([{...valid,title:' 标题 ',content:' 正文 '}]),[{id:'one',title:'标题',content:'正文'}]);
});
test('unchanged legacy fields are preserved while any new invalid text is rejected',async()=>{
  const {cleanEntries}=await rules;
  const legacy={id:'legacy',title:'',content:'长'.repeat(301)};
  assert.deepEqual(cleanEntries([legacy],[legacy]),[legacy]);
  assert.deepEqual(cleanEntries([{...legacy,title:'补齐标题'}],[legacy]),[{...legacy,title:'补齐标题'}]);
  assert.throws(()=>cleanEntries([{...legacy,content:legacy.content+'新字'}],[legacy]),{code:'INVALID_ENTRIES'});
  assert.throws(()=>cleanEntries([legacy]),{code:'INVALID_ENTRIES'});
  assert.deepEqual(cleanEntries([],[legacy]),[]);
});
test('planSync adds only missing entries and never rewrites same-title content', async () => {
  const {planSync} = await rules;
  const native = [
    {title: '标题甲', content: '正文一'},
    {title: '标题乙', content: '正文二'},
    {title: '标题乙', content: '不同正文'},
    {title: '标题丙', content: '   '},
  ];
  const target = [{title: ' 标题甲 ', content: '正文一'}];
  const plan = planSync(native, target);
  assert.deepEqual(plan.additions, [{title: '标题乙', content: '正文二'}]);
  assert.deepEqual(plan.duplicates, ['标题甲']);
  assert.deepEqual(plan.conflicts, ['标题乙']);
  assert.deepEqual(planSync(native, []).additions.map(item => item.title), ['标题甲', '标题乙']);
  assert.deepEqual(planSync([], [{title: '标题甲', content: '正文一'}]), {additions: [], duplicates: [], conflicts: []});
});
