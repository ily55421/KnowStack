'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {checkRelease}=require('../scripts/check-release.cjs');
const manifest=require('../manifest.json');
function fixture(t) {
  const scratch=process.env.PI_SCRATCH_DIR??path.resolve(__dirname,'../Temp/tests');
  fs.mkdirSync(scratch,{recursive:true});
  const root=fs.mkdtempSync(path.join(scratch,'knowstack-release-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const config=structuredClone(manifest),version=config.version;
  const write=(file,body)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),body);};
  write('manifest.json',JSON.stringify(config));
  write('main.js',"require('./memory-rules.mjs');");write('memory-rules.mjs','export const LIMIT=2000;');
  write(config.renderer,`const VERSION = '${version}';`);
  for(const file of config.contributes.agentExtensions)write(file,'');
  for(const view of config.contributes.views)write(view.entry,'<script type="module" src="./memory-view.mjs"></script>');
  write('renderer/memory-view.mjs','');
  write('tests/knowstack.test.cjs',`assert.equal(manifest.version,'${version}');`);
  write('README.md',`# 知栈 · KnowStack ${version}\n\n**${version} 摘要**\n\n## 权限、数据和运行入口\n\n${config.permissions.map(key=>'| `'+key+'` | 用途 |').join('\n')}\n\n.knowstack/timings.jsonl\n\n## 检查\n[验证](docs/verification-${version}.md)\n`);
  write('CHANGELOG.md',`# 版本记录\n\n## ${version} — 测试\n`);write(`docs/verification-${version}.md`,'# 验证');
  return{root,write,version};
}
test('release check accepts coherent metadata and excludes runtime/test/reference files',t=>{
  const r=fixture(t);for(const file of ['.knowstack/timings.jsonl','.agents/local.json','Temp/cache.log','tests/extra.test.cjs','project-knowledge-source/main.js','docs/release-draft.md','legacy-probe-main.js','renderer/probe.mjs'])r.write(file,'');
  const result=checkRelease(r.root);assert.deepEqual(result.errors,[]);assert.ok(result.files.includes('memory-rules.mjs'));assert.ok(!result.files.some(file=>/timings|draft|probe|tests|Temp/.test(file)));
});
test('release check rejects stale renderer version, permissions and missing document links',t=>{
  const r=fixture(t);r.write(manifest.renderer,"const VERSION = '0.0.0';");
  r.write('README.md',fs.readFileSync(path.join(r.root,'README.md'),'utf8').replace('| `fs.write` | 用途 |','')+'\n[缺失](docs/missing.md)\n');
  const result=checkRelease(r.root);assert.ok(!result.ok);for(const label of ['握手','权限表','链接不存在'])assert.ok(result.errors.some(error=>error.includes(label)));
});
test('release check rejects a runtime dependency outside the controlled source list',t=>{
  const r=fixture(t);r.write('unlisted.js','');r.write('main.js',"require('./unlisted.js');");
  const result=checkRelease(r.root);assert.ok(result.errors.some(error=>error.includes('unlisted.js')));
});
