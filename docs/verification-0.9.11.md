# KnowStack 0.9.11 验证记录

## 真实缺陷

0.9.10 为了“读取不受限制”，移除了读取的在途并发上限。读取被无限派发到不可取消的宿主 IPC 后，多个整表读取互相拖死，形成完全阻塞。真实遥测 `.knowstack/timings.jsonl`（pluginVersion 0.9.10）证据：

- 最近 600 条 wait 记录中，`read` 有 19 次 `claimed_timeout`，`session` 有 15 次 `claimed_timeout`，runMs 均为 30000 左右。
- 同一时段 `session` 作业仍在成功结算（20–600ms），说明不是队列拥塞，而是已领取的读取各自跑满 30 秒。
- 阻塞期间 `read_memory` 工具调用本身返回 `BRIDGE_TIMEOUT`，项目记忆完全不可读。

根因：宿主 `piDesktop.invoke` 没有取消接口，插件不能靠超时释放底层调用；并发铺满后新的读取也无从插队。

## 修复

1. 读取并发上限（`DEFAULT_READ_CONCURRENCY = 4`）：读取之间互不排斥、同项目可并行，但同时在途的读取不超过上限。
2. 超限读排在队列等待，而不是像 0.8.x 那样直接返回 `HOST_BUSY`，也不是无限派发。
3. 会话检查使用独立预算（`SESSION_CONCURRENCY = 2`），读取占满时面板仍可刷新，不会一起卡死。
4. 队列总上限 `QUEUE_LIMIT = 64`，避免读取请求无限堆积；写入仍单独限制 8 个。
5. 写入语义不变：同绑定串行、跨绑定受 `nativeConcurrency` 限制、结果不明时仍标记 `unverified` 并阻断同目标后续写入。
6. Renderer 在读取作业执行异常时补报 `failed` 回执，主服务不再空等到 30 秒才判超时；写入仍不重放、不伪造结果。

## 回归覆盖

- 读取在上限内并行：4 个读取可同时领取，不受 `nativeConcurrency=1` 的写并发限制。
- 超限排队：第 5 个读取领取返回 null（排队），不返回 `HOST_BUSY`。
- 腾出槽位后继续：报告一个读取后排队的读取立即继续领取。
- 会话检查独立预算：4 个读取占满时，`mode get` 产生的会话检查仍可领取。
- 同项目写入仍排队：读取进行中，第二个同项目写入必须等第一个结束。
- 大计数遥测：`pendingReadJobs` 为 3/4/5 时仍可写入日志，负数、非整数、不安全整数仍被拒绝。

## 执行结果

```powershell
$env:TMP = $env:PI_SCRATCH_DIR
$env:TEMP = $env:PI_SCRATCH_DIR
$env:TMPDIR = $env:PI_SCRATCH_DIR
node --test tests/*.test.cjs
node scripts/check-release.cjs
```

- Node 回归：373 项通过，0 失败。
- 判定用例：`reads run concurrently, bounded by the in-flight read cap, and queue past it`、`a full read cap cannot block the lightweight session check` 均通过。

## 验证边界

以上为自动化模拟验证。真实宿主中的阻塞是否彻底消失，需安装 0.9.11 后重载并在实际会话中观察：`read_memory` 不再返回 `BRIDGE_TIMEOUT`，且 `.knowstack/timings.jsonl` 不再持续出现 `claimed_timeout`。

本版仍不能取消已挂起的宿主 IPC：若宿主侧某个调用自身永久不返回，4 个读取槽最终仍会被占满并排队。区别是本版不会再把整个插件拖入立即完全阻塞，且面板会话检查仍可用。彻底解决需要宿主提供 IPC 取消能力。
