'use strict';
// Node 22+ 与 Chrome；全部模拟数据，临时 profile 和报告仅写 PI_SCRATCH_DIR。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {spawn} = require('node:child_process');
if (!process.env.PI_SCRATCH_DIR) throw Error('PI_SCRATCH_DIR required');
const scratch = fs.realpathSync(process.env.PI_SCRATCH_DIR);
assert.ok(fs.statSync(scratch).isDirectory(), 'PI_SCRATCH_DIR 必须是现有目录');
const root = fs.realpathSync(path.join(__dirname, '..'));
const relative = path.relative(root, scratch);
assert.ok(relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative), '临时目录必须在项目外');
process.env.TEMP = scratch; process.env.TMP = scratch;
const profile = fs.mkdtempSync(path.join(scratch, 'knowstack-memory-performance-'));
const reportPath = path.join(profile, 'input-performance.json');
const executable = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const chrome = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-background-timer-throttling', '--allow-file-access-from-files', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
  {stdio: 'ignore', env: {...process.env, TEMP: scratch, TMP: scratch}});
let launchError, ws;
chrome.on('error', error => { launchError = error; });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  let port;
  for (let index = 0; index < 150; index++) {
    if (launchError) throw launchError;
    try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; break; } catch {}
    await delay(100);
  }
  assert.ok(port, 'Chrome 未启动，请设置 CHROME_PATH');
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  ws = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0; const pending = new Map(), errors = [];
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    const request = pending.get(message.id); if (!request) return;
    pending.delete(message.id); clearTimeout(request.timer);
    message.error ? request.reject(Error(JSON.stringify(message.error))) : request.resolve(message.result);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const key = ++id, timer = setTimeout(() => { pending.delete(key); reject(Error(`CDP timeout: ${method}`)); }, 60000);
    pending.set(key, {resolve, reject, timer}); ws.send(JSON.stringify({id: key, method, params}));
  });
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result?.value;
  };
  await call('Page.enable'); await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', {width: 1100, height: 900, deviceScaleFactor: 1, mobile: false});
  await call('Page.navigate', {url: pathToFileURL(path.join(__dirname, 'memory-performance-browser.html')).href});
  let ready = false;
  for (let index = 0; index < 300; index++) {
    if (await evaluate('window.memoryPerformance?.ready === true')) { ready = true; break; }
    assert.equal(errors.length, 0, JSON.stringify(errors)); await delay(50);
  }
  assert.ok(ready, '性能 fixture 未加载');
  const before = await evaluate('window.memoryPerformance.prepare()');
  assert.equal(before.entries, 2000); assert.equal(before.historyPerEntry, 5); assert.equal(before.baseline.historyFormats, 0);
  // 单次插入一个汉字，共 80 个样本，覆盖第一次 dirty 传播与稳定输入。
  for (let index = 0; index < 80; index++) {
    await call('Input.insertText', {text: index % 2 ? '文' : '中'});
    assert.equal(await evaluate(`window.memoryPerformance.settle(${index + 1})`), index + 1);
  }
  const result = await evaluate('window.memoryPerformance.finish()');
  assert.equal(result.samples, 80); assert.equal(result.derived.groupRebuilds, 0);
  assert.equal(result.derived.idMapRebuilds, 0); assert.equal(result.derived.recallSetRebuilds, 0);
  assert.equal(result.derived.historyFormats, 0); assert.equal(result.derived.disabledPasses, 1);
  assert.equal(await evaluate('window.memoryPerformance.verifyHistory()'), true);
  assert.equal(await evaluate('window.memoryPerformance.verifyPaging()'), true);
  assert.equal(errors.length, 0, JSON.stringify(errors));
  const report = {passed: true, fixture: '2000 entries × 5 history revisions', chrome: await call('Browser.getVersion'), ...result};
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({...report, reportPath}, null, 2));
  await evaluate('window.memoryPerformance.stop()');
  await call('Browser.close'); ws.close();
})().catch(error => {
  fs.writeFileSync(path.join(profile, 'failure.txt'), String(error.stack || error) + '\n');
  console.error(error); ws?.close(); chrome.kill(); process.exitCode = 1;
});
