# KnowStack 0.9.15 验证记录

## 真实缺陷

用户在多个项目目录中仍无法读取记忆，工具卡显示 `BRIDGE_TIMEOUT`，右侧面板永久停在「正在读取项目记忆…」。只读核查确认：

- 已安装版本为 0.9.14，宿主进程正常响应，无 KnowStack 崩溃日志。
- `E:\workspace\tf\.knowstack\timings.jsonl` 在 0.9.14 期间已有成功读取，但用户窗口仍出现作业无人领取/无回报。
- 主服务 `next()` 在把作业标记为 `claimed` 后，还会 `await backendInfo()` 与 `await settings()`。只要设置读取或后端信息查询挂起，`next()` 就永不返回，Renderer 领取循环停止，后续全部读写等待 30 秒后超时。

## 根因

领取阶段包含异步等待，且等待发生在作业已标记为已领取之后。这会把一次设置查询故障放大成整个插件停摆：后续作业既不能被领取，也不能及时失败。

## 修复

- 写入作业入队时记录 `backendSignature` 与 `backendEpoch`。
- `next()` 领取阶段只做同步状态检查，不再调用 `backendInfo()` 或 `settings()`。
- 自动保存、模型删除与后端一致性校验统一移到 `authorize`，由 Renderer 在写入前调用；该调用仍受作业执行截止时间约束。
- `authorize` 返回具体 `errorCode`（`AUTO_DELETE_DISABLED`、`AUTO_SAVE_DISABLED`、`BACKEND_CHANGED` 等），Renderer 原样回报，不再误报为 `BACKEND_CHANGED`。
- 保留 0.9.14 的单一主服务读取队列、0.9.13 的 `finally` 名额释放、0.9.12 的面板超时自愈。

## 回归覆盖

- `next never waits for settings after a write is queued`：写入作业入队后令 `getSettings` 永久挂起，`next` 仍在 100ms 内返回作业，证明领取循环不会被设置查询拖死。
- 现有自动保存/删除开关测试继续通过，确认权限校验只是后移，没有被绕过。
- 现有同项目读取并发、主服务读取上限/排队、会话检查独立预算、Renderer 无二次队列、面板失败自愈等测试全部通过。

## 执行结果

```powershell
$env:TMP = $env:PI_SCRATCH_DIR
$env:TEMP = $env:PI_SCRATCH_DIR
$env:TMPDIR = $env:PI_SCRATCH_DIR
node --test tests/*.test.cjs
node scripts/check-release.cjs
```

- Node 回归：379 项通过，0 失败。
- 发版检查：0.9.15 元数据、文档链接、权限表与受控依赖检查通过。

## 验证边界

本版消除的是“领取阶段异步等待导致全插件停摆”的缺陷。宿主 `bridge.invoke` 仍不能取消，但单次授权/读取故障会按作业截止时间失败并释放名额，不再阻断后续领取。

真实多项目验收需安装 0.9.15、正常 reload 并重开「项目记忆」视图，确认工具与面板都能读取。
