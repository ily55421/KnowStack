# KnowStack 0.9.25 性能、执行与设计优化方案

审查日期：2026-12-06。基线：工作区版本 `0.9.25`，提交 `d3517ab`（`feat(knowstack): 完善记忆治理与右侧面板至 0.9.25`）。

本轮交付为审查和优化方案，未修改插件实现、版本号或项目记忆，未打包、安装、重载插件。工作区原有未跟踪内容 `.openidea/` 和 `RELOAD_INSTRUCTIONS.md` 保留。

执行记录：用户批准后已在 0.9.26 实施，具体结果见[实施与验证](verification-0.9.26.md)。下文保留 0.9.25 审查基线、当时源码位置和原始建议；当前代码行号可能变化。

## 1. 结论与建议顺序

现有实现已经具备按项目串行写、写前修订检查、写后回读、证据核验、持久候选和结果不明后的写保护。Node 与侧栏浏览器回归均通过。下一轮最值得投入的方向，是补齐当前 JSON 路径的写入边界、消除随记忆数量放大的重复工作，并让统计覆盖真实生产链路。

建议按下面的顺序推进：

1. 修复外部编辑冲突检测、提交前取消检查、JSON 冲突重提和读取容量边界。
2. 补齐文件读写分段计时；将召回过滤从平方级降为线性；停止当前后端不需要的原生作业轮询。
3. 共享同版本快照，减少重复设置读取与界面派生计算，再依据测量决定是否需要分页、虚拟列表或检索索引。
4. 统一候选状态文案，收拢已退出生产使用的后端分支与接口。

没有发现必须依靠更换存储引擎才能解决的问题。当前每项目单文件的产品方向可以继续保留。

### 优先级与证据等级

- **P1**：建议下一轮处理；涉及数据覆盖、执行恢复或明确的扩展性瓶颈。
- **P2**：在 P1 后推进；主要改善持续开销、容量和维护成本。
- **P3**：达到规模或性能门槛后再评估。
- **已复现**：本轮用当前生产模块和合成数据实际执行确认。
- **静态确认**：调用链或计算复杂度可直接从当前源码确认，未测真实宿主收益。
- **设计建议**：可实施的改造方向，其收益或产品取舍需要后续验证。

| 编号 | 审查级别 | 优先级 | 方向 | 证据 |
| --- | --- | --- | --- | --- |
| O01 | Major | P1 | 外部正文变更未进入文件冲突凭证 | 已复现 |
| O02 | Major | P1 | 写入提交前取消检查、文件操作期限与生命周期 | 取消与停止时序已复现；期限问题静态确认 |
| O03 | Major | P1 | `JSON_FILE_CONFLICT` 后重读仍复用失败回执 | 已复现 |
| O04 | Major | P1 | 16 MiB 容量约束缺少读取侧检查 | 已复现 |
| O05 | Minor | P1 | 召回过滤存在平方级全表扫描 | 静态确认、隔离计时 |
| O06 | Minor | P1 | 生产 JSON 路径缺少相应的分段性能数据 | 静态确认 |
| O07 | Minor | P2 | 不需要的原生作业轮询和多路定频刷新 | 静态确认 |
| O08 | Minor | P2 | 重复快照、重复治理校验与元数据读取 | 静态确认、调用计数 |
| O09 | Minor | P2 | 每次编辑仍有全量派生和 DOM 状态遍历 | 静态确认 |
| O10 | Minor | P2 | 候选持久化语义、遗留接口和模块职责收拢 | 静态确认、设计建议 |

## 2. 审查范围与当前执行链路

以当前 manifest 和 `main.js` 的可达路径为准，未将历史版本问题直接套用到当前实现。

- 生产入口固定 `json-file`，唯一记忆文件是 `<project>/.knowstack/memory.json`，见 [main.js:50](E:/code/ai-platform-amd64/KnowStack/main.js:50) 和 [manifest.json:15](E:/code/ai-platform-amd64/KnowStack/manifest.json:15)。
- 工具读取和检索在插件主进程直接调用 JSON 后端，不依赖 Renderer 执行原生记忆作业。
- 侧栏通过 `memory.context`、`memory.mode`、`memory.editor`、`memory.stats` 访问主进程，另有会话激活事件和 1.5 秒刷新。
- Renderer 仍初始化原生作业工作循环、项目设置控制器及相关兼容模块。
- PowerContext 已舍弃；本方案只建议隔离、收拢遗留分支，不恢复或扩展该后端。
- `memory-jobs.js`、诊断 probe 和 `project-knowledge-source/` 不属于当前 manifest 生产入口，未把其内部问题列为当前生产故障。

```mermaid
flowchart TD
    A[Agent 工具] --> B[memory-service：会话、凭证、证据与回执]
    C[项目记忆侧栏] --> D[main：Panel 回调]
    D --> B
    B --> E[json-file-backend]
    E --> F[宿主 pi.fs]
    F --> G[项目 memory.json]
    B --> H[memory-search：排序与响应裁剪]
    I[Renderer 兼容工作循环] -. 持续 next 查询 .-> J[原生作业队列]
    B -. 当前 JSON 路径不经此队列 .-> J
```

## 3. 本轮验证与性能基线

### 3.1 实际执行的检查

环境：Windows，Node.js `v24.22.1`。

| 检查 | 结果 | 范围与限制 |
| --- | --- | --- |
| `node --test --test-reporter=tap 'tests/*.test.cjs'` | 441 通过，0 失败，0 跳过 | 当前全量 Node 回归，包含历史兼容测试 |
| `node tests/docked-cdp.cjs` | 176 通过，0 失败；8 个场景 | 独立 Chrome、模拟 bridge；4 组视口 × 明暗主题 |
| `node scripts/check-release.cjs` | 通过；加入本方案后为 130 个受控文件 | 版本、文档引用、导入和受控打包清单一致性 |
| `PluginCheck`，目录 `.` | 通过；1 条权限提示 | 提示已有高风险权限需用户授予，不代表真实宿主安装验收 |
| 当前生产模块的隔离复现 | 5 个边界场景均由断言确认 | 内存文件系统；无真实记忆写入 |

本轮没有执行真实 PI-Desktop 安装、重载、真实文件故障注入或真实宿主端到端延迟测量。浏览器结果是现有侧栏功能回归，不是 2000 条数据下的输入性能测试。

### 3.2 隔离性能数据

直接使用当前 `json-file-backend.js` 和 `memory-service.js`，文件适配器只返回内存中的 JSON 字符串。计时包含该方法内的 JSON 解析、治理校验、召回过滤和对象构造；不包含真实磁盘、宿主 IPC、模型思考或工具路由。表中未额外加入工具返回体的最终序列化。

合成条目状态为 `unverified`，没有主题撤回墓碑。无历史场景每条正文约 80 字；历史场景每条带 5 份合法旧版本。后端预热 8 次、采样 50 次；检索服务预热 5 次、采样 30 次，每 6 个样本重建服务以限制保留快照对本轮计时的干扰。P95 使用排序后的最近秩取值。

| 方法 | 条数 | 每条历史数 | JSON 字节数 | P50 | P95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `backend.read` | 18 | 0 | 6,569 | 0.145 ms | 0.268 ms |
| `backend.read` | 200 | 0 | 72,753 | 1.275 ms | 2.333 ms |
| `backend.read` | 2000 | 0 | 732,753 | 18.971 ms | 25.928 ms |
| `backend.read` | 2000 | 5 | 4,245,203 | 45.043 ms | 55.877 ms |
| `service.search`，查询 `构建 build.ps1`，limit=5 | 2000 | 5 | 4,245,203 | 52.930 ms | 62.139 ms |

这组数据说明，大快照的解析、校验、对象构造和召回过滤已经值得优化；它不能证明真实宿主的主要瓶颈一定是 CPU。

另对召回判定做局部对照：2000 条、无主题墓碑、预热 12 次、采样 80 次。当前谓词的等价副本 P95 为 **9.828 ms**，使用预构建 Set 的原型 P95 为 **0.077 ms**。仅在该合成集上断言了结果 ID 一致。此数值是局部算法对照，不是插件端到端加速比，也不代表优化已合入。

### 3.3 单次检索的调用数量

18 条合成记忆的单次 `service.search` 观察到：

| 调用 | 次数 |
| --- | ---: |
| 后端 `readText` | 1 |
| 注入的 `getSettings` | 5 |
| 注入的 `getSession` | 3 |

当前 `main.js` 中这两类元数据读取分别会调用宿主设置和活动会话 API。这里测量的是适配器调用数量，未实测其 IPC 延迟。部分重查用于保证会话归属和授权新鲜度，改造时必须保留提交边界的重新确认。

## 4. 具体优化项

### O01｜[Major / P1] 让文件冲突凭证覆盖真实内容变更

**位置：** [json-file-backend.js:66](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:66)、[json-file-backend.js:127](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:127)、[json-file-backend.js:554](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:554)。

**问题与触发条件：** `stampFor` 只使用 `revision:updatedAt`。用户直接编辑 JSON 正文、从备份恢复内容或由其他程序修改文件，但保留这两个字段时，旧读取凭证仍被视作有效。当前产品允许文件直接备份和迁移，这个场景应当被覆盖。

**本轮复现：** 读取原快照 → 外部改正文、不改修订字段 → 再读取确认 stamp 相同 → 旧窗口调用 `replace`。结果写入 1 次，外部正文被旧草稿覆盖，没有冲突错误。

**方案：**

1. 对已校验文档生成内容指纹，纳入 stamp；明确原始字节指纹或规范化结构指纹的选择。结构指纹可以避免只调整 JSON 缩进、属性顺序导致无意义冲突。
2. 使用本次 `load` 返回文档的指纹做比较，避免只依赖可被其他读取更新的全局 `stamps` Map。
3. 所有变更操作，包括编辑器整表保存、候选审批、弃用和撤回，复用同一个文件提交检查。
4. 写后继续做完整回读，指纹不能替代现有结构核验。

**边界：** 内容指纹能识别读取时已经存在的外部改动；进程内串行和“读后比较再写”仍不是跨进程原子 CAS。若后续明确支持多个进程同时写同一文件，需核实宿主提供的原子替换／版本条件写接口，再单独设计提交协议。本轮未核验 `pi.fs.writeText` 的底层原子性。

**验收：** 正文变更而修订字段不变时拒绝旧凭证、写入次数为 0；修订正常变化也拒绝；只改排版的行为符合选定指纹契约；拒绝后保留草稿。

### O02｜[Major / P1] 将取消、期限和卸载约束传递到提交边界

**位置：** [memory-service.js:79](E:/code/ai-platform-amd64/KnowStack/memory-service.js:79)、[memory-service.js:309](E:/code/ai-platform-amd64/KnowStack/memory-service.js:309)、[memory-service.js:533](E:/code/ai-platform-amd64/KnowStack/memory-service.js:533)、[memory-service.js:1012](E:/code/ai-platform-amd64/KnowStack/memory-service.js:1012)、[main.js:22](E:/code/ai-platform-amd64/KnowStack/main.js:22)、[json-file-backend.js:116](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:116)。

**问题与触发条件：** 普通新增会在证据核验阶段检查 `context.signal`，但之后的全局写队列和后端 guard 没有携带该 signal。核验完成后，在排队或文件读取期间取消调用，仍可能进入 `writeText`。

**本轮复现一：** 第一次检索后提交 `remember`；在追加读取当前文件时触发 `AbortController.abort()`。结果 signal 已取消，服务仍返回 `saved`，文件适配器写入 1 次。

**本轮复现二：** 挂起最后一次写前 guard 的设置查询，执行并等待 `service.stop()`，确认尚无写入，再释放设置响应。结果停止后仍发生 1 次 `writeText`，回执为 `saved`。guard 只在入口检查 `active`，异步设置返回后仅比较 backend epoch，而停止没有改变该 epoch；应在异步检查之后和最终提交之前重新校验生命周期。

文件适配器当前直接等待 `pi.fs.readText/writeText`。原生 `rpc` 的排队／执行计时不覆盖这些对象后端调用；单次文件 Promise 若长时间不结算，可能长期占用 `powerTail`，拖住后续写入。这是代码路径确认，未在真实宿主制造挂起。

**方案：**

- 引入操作上下文 `{ signal, deadline, epoch }`，由工具入口经服务队列传递到文件提交器。
- 入队时、取得执行权后、最后一次异步 guard 结束后、调用 `writeText` 前，分别检查取消、插件生命周期和可信会话归属。
- 区分排队预算、只读预算、写后核验预算；排队取消和写前取消可以明确返回未写入。
- 底层写入已经发出后，超时或取消必须返回 `unverified` 并保护该文件；继续处理迟到结算以核对结果，不能把 `Promise.race` 当成实际取消。
- 缺少底层取消接口时，限制尚未真正结束的调用数；同文件未知写仍阻断，其他无关文件的队列应能独立恢复。
- `stop()` 应停止接单并使未提交操作失效；对已经提交的文件操作采用有界收尾和明确的不确定结果，不能假报回滚。

**验收：** 用可控 Promise 验证排队取消、文件读后取消、卸载后迟到读取、最后一次 guard 的设置响应在停止后返回，均不触发新写入；已发出写入后的取消不能自动重放；挂起读／写的资源数量有界，状态与回执一致。

### O03｜[Major / P1] 打通 JSON 文件冲突后的受控重提

**位置：** [memory-service.js:60](E:/code/ai-platform-amd64/KnowStack/memory-service.js:60)、[memory-service.js:540](E:/code/ai-platform-amd64/KnowStack/memory-service.js:540)、[memory-service.js:585](E:/code/ai-platform-amd64/KnowStack/memory-service.js:585)。

**问题与触发条件：** 普通新增的 `RETRYABLE_APPEND_CONFLICTS` 只包含 `STALE_BASIS` 和 `CONCURRENT_CHANGE`。JSON 后端返回 `JSON_FILE_CONFLICT`，同一会话和轮次重读后重提同样 items，仍命中旧的失败回执。弃用流程已经对该 JSON 错误作了特例处理，两条写入链路不一致。

**本轮复现：** 检索 → 外部提高文件修订 → `remember` 冲突 → 同轮重新检索 → 相同 `remember`。两次均为 `failed / JSON_FILE_CONFLICT`，batchId 相同，写入次数为 0。

**方案：**

- 将错误统一为明确写前冲突类别，并让普通新增识别 `JSON_FILE_CONFLICT`。
- 沿用现有“新 basis 的 readVersion 更高、同 owner、同 binding、已确认上次未写入”的检查，允许一次有界重提。
- 重提重新执行去重、容量、证据、权限及最终冲突检查；如果外部已经保存相同事实，应跳过重复。
- 将这套分类供新增和弃用共用；`unverified`、写后回读失败和未知保存状态始终不自动重试。

**验收：** 新凭证可以越过旧的明确冲突失败；旧凭证不行；未知结果不行；重复提交仍幂等；外部已加入同事实时不重复新增。现有回归主要覆盖原生冲突，应新增默认 JSON 路径的服务级回归。

### O04｜[Major / P1] 在读取和解析前后落实容量边界

**位置：** [memory-governance.js:4](E:/code/ai-platform-amd64/KnowStack/memory-governance.js:4)、[json-file-backend.js:69](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:69)、[json-file-backend.js:37](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:37)、[json-file-backend.js:114](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:114)。

**问题：** 16 MiB 限制仅在 `persist` 序列化后检查。`load` 会完整读取、`JSON.parse` 并校验外部文件，条目数量也在 `entries.map` 之后才检查。手动放入超大文件会先消耗内存和 CPU。

**本轮复现：** 输入 16,777,303 字节的合法 v1 JSON，超过 16,777,216 字节预算，后端仍返回 `read`。

**方案：** 若已授权宿主 API 支持，读取前 `fs.stat` 检查文件字节数；读取后、解析前再检查 UTF-8 字节长度，以处理检查后文件变大的情况。解析出数组后，先检查条目数再逐条校验。保持旧字段的读取兼容，不把历史正文超长直接等同于当前新写入字段错误。

**验收：** 超限返回稳定的容量错误且不写回；等于预算、中文及 emoji 的 UTF-8 字节边界正确；超条数不做全量治理映射；失败界面保留可操作说明。若宿主不支持预先 stat，文档应说明读取后检查仍无法避免字符串初次分配。

### O05｜[Minor / P1] 预计算主题墓碑，消除平方级召回过滤

**位置：** [json-file-backend.js:153](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:153)、[json-file-backend.js:168](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:168)。

**问题：** `toReadResult` 对每条当前记忆调用 `isRecallable`，其中 `isHiddenByTopicTombstone` 再执行一次全表 `some`。没有任何墓碑时，所有当前记忆也要扫描全表；2000 条对应约 400 万次候选检查。

**方案：** 每个文档版本先构建主题撤回键 Set，再执行一次召回过滤。顺便复用 `id → entry`、主题冲突和正文指纹索引，但不要为了这项优化引入第二套持久存储。

计算量由 `O(n²)` 降为 `O(n)`；附加索引空间 `O(n)`。本轮局部原型支持其可行性，实际收益仍需生产方法复测。

**验收：** 现有排序和结果完全一致；覆盖有／无主题墓碑、record 撤回、同主题多条记录、无 semanticKey、弃用与候选混合数据。2000 条无历史的 `backend.read` P95 相比本轮同环境基线建议至少降低 30%；这是下一轮目标，不是本轮已实现收益。

### O06｜[Minor / P1] 让耗时页覆盖当前生产文件路径

**位置：** [memory-service.js:182](E:/code/ai-platform-amd64/KnowStack/memory-service.js:182)、[memory-service.js:289](E:/code/ai-platform-amd64/KnowStack/memory-service.js:289)、[memory-service.js:1000](E:/code/ai-platform-amd64/KnowStack/memory-service.js:1000)、[timing-log.js:18](E:/code/ai-platform-amd64/KnowStack/timing-log.js:18)。

**问题：** 当前 waits/bridge 主要围绕原生作业和 Renderer IPC；JSON 后端在主进程直接执行，不经过同一记录入口。耗时页不能据此解释文件读取、治理解析、检索、证据获取和写后核验各花了多少时间。现有日志白名单也没有覆盖弃用、撤回和文件阶段。

**方案：** 增加内容无关的生产操作跨度，推荐固定阶段：

| 阶段 | 含义 |
| --- | --- |
| `owner` / `settings` | 可信项目与设置读取 |
| `queue` | 等待当前文件写入车道 |
| `file_read` / `parse_validate` | 读文件、解析与治理校验 |
| `recall` / `rank` / `fit` | 生效过滤、检索和响应拟合 |
| `evidence` | 获取并核验当前会话证据 |
| `file_write` / `read_back` | 写入与回读核验 |
| `total` | 工具或管理操作的完整耗时 |

增加后端类型、字节数、条目数、快照命中、明确结果和安全错误码；仍不记录正文、证据原话、sessionId、项目路径或有效令牌。保持日志与统计数量有界，统计自身不能阻断读写。接入文件遥测后，还应为日志自身的文件写入和卸载 flush 设置有界收尾；当前 JSON 操作未产生这些记录，不把这一后续依赖误报为已发生的日志卸载故障。

**验收：** 默认 JSON 的成功、冲突、取消、读失败、写后不确定均有跨度记录；`total` 与阶段重叠关系有明确定义，避免直接相加并行阶段；成功 P95、失败率和不确定写入分别统计；旧 bridge 聚合不能被误当成单次时延。

### O07｜[Minor / P2] 按能力启用后台工作，合并定频刷新

**位置：** [renderer/knowstack.mjs:189](E:/code/ai-platform-amd64/KnowStack/renderer/knowstack.mjs:189)、[renderer/knowstack.mjs:237](E:/code/ai-platform-amd64/KnowStack/renderer/knowstack.mjs:237)、[renderer/project-controls.mjs:136](E:/code/ai-platform-amd64/KnowStack/renderer/project-controls.mjs:136)、[renderer/view-client.mjs:117](E:/code/ai-platform-amd64/KnowStack/renderer/view-client.mjs:117)。

**问题：** JSON 模式仍启动原生 `next` 工作循环；项目控制器常驻按 2 秒刷新；侧栏另按 1.5 秒核对 context/mode。即使设置窗口没打开，或记忆子页被隐藏，相关定时器也未按可见性暂停。

忽略 IPC 延迟时，1 秒空队列长轮询约 3600 次/小时，2 秒刷新约 1800 轮/小时，1.5 秒刷新约 2400 轮/小时。这些是源码频率推算，未实测真实宿主调用量或 CPU 占用，也未把不同循环机械相加为总 IPC 数。

**方案：**

- connect 返回明确能力，`json-file` 不启用 native worker、native access 队列及相关定时器。
- 项目设置页按打开／订阅启动数据源，关闭后释放；全局工具卡复用同一个轻量项目状态源。
- 保留 `session:activated` 作为即时信号；设置／记忆成功写入后发插件自己的版本失效通知，并合并同一时刻刷新。
- 根据文档可见性、页面激活和订阅数退避轮询；为宿主漏事件保留低频兜底。
- 即时身份事件可以更新界面，真正写入前仍在主进程重新核对。

**验收：** JSON 模式原生 `next` 调用为 0；空闲 10 分钟对比实际调用数；侧栏隐藏和重现、切换项目、设置失败恢复以及候选卡变化均正常。事件丢失时仍能通过兜底刷新恢复。

### O08｜[Minor / P2] 共享同版本快照，减少重复校验与元数据往返

**位置：** [json-file-backend.js:133](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:133)、[json-file-backend.js:168](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:168)、[memory-service.js:446](E:/code/ai-platform-amd64/KnowStack/memory-service.js:446)、[memory-service.js:469](E:/code/ai-platform-amd64/KnowStack/memory-service.js:469)、[memory-service.js:207](E:/code/ai-platform-amd64/KnowStack/memory-service.js:207)。

**问题：** 每次检索调用完整读取；`allEntries` 和召回集合分别执行 `publicEntry`，再次校验、复制治理和历史。每个 readToken 再保留独立完整快照；128 个 token 的数量上限不等于字节上限。相同项目、相同文件版本也重复做这些工作。

单次检索还有 5 次设置读取、3 次会话解析。已有 `modeReads` 只合并同项目的在途 mode 查询，未覆盖读取链中其他重复调用。

**方案分两步：**

1. 先共享派生数据：每个可信项目与内容指纹对应一份不可变快照、召回集合和归一化搜索字段；token 独立保存 session/turn/有效期并引用快照。同版本历史对象只校验一次。所有写入必须创建新版本，不能修改正在被 token 引用的对象。
2. 再合并读取：相同文件的在途读取可以共享，但每个调用者仍独立核验 owner。读取原文后比较指纹，可复用解析结果；这只能减少解析，仍未减少文件读取。只有宿主提供可靠的版本／变化信号后，才评估进一步减少磁盘读取。

为快照设置总字节预算和引用回收策略；淘汰后应安全重建或明确返回凭证不可用，不能把缓存缺失解释为空记忆。读取、编辑和写后回读使用相同版本约定。

对纯读取内部合并同一次操作的重复设置请求；设置写入立即使旧版本失效。权限判断和写前会话检查保持新鲜，不能用长 TTL 缓存替代授权。

**验收：** 同版本多次检索不会线性增加完整历史副本；内存基线、峰值和回收后占用均可测；外部编辑、项目切换、权限关闭及卸载不会命中过期数据；2000 条 × 5 份历史的 `service.search` P95 建议在 O05+O08 后较本轮基线降低至少 30%。对 18 条小库同时检查是否出现回归。

### O09｜[Minor / P2] 收窄每次输入的派生计算，历史按展开加载

**位置：** [renderer/memory-editor.mjs:285](E:/code/ai-platform-amd64/KnowStack/renderer/memory-editor.mjs:285)、[renderer/memory-ui.mjs:168](E:/code/ai-platform-amd64/KnowStack/renderer/memory-ui.mjs:168)、[renderer/memory-ui.mjs:216](E:/code/ai-platform-amd64/KnowStack/renderer/memory-ui.mjs:216)、[renderer/memory-ui.mjs:281](E:/code/ai-platform-amd64/KnowStack/renderer/memory-ui.mjs:281)。

**现状：** 控制器已有 ID 索引、单条校验和 `changedIds`；DOM 也已按行复用，统计页已延迟首次读取。这些机制应保留。

**剩余成本：** 每次输入仍复制 entries 数组，render 重建全量 Map、recall Set 和三组列表，并遍历所有行写 disabled/title 等状态。修订历史即使 details 未展开，也会拼接文本；结构渲染会为当前分组所有条目创建控件。

**方案：**

- 把项目选项、ID Map、治理分组和召回成员缓存到结构／治理版本，普通文本输入只更新对应条目及必要的标题引用。
- 全局 disabled 状态仅在 busy、dirty、needsRefresh 等值变化时传播；同一帧内合并非关键渲染，保留输入值和校验的即时反馈。
- 历史内容在展开时再格式化，按 history revision 缓存；后续可按条目获取历史，避免首屏传送全部历史。
- 先在 200/2000 条场景测输入 P95、长任务和首屏 DOM 数量。若仍存在明显卡顿，再评估分页或虚拟列表；必须保留键盘操作、焦点、定位和中文输入法组合输入。

**验收：** 2000 条、每条 5 份历史下，编辑单条时全表分组重建次数为 0；参考机的输入处理到下一帧 P95 目标小于 16 ms，且无新增超过 50 ms 的同步任务。此目标尚未实测；补相应浏览器性能场景后才能宣称达到。

### O10｜[Minor / P2] 统一候选语义，收拢生产接口与遗留职责

**位置：** [renderer/receipt-state.mjs:10](E:/code/ai-platform-amd64/KnowStack/renderer/receipt-state.mjs:10)、[renderer/knowstack.mjs:165](E:/code/ai-platform-amd64/KnowStack/renderer/knowstack.mjs:165)、[json-file-backend.js:245](E:/code/ai-platform-amd64/KnowStack/json-file-backend.js:245)、[memory-service.js:198](E:/code/ai-platform-amd64/KnowStack/memory-service.js:198)、[scripts/package-files.cjs:5](E:/code/ai-platform-amd64/KnowStack/scripts/package-files.cjs:5)。

**问题：** 普通候选实际已经持久写入 `memory.json`，但卡片仍显示“待确认 · 尚未保存”“候选 · 待审核，尚未确认或保存”，按钮为“保存这些记忆／不保存”。用户难以分清保存、审核、生效、弃用和物理删除。

服务同时保留自动路由、PowerContext 同步、原生调度等职责；生产已经强制 JSON 后端，部分旧接口、状态和定时器仍被初始化。原生格式与服务编辑访问也在不同模块重复适配。

**方案：**

- 产品用语统一为“已保存为候选 · 尚未生效”“批准并启用”“拒绝候选”；不确定结果文案统一为核对项目记忆，去掉默认“原生记忆”表述。
- 建立操作回执状态与条目治理状态的显式映射表，区分 `unverified` 回执和 `unverified` 旧条目；明确拒绝会保留审核记录，物理删除走独立管理入口。
- 逐步将生产服务拆成可信操作上下文、快照与 token、文件提交器、证据与治理、回执几个职责模块。先抽接口和错误分类，保持外部工具 schema 稳定。
- 清点并收拢 `sync`、native options、旧后端设置和 worker 入口；PowerContext 内部不再投入新功能。
- 历史兼容代码放到明确的兼容／测试边界，按可达入口与受控清单评估是否随包携带，避免单纯按目录递归打包全部历史资料。

**验收：** UI、工具描述、扩展指引和 README 对候选生命周期的说法一致；候选重启后仍可审核；默认生产调用不进入旧后端；删减后全量回归和受控清单检查通过。

## 5. 推荐实施批次与投入

以下为实现、补回归与本地验证的粗估人日，最终依宿主 API 的实际能力调整；不含等待真实宿主安装验收的时间。

| 批次 | 内容 | 估算 | 交付与退出条件 |
| --- | --- | ---: | --- |
| A：执行与数据边界 | O01、O02 的提交前检查、O03、O04 | 2–3 人日 | 五个复现场景转正式回归；数据不覆盖、写前取消／停止不落盘、受控重提可恢复 |
| B：性能可观测与低风险优化 | O06、O05、O07，补 O02 的期限与迟到结算 | 2–3 人日 | JSON 阶段可见；原生空轮询为 0；验证平方扫描消除；挂起资源有界 |
| C：快照与界面 | O08、O09、O10 的产品文案 | 3–5 人日 | 字节预算、快照共享、输入性能基线与状态语义验收 |
| D：结构整理 | O10 的模块和遗留接口收拢 | 1–2 人日 | 生产入口更小，接口契约稳定，测试覆盖不下降 |

存在交叉依赖：O01 的指纹约定应先于 O08 缓存；O06 在每次性能改造前建立可比基线；O02 的“不确定写不能重放”约定先于队列期限释放。若宿主缺少取消或条件写能力，应保留明确能力边界，不用绕过文件授权的原始 Node I/O 替代。

## 6. 回归与验收矩阵

| 维度 | 必测情况 | 关键断言 |
| --- | --- | --- |
| 文件冲突 | 改修订、只改正文、只改排版、备份恢复 | 陈旧写入不覆盖，指纹契约稳定 |
| 取消与生命周期 | 排队取消、文件读后取消、提交后取消、卸载迟到 | 写前 0 写入；提交后状态明确且不重放 |
| 重提与幂等 | JSON 冲突重读、旧凭证、相同事实外部已保存、未知结果 | 有界恢复、去重、未知结果不重试 |
| 容量 | 0/18/200/2000 条、超条数、16 MiB 边界 | 在昂贵校验前拒绝超限，无静默迁移或清空 |
| 召回 | 墓碑、弃用、候选、历史、替代关系混合 | 生效集合和排序不变，无旧结论重新召回 |
| 缓存 | 同版多 token、变更失效、字节预算、过期回收 | 不串 session/turn，不把 cache miss 当空库 |
| 授权 | 自动保存／弃用／撤回开关在排队时关闭 | 最终提交遵守最新项目授权 |
| UI | 2000 条、历史展开、筛选、滚动、输入法、键盘定位 | 单条编辑不做全表派生，草稿及焦点保留 |
| 可观测性 | 成功、冲突、取消、文件失败、写后不确定 | 阶段和后端正确；日志不含正文或身份 |
| 空闲 | 无设置窗口、侧栏隐藏、无待审卡；连续 10 分钟 | JSON 不发 native next，其余调用数可解释 |

实现后的基础命令：

```powershell
node --test --test-reporter=tap 'tests/*.test.cjs'
node tests/docked-cdp.cjs
node scripts/check-release.cjs
```

另需按改动范围补文件提交、默认 JSON 冲突重提、取消和性能场景。本轮隔离脚本、结果 JSON、Node 日志及浏览器回执存于本会话 `$env:PI_SCRATCH_DIR`，不进入源码或发行包；会话删除后不能依赖这些临时文件继续复测。正式实现应将所需复现固化为项目测试或受控基准脚本。

## 7. 暂缓方向与当前限制

| 方向 | 当前建议 | 重新评估条件 |
| --- | --- | --- |
| SQLite 或新的后台服务 | 保留每项目单 JSON 方向 | 单文件体积／多进程写需求超出产品边界时另立设计 |
| 向量库、embedding 和外部检索 | 暂缓，先修当前扫描与快照成本 | 有人工标注查询集证明词法召回不足 |
| 全量持久倒排索引 | 暂缓 | O05+O08 后 2000 条场景仍不能满足实际延迟目标 |
| 原生并发继续调大 | 对当前 JSON 链路收益有限 | 只有明确保留 native 生产用途时再评估 |
| 大范围状态机框架重写 | 暂缓，先统一错误与状态映射 | 现有操作组合已无法通过小模块与表驱动约束维护 |
| 一开始引入虚拟列表 | 先测派生计算和 DOM 成本 | O09 的低风险改造后仍出现长任务或输入超标 |

本轮方案文档无阻塞。后续有三项验证缺口需要明确保留：真实宿主文件 API 的期限／原子性能力、真实磁盘与 IPC 的端到端耗时、2000 条场景下的浏览器输入性能。它们不会阻止先完成已复现问题的修复。
