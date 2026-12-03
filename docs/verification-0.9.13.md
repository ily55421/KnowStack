# KnowStack 0.9.13 验证记录

## 真实缺陷（用户报告：插件彻底不可用）

症状：工具卡显示「未保存 / RENDERER_JOB_FAILED」，并出现「无法读取项目开关，请检查会话归属和权限」；右侧面板没有记忆内容。

## 诊断证据

1. 宿主日志无 KnowStack 相关 error/warn，插件进程未崩溃。
2. `.knowstack/timings.jsonl`（pluginVersion 0.9.12）中 `sessionGet` 最大 561.7ms、`projectGroupMemoryGet` 最大 60.2ms、**failures=0**——宿主调用本身不慢也不失败。
3. 同一时段面板心跳稳定（`session` 作业间隔中位数 1500ms、`pendingReadJobs=0`），但工具侧的 `session` 作业偶发整 30 秒 `claimed_timeout`。
4. 用真实 `createService` 做端到端核验（模拟渲染器持续领取并回报），连续 10 次 `mode` + `read` 全部成功、总耗时 67ms——主服务调度没有回归。

结论：问题在渲染器侧——作业被领取后没有回报，主服务只能等满 30 秒。

## 根因

0.9.12 新增的失败回报块：

```js
} catch {
  if (!state.stopped && ['session', 'read'].includes(job.operation)) {
    await call('report', { ... });
  }
}
finally { state.activeJobs -= 1; schedule(0); }
```

改写后曾出现 `if (!readOnly) return;` 分支：写入作业抛错时直接 `return`，**跳过同一异步函数里的 `finally`**，于是 `activeJobs` 不再递减、`schedule(0)` 不执行，领取循环停摆。此后所有 `mode` 与 `read` 都无人领取，30 秒后排超时，正是用户看到的两个报错。

## 修复

- 执行与回报分离：`catch` 只决定回执内容，名额释放固定在 `finally`；`report` 移到 `finally` 之后，失败也不阻断下一次领取。
- 失败回执保留真实错误码（`UNLOADED`、`SESSION_UNAVAILABLE` 等），不再一律覆盖成 `RENDERER_JOB_FAILED`。
- 渲染器读取并发加硬上限 `READ_LIMIT = 4`（信号量实现，令牌在 `acquire` 内同步递增），避免无上限并发压满宿主 `invoke`；读取仍可并行。
- 面板 `load()` 失败自动重试（0.9.12 已有）保留，且不覆盖草稿。

## 回归覆盖

- `concurrent reads are capped so they cannot saturate the host bridge`：12 个并发读取峰值不超过 4，且峰值大于 1（仍并行）。
- `an unload during a queued read releases its slot`：排队中的读取在卸载后以 `UNLOADED` 结束，不泄漏名额。
- `a failed panel load retries by itself and restores memory content`
- `automatic retry never overwrites an unsaved draft`
- `a hung host call times out instead of wedging the panel forever`

## 执行结果

```powershell
$env:TMP = $env:PI_SCRATCH_DIR
$env:TEMP = $env:PI_SCRATCH_DIR
$env:TMPDIR = $env:PI_SCRATCH_DIR
node --test tests/*.test.cjs
node scripts/check-release.cjs
```

- Node 回归：378 项通过，0 失败。
- 发版检查：0.9.13 元数据、文档链接、权限表与受控依赖检查通过。

## 验证边界

以上为自动化模拟与本地端到端核验，不等于真实宿主验收。升级后需正常 reload，并**关闭再打开一次「项目记忆」视图**（旧 webview 仍运行旧代码），随后确认：

- 工具卡不再出现「无法读取项目开关」。
- 面板能显示记忆条目与正文。
- 设置页显示版本 0.9.13。

宿主 `bridge.invoke` 仍无取消能力；本版保证「一次作业失败不会让领取循环停摆」，但无法取消已挂起的宿主调用。
