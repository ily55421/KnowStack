# KnowStack 0.9.4 验证记录

## 目标

0.9.3 引入 `auto` 模式，但默认仍是 `native`，且只有操作发生时才按缓存探测一次。0.9.4 按需求改为：

1. **默认就是自动模式**：没有显式保存过 `storageBackend` 时按 `auto` 处理。
2. **后台定时检测、动态判断**：主体进程每 10 秒强制探测一次 `GET /health/ready`，服务启停后无需用户操作即可切换路由。

## 实现

| 位置 | 作用 |
| --- | --- |
| `memory-service.js` `backendInfo()` | `current?.storageBackend ?? 'auto'`：未保存选择即为自动模式。显式 `native` / `powercontext` 语义保持不变。 |
| `memory-service.js` `routeTick()` | 每 `routeCheckMs`（默认 10000）读一次设置；仅当模式为 `auto` 且适配器有 `health` 时，调用 `health({ force: true })` 再走一次 `backendInfo()`。定时器 `unref()`，`stop()`/`onUnload` 清除；轮询异常全部吞掉，绝不影响读写。 |
| `powercontext-backend.js` `health({ force })` | `force` 绕过 30s/5s 缓存，保证后台心跳真的发出一次 `GET /health/ready`（500ms 超时）。其余调用仍走缓存。 |
| `renderer/project-controls.mjs` | 初始 `backend: 'auto'`；下拉框始终显示 `configuredBackend`，路由与降级原因进入状态。 |
| `renderer/settings-ui.mjs` | 默认按 `auto` 渲染；未加载显示「当前使用：读取中…」；「自动」提示改为「默认，每 10 秒后台探测」。 |

路由翻转仍然走签名比较：`backendSignature` 含实际路由，翻转即递增 epoch、清空 `bases`、作废待审批候选，因此不会出现「读在 PowerContext、写在原生」。

## 自动化验证

```powershell
node --test tests/*.test.cjs
```

结果：**348/348 通过**（0.9.3 为 346）。本版新增：

- `未设置 storageBackend 时默认是自动路由`：不传 `storageBackend`、探测正常时 `configuredBackend='auto'`、`route='auto'`、`backend='powercontext'`。
- `后台定时探测在服务恢复后自动把路由切回 PowerContext`：`routeCheckMs=5`；先降级（`route='auto-fallback'`），把假服务置为健康后等待 60ms，探测次数增加，`backendInfo().route` 变为 `auto`，随后的读取走 PowerContext。
- `health probe reports reachability, classifies denials and caches the answer`（0.9.3 已有，本版继续覆盖缓存与错误分类）。

## 实测

- 本机 `http://127.0.0.1:18473/health/ready`：`Invoke-WebRequest` 返回 200，耗时约 41ms，远低于 500ms 探测预算，因此后台心跳不会造成可感知开销（每 10 秒一次只读请求）。
- 未在真实宿主里做「停服务 → 降级 → 起服务 → 恢复」的点击级演练；该路径由上述心跳测试与 0.9.3 的路由测试覆盖逻辑层。

## 真实端到端：一键同步到本机 Local Server（2026-01 实测）

用真实 HTTP（`http://127.0.0.1:18473`）、真实 `service-ids.js` 身份文件、临时项目目录，原生侧由真实 `renderer/native-memory.mjs` 处理读作业，服务端由真实适配器发起请求：

| 步骤 | 结果 |
| --- | --- |
| 第一次同步 | `{status:"synced", added:2, duplicates:0, conflicts:0, failed:0, remaining:0}`；服务端 `POST /v1/scopes` 1 次，Scope `scp_2g3xt52fk4zhp6mazc70dkyeht` |
| 第二次同步 | `{status:"synced", added:0, duplicates:2}`，未再创建 Scope（幂等） |
| 目标 Scope 回读 | `["真实同步条目A","真实同步条目B"]`，与原生条目一致 |
| 清理 | 两条经 `forgotten` 生命周期遗忘，活动条目 0；临时目录已删除；请求统计 `create=1, resolve=14, list=8` |

残留：该测试 Scope 及其 binding（指向已删除的临时目录 id）仍留在服务端，仅含 2 条 forgotten 记录；不影响真实项目。

仍未覆盖：真实宿主界面里点击「同步当前项目到 PowerContext」按钮（需要安装本包后在 PI-Desktop 中执行）。

## 已知取舍

- **降级期间写入只进原生**，恢复后不自动回灌；需要手动点「同步当前项目到 PowerContext」。
- **显式 PowerContext 仍失败关闭**，也不参与后台探测（探测只服务 `auto`）。
- 心跳间隔 10 秒：服务挂掉后最多 10 秒才把路由标记为降级；此窗口内首个 PowerContext 请求会失败（按失败关闭处理，不会写出错误数据）。
- 每次心跳是一次 `GET`，在插件生命周期内持续；`onUnload` 会清除定时器。