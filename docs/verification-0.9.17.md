# KnowStack 0.9.17 验证记录

## 变更目的

用户安装 0.9.16 后仍遇到读取失败。本版只调整原生读取的默认作业预算，不扩大权限、不改变后端选择，也不修改写入语义。

## 修复内容

- `manifest.json`：`nativeReadTimeout` 默认值由 `30000` 调整为 `60000`，允许范围仍为 `5000–60000` 毫秒。
- `memory-service.js`：服务层读取默认值由 `30000` 调整为 `60000`；写入 RPC 总预算保持 `30000`。
- `renderer/knowstack.mjs`：握手版本同步为 `0.9.17`。
- `tests/native-concurrency.test.cjs`：默认读取超时断言同步为 `60000`。
- `tests/knowstack.test.cjs`：版本断言同步为 `0.9.17`。

## 回归覆盖

- 原生读取默认超时暴露为 60 秒。
- 读取超时设置仍拒绝小于 5 秒、大于 60 秒、非整数及非数字值。
- 既有读取并发、排队、会话独立预算、写入串行和单次 IPC 超时回归继续执行。
- 发版检查核对 manifest、Renderer、测试、README、CHANGELOG、权限表、文档链接和受控依赖。

## 执行结果

```powershell
$env:TMP = $env:PI_SCRATCH_DIR
$env:TEMP = $env:PI_SCRATCH_DIR
$env:TMPDIR = $env:PI_SCRATCH_DIR
node --test --test-reporter=spec 'tests/*.test.cjs'
node scripts/check-release.cjs
git diff --check HEAD
```

- Node 回归：381 项通过，0 失败。
- 发版检查：0.9.17 元数据、文档链接、权限表与受控依赖检查通过。
- 差异格式检查：`git diff --check HEAD` 通过。

## 验证边界

本记录只覆盖源码回归与安装包内容核验，不代表已在用户宿主完成安装验收。安装 0.9.17 后仍需正常 reload，并确认设置页显示 0.9.17、`read_memory` 实际返回结果以及 `.knowstack/timings.jsonl` 是否继续出现新的 `claimed_timeout`。
