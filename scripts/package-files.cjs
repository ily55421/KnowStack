'use strict';
const fs = require('node:fs');
const path = require('node:path');
// 审核过的运行入口；诊断代码、测试和本地运行文件不进入安装源目录。
const ROOT_FILES = ['manifest.json','main.js','memory-service.js','memory-search.js','json-file-backend.js','file-executor.js','operation-context.js','memory-bases.js','memory-governance.js','memory-evidence.js','memory-rules.mjs','project-settings.js','outdated-reports.js','timing-log.js','knowstack-extension.js','README.md','CHANGELOG.md','KnowStack-requirements.md'];
function packageFiles(root) {
  const files = ROOT_FILES.filter(file => fs.existsSync(path.join(root,file)));
  const walk = directory => {
    if (!fs.existsSync(path.join(root,directory))) return;
    for (const entry of fs.readdirSync(path.join(root,directory),{withFileTypes:true})) {
      const file = `${directory}/${entry.name}`;
      if (entry.isSymbolicLink()) throw new Error(`打包源不能包含符号链接：${file}`);
      if (entry.isDirectory()) walk(file);
      else if (directory === 'renderer' ? !['probe.mjs','memory-test.mjs'].includes(entry.name) : !/^release-.*\.md$/.test(entry.name)) files.push(file);
    }
  };
  walk('renderer'); walk('docs');
  return files.sort();
}
module.exports = { packageFiles };
