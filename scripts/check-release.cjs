'use strict';
const fs=require('node:fs'),path=require('node:path');
const {packageFiles}=require('./package-files.cjs');
function checkRelease(root=path.resolve(__dirname,'..')) {
  const errors=[],text=file=>fs.readFileSync(path.join(root,file),'utf8');
  const check=(condition,message)=>{if(!condition)errors.push(message);};
  const manifest=JSON.parse(text('manifest.json')),version=manifest.version;
  const readme=text('README.md'),changelog=text('CHANGELOG.md'),renderer=text(manifest.renderer),tests=text('tests/knowstack.test.cjs');
  check(renderer.match(/const VERSION\s*=\s*['"]([^'"]+)['"]/)?.[1]===version,'Renderer 握手版本与 manifest 不一致');
  check(readme.split('\n')[0].trim().endsWith(`KnowStack ${version}`),'README 标题版本不一致');
  check(readme.includes(`**${version} `),'README 缺少当前版本摘要');
  check(tests.includes(`assert.equal(manifest.version,'${version}')`),'版本回归断言未同步');
  const versions=[...changelog.matchAll(/^## (\d+\.\d+\.\d+)\b/gm)].map(match=>match[1]);
  check(versions[0]===version,'CHANGELOG 最新条目版本不一致');
  for(let i=1;i<versions.length;i++) {
    const a=versions[i-1].split('.').map(Number),b=versions[i].split('.').map(Number);
    check(a[0]>b[0]||(a[0]===b[0]&&(a[1]>b[1]||(a[1]===b[1]&&a[2]>b[2]))),`CHANGELOG 版本顺序错误：${versions[i-1]} / ${versions[i]}`);
  }
  for(const match of readme.matchAll(/dist\/([^\s`"<>]+\.piplug)/g))check(match[1]===`${manifest.id}-${version}.piplug`,`README 安装包版本错误：${match[1]}`);
  const section=readme.split('## 权限、数据和运行入口')[1]?.split('\n## ')[0]??'';
  const documented=[...section.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map(match=>match[1]).filter(value=>/^(agent|renderer|ui|fs|net|session|desktop)\./.test(value)).sort();
  check(JSON.stringify(documented)===JSON.stringify([...manifest.permissions].sort()),'README 权限表与 manifest 不一致');
  check(!/没有文件读写/.test(section),'README 仍否认已声明的文件读写权限');
  const allowedFsScope=['.knowstack/timings.jsonl','.knowstack/service-ids.json'];
  for(const mode of ['read','write']) {
    const scope=manifest.fs?.[mode]?.scope??[];
    check(manifest.fs?.[mode]?.root==='workspace'&&scope.length===allowedFsScope.length&&allowedFsScope.every(file=>scope.includes(file)),`fs.${mode} 范围偏离受控文件`);
  }
  check(section.includes('.knowstack/timings.jsonl'),'README 未说明诊断文件范围');
  const verification=`docs/verification-${version}.md`,documentTargets=[];
  check(fs.existsSync(path.join(root,verification)),`缺少验证文档：${verification}`);
  for(const file of ['README.md','CHANGELOG.md',verification].filter(file=>fs.existsSync(path.join(root,file)))) {
    const body=text(file),links=[...body.matchAll(/!?\[[^\]]*\]\(<?([^\s)>]+)>?(?:\s+"[^"]*")?\)/g)].map(match=>match[1]);
    links.push(...[...body.matchAll(/`(docs\/[^`\s]+\.md)`/g)].map(match=>match[1]));
    for(const link of links) {
      if(/^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(link))continue;
      const target=decodeURIComponent(link.split('#')[0]);
      if(target) {
        const absolute=path.resolve(root,path.dirname(file),target);
        check(fs.existsSync(absolute),`${file} 链接不存在：${link}`);
        documentTargets.push([path.relative(root,absolute).replaceAll('\\','/'),file]);
      }
    }
  }
  const files=packageFiles(root),included=new Set(files);
  const requireIncluded=(file,source)=>check(included.has(file),`${source} 引用未列入打包清单：${file}`);
  for(const [target,source] of documentTargets)requireIncluded(target,source);
  for(const entry of [manifest.main,manifest.renderer,...(manifest.contributes.agentExtensions??[]),...(manifest.contributes.views??[]).map(view=>view.entry)])requireIncluded(entry,'manifest');
  let bytes=0;
  for(const file of files) {
    const stat=fs.lstatSync(path.join(root,file));bytes+=stat.size;
    check(!stat.isSymbolicLink(),`打包源不能包含符号链接：${file}`);
    check(!/(?:^|\/)(?:\.agents|\.knowstack|Temp|tests|dist|node_modules|project-knowledge-source)(?:\/|$)|(?:^|\/)(?:\.env[^/]*|[^/]+\.(?:log|pem|key))$/.test(file),`打包清单混入运行文件：${file}`);
    if(!/\.(?:js|cjs|mjs|html)$/.test(file))continue;
    const body=text(file);
    const imports=[...body.matchAll(/\b(?:require|import)\s*\(\s*['"](\.[^'"]+)['"]/g),...body.matchAll(/\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?['"](\.[^'"]+)['"]/g),...body.matchAll(/<script\b[^>]*\bsrc=['"](\.[^'"]+)['"]/g)];
    for(const match of imports)requireIncluded(path.relative(root,path.resolve(root,path.dirname(file),match[1])).replaceAll('\\','/'),file);
  }
  check(files.length<=2000&&bytes<=50*1024*1024,'打包清单超出安装器限制');
  return{ok:errors.length===0,version,files,bytes,errors};
}
if(require.main===module) {
  try {
    const report=checkRelease();
    if(!report.ok){console.error(report.errors.map(error=>`- ${error}`).join('\n'));process.exitCode=1;}
    else if(process.argv.includes('--list'))console.log(JSON.stringify(report.files,null,2));
    else console.log(`发版检查通过：${report.version}，${report.files.length} 个受控文件，${report.bytes} 字节。`);
  } catch(error){console.error(`发版检查失败：${error.message}`);process.exitCode=1;}
}
module.exports={checkRelease};
