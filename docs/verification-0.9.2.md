# KnowStack 0.9.2 验证记录

## 目标

0.9.0/0.9.1 之后，选择 PowerContext 后仍需 Agent 或手动逐条重建已有原生记忆。0.9.2 在插件设置页提供一个**用户主动触发**的一键同步：把当前会话项目的 PI 原生记忆并入当前项目的 PowerContext Scope。

边界保持 0.9.1 不变：切换后端仍然不迁移、不双写；同步只在点击时发生，且只新增。

## 实现

| 位置 | 作用 |
| --- | --- |
| `memory-rules.mjs` `planSync()` | 纯函数判重：标题+正文（NFKC、去首尾空白）完全相同 → 已存在；同名不同正文 → 冲突；正文为空 → 跳过。冲突项只记录标题，不产生任何写入。 |
| `memory-service.js` `syncToPowerContext()` | 后端必须是 PowerContext（`SYNC_REQUIRES_POWERCONTEXT`）；经 `session()` 解析可信项目；`rpc('read', owner)` 读原生（固定通道，不经后端选择）；`powerContext.read` 取目标基线；每批 20 条 `powerContext.append`，20 秒预算；每批成功后用返回的 `after` 更新基线。 |
| `main.js` `onRendererCall('sync')` | 主进程调用 `pi.session.getActive()` 注入 `sessionId`，Renderer 传入的 `sessionId` 被覆盖；无活动会话抛 `NO_PANEL_PROJECT`。 |
| `renderer/project-controls.mjs` | `change({action:'sync'})` 串行执行，`syncResult` 进入状态；失败时落 `syncResult.errorCode`，不污染设置错误行。 |
| `renderer/settings-ui.mjs` | 「同步当前项目到 PowerContext」按钮 + `#knowstack-sync-status` 状态行；非 PowerContext 后端或 busy/未加载时禁用，并说明原因。 |
| `manifest.json` | `rendererCallMethods` 加入 `sync`；无新增权限。 |

安全属性：

- 只处理宿主选中的当前项目；Agent 不能指定目录、Scope、服务地址。
- 只新增，不改写、不删除，也不触碰原生存储。
- 写前复核后端与项目归属（`guard`），后端切换会使同步中止（`BACKEND_CHANGED`）。
- 某批结果不明（`powerContextAttempted`）→ 立即返回 `unverified`，把该目标加入 `blocked`；后续同步与写入返回 `PREVIOUS_WRITE_UNVERIFIED`，不再追加。

## 自动化验证

```powershell
node --test tests/memory-rules.test.cjs tests/settings-keyed-ui.test.cjs tests/knowstack-ui.test.cjs tests/knowstack.test.cjs
```

覆盖的新用例：

- `planSync adds only missing entries and never rewrites same-title content`：冲突、已存在、空正文、空白归一化、空目标。
- `一键同步把原生记忆并入 PowerContext，重复执行幂等且不改原生`：首次新增 1 条，第二次全部计入已存在，目标侧仍只有 1 条，原生写入次数 0。
- `未选择 PowerContext 时同步被拒绝，不写任何后端`：后备原生时返回 `SYNC_REQUIRES_POWERCONTEXT`，无写入。
- `同步遇到结果不明立即中止，并把该目标标记为待核对`：首个批次抛 `powerContextAttempted` → `unverified`；再次同步返回 `PREVIOUS_WRITE_UNVERIFIED`，追加次数仍为 1。
- `sync renderer call resolves the session in the host and ignores renderer input`：Renderer 传入伪造 `sessionId` 被替换为宿主 `real-session`；无活动会话时 `NO_PANEL_PROJECT` 且不进入服务层。
- `settings expose one-click sync that stays off until PowerContext is selected`：原生后端禁用并提示；切换到 PowerContext 后可点击；状态行分别显示「已同步：新增 2，已存在 3，同名冲突 0，失败 0」与「同步未完成：BRIDGE_TIMEOUT（已新增 20）」；busy 时禁止再次点击。

全量结果：`node --test tests/*.test.cjs` → 340/340 通过；`node scripts/check-release.cjs` 通过（102 个受控文件，2744591 字节）。

## 未覆盖（发布前须知）

- **真实宿主点击**：本次验证是 Node 测试台与模拟 DOM，没有在 PI-Desktop 里重载后实际点击按钮。安装 0.9.2 包后需要在设置页确认：切换后端后按钮变为可用、点击后状态行给出计数。
- **真实 PowerContext 同步**：未对运行中的 Local Server 执行同步；0.9.0/0.9.1 已验证的 `read`/`append`（`POST /v1/memory/remember`）契约未变，同步复用同一路径与分批回读。
- 冲突条目不会被更新到目标侧，也不会写回原生；需要人工比对两端原文后手动处理。
- 同步不处理 `blocked` 之外的恢复流程：目标被标记待核对后，需人工核对目标条目再重新装载插件（或等待后续版本提供清理入口）。