# KnowStack 0.9.16 验证记录

## 真实缺陷

用户反馈多个项目“一大部分失败，只有一两个成功”。表现为少量读取成功后，其余作业持续 `BRIDGE_TIMEOUT`，面板停在「正在读取」。

只读分析确认：作业层虽然有 30 秒截止时间，但 `callHost` 内部的 `bridge.invoke` 没有单次超时。某个宿主 IPC 一旦挂起，就会占住读取槽直到 30 秒；少量成功读取消耗完机会后，其余读取只能在队列等待并超时。

## 修复

- `callHost` 给每次 `bridge.invoke` 增加默认 5000ms 超时，超时映射为瞬态错误 `HOST_IPC_TIMEOUT`。
- 只读调用（session、项目组、记忆读取）在超时后重试一次；写入调用绝不重试。
- 主服务同时在途读取上限从 4 降为 2，降低宿主 IPC 压力；读取仍可同项目并行，超限在主服务队列等待。
- 保留 0.9.15 的同步领取、0.9.14 的单一主服务队列、0.9.13 的 `finally` 名额释放。

## 回归覆盖

- `a hung host invoke times out and retries once for reads`：第一次 IPC 永不返回，20ms 超时后第二次调用成功。
- `a hung write invoke is never retried`：写入 IPC 挂起，超时失败且只调用一次。
- 主服务读取上限测试改为 2：两个读取并行，第三个排队；释放后继续。
- 读取占满时会话检查仍可领取。
- `next never waits for settings after a write is queued` 继续通过。

## 执行结果

```powershell
$env:TMP = $env:PI_SCRATCH_DIR
$env:TEMP = $env:PI_SCRATCH_DIR
$env:TMPDIR = $env:PI_SCRATCH_DIR
node --test tests/*.test.cjs
node scripts/check-release.cjs
```

- Node 回归：381 项通过，0 失败。
- 发版检查：0.9.16 元数据、文档链接、权限表与受控依赖检查通过。

## 验证边界

单次 IPC 超时只能让插件停止等待并释放槽位，不能取消底层宿主调用。若宿主持续挂起，未完成的底层 Promise 仍可能存在；但读取槽会在 5 秒超时（重试一次最多约 10 秒）后释放，不再被 30 秒作业预算长期占住。

真实多项目验收需安装 0.9.16、正常 reload 并重开「项目记忆」视图。
