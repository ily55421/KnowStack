# KnowStack 0.9.14 验证记录

## 真实缺陷

用户指定项目 `E:\workspace\tf` 仍出现读取首超时。只读检查该工作区 `.knowstack/timings.jsonl`（2000 行）：

- 0.9.13 期间 `read` 有 8 次 `claimed_timeout`，`session` 有 19 次 `claimed_timeout`，均跑满约 30 秒。
- 同一版本 `projectGroupMemoryGet` 仅被调用 5 次，最大 7.3ms、零失败；`sessionGet` 最大 317.9ms、零失败。
- 因此大多数读取作业被领取后没有走到宿主记忆读取，卡点位于渲染器读取调度，而非宿主记忆 API 本身。

## 根因

主服务已经对读取实施在途上限（4 个）与队列等待。0.9.13 又在 Renderer 加了一层读取信号量，形成重复排队：主服务已领取的作业进入 Renderer 队列后，可能等待另一批已领取作业；两层队列叠加时，读取作业被主服务标记为 active，却无法在 Renderer 执行和回报，最终只能由主服务等满 30 秒判超时。

## 最终修复

- 移除 Renderer 的第二个读取信号量与 `readQueue`。
- `runConcurrent` 对主服务已领取的读取立即执行，不再二次排队。
- 读取的在途上限、排队和超时统一由主服务管理：默认最多 4 个同时在途，超限在主服务队列等待，排队预算 30 秒。
- 保留 0.9.13 的执行/回报分离与 `finally` 名额释放，保留 0.9.12 的面板调用超时与失败自愈。

## 回归覆盖

- `renderer does not add a second read queue behind the main-service scheduler`：主服务已领取的 6 个读取任务在 Renderer 全部立即开始，峰值 6；证明 Renderer 不再叠加信号量。
- `unload rejects a read that has not started yet`：卸载后未启动读取以 `UNLOADED` 结束。
- 主服务测试 `reads run concurrently, bounded by the in-flight read cap, and queue past it`：读取在主服务上限内并行、超限排队、释放后继续。
- `a full read cap cannot block the lightweight session check`：读取占满时会话检查仍可领取。

## 执行结果

```powershell
$env:TMP = $env:PI_SCRATCH_DIR
$env:TEMP = $env:PI_SCRATCH_DIR
$env:TMPDIR = $env:PI_SCRATCH_DIR
node --test tests/*.test.cjs
node scripts/check-release.cjs
```

- Node 回归：378 项通过，0 失败。
- 发版检查：0.9.14 元数据、文档链接、权限表与受控依赖检查通过。

## 验证边界

本版移除的是插件内部重复队列，不能取消宿主 `bridge.invoke`。若 4 个在途读取同时永久挂起，主服务会在各自截止时间失败并释放名额；后续排队读取继续按主服务队列预算处理，不再被 Renderer 二次队列永久扣住。

真实项目 `E:\workspace\tf` 需安装 0.9.14、正常 reload 并重开「项目记忆」视图后验收。
