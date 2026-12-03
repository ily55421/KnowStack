# KnowStack 0.9.0 集成验证记录

## 目录级绑定行为

KnowStack 保留单一 PI-Desktop 插件入口、五个 Agent 工具、项目设置、确认卡和侧栏。`storageBackend` 默认是 `native`；PowerContext 仅在用户显式选择后启用，两种后端不迁移、不双写。

PowerContext 的绑定身份取自受信任 Renderer 会话中、与 `session.projectPath` 匹配的原始项目目录路径，不使用项目组主目录代替。每个目录分别计算与既有 PowerContext 集成兼容的 `SHA-256(UTF-8(path.resolve(directory)))`，并请求该目录自己的 `pi-desktop/workspace` binding。不同目录（包括同一 PI 项目组中的多个根目录）因此各自解析或初始化，不共享自动创建的 Scope。

每次先以 `allow_default: false` 解析。目录已有 binding 时复用；缺失时用确定性的 Scope 创建正文和目录哈希幂等键创建独立 Scope，再次解析确认无 binding 后写入 `{key, scope_id}`，并检查响应及最终解析结果。当前服务内相同 Server/目录的并发初始化合并为一个任务；Scope 创建超时可使用完全相同的幂等请求确认。Scope 创建和 binding 写入前均重新核对后端、会话及目录。读取之外的旧基线检查只解析、不初始化，避免 binding 删除后写操作悄悄创建替代 Scope。创建／绑定权限失败、binding 冲突、畸形响应及不可用服务均失败关闭；已有 binding 不会被重新写入，也不访问 Default Scope 或回退 PI 原生存储。

**服务端并发边界：** 已核对的 PowerContext `PUT /v1/scope-bindings` 是 upsert，没有 compare-and-set/仅创建条件。KnowStack 会在写入前重新解析，并在写入后核验；同目录的多个 KnowStack 实例使用相同请求幂等键与正文，因此会收敛到相同 Scope。但服务端无法在“最后一次解析”和 PUT 之间原子阻止另一个、使用不同 Scope 的外部客户端或管理员改绑。若要求抵御这一外部竞争，需要 PowerContext 提供服务端原子 create-if-absent 或条件写入接口；客户端当前不宣称具备该保证。

## 后端数据与写入校验

PowerContext 请求仅从主进程通过 `pi.net.fetch` 发出，默认 `http://127.0.0.1:18473`，只允许 `127.0.0.1` / `localhost`。读取完整分页的 active Atomic Memory，再按 Artifact 路由读取内容及真实 ETag。修改使用读取所得 `If-Match`，删除使用携带 Artifact 修订与 `state_version` 的 `forgotten` lifecycle。写入串行执行，前后复核会话与 binding 并读取验证；部分提交、响应丢失或回读不符按 `unverified` 处理，不自动重放，并阻止同一 Scope 的后续写入。更换后端或服务地址会使旧凭证和审批失效。侧栏、过时提醒定位和手动编辑走同一主服务。

PI 原生记忆仍由宿主原生接口管理；计时数据仅写入 `.knowstack/timings.jsonl`，不含记忆正文、项目路径或会话 ID。Agent 不能提交任意目录或 Scope。

## 自动验证

- `tests/powercontext.test.cjs`：24/24 通过，覆盖目录隔离、同目录并发初始化、既有 binding 不覆盖、Scope/绑定响应丢失、会话变更保护、旧基线不重建 binding、权限失败、分页、真实 ETag、生命周期、后端切换、部分/不确定写入及主服务到 Renderer 的可信目录元数据链路。
- 全量 `node --test tests/*.test.cjs`：**318/318 通过**。其中一次高并发满载运行时，`knowstack.test.cjs` 的过时提醒用例因单次读取触及 5 秒读预算而失败（耗时 5636ms），该用例单独复跑 19ms 通过、随后全量复跑 318/318 通过；属既有 5 秒读超时边界，与目录绑定改动无关。
- 修改模块的 `node --check`、manifest JSON 解析及 `git diff --check` 通过。
- `node scripts/check-release.cjs` 通过：0.9.0，98 个受控打包文件。
- `PluginCheck` 通过：380 个候选文件。仅报告显式高风险权限授权和本机网络能力提示；实际 PI-Desktop reload/grant 尚未完成。

## 真实 Local Server 端到端验证

对运行中的 `http://127.0.0.1:18473`（`/health/ready` 返回 200，runtime/database/embedding 均 ready）执行了真实读写验收。被测代码是插件的正式 `powercontext-backend.js` 与 `memory-service.js`；仅把宿主 `pi.net.fetch` 和会话元数据替换为等价的 Node 实现，因此覆盖真实 HTTP 契约，但不覆盖 PI-Desktop 的 Renderer/权限授权链路。

测试目标为会话 scratch 下两个独立临时目录 `live-verify/alpha`、`live-verify/beta`，未使用 KnowStack 工作区目录。全部断言通过，观测结果：

- 前置：两个目录的 binding 解析均返回 404，证明随后创建的 binding 来自本轮适配器。
- 首次读取 alpha 自动创建 Scope `scp_2da6j6g20nhpcar98x0sqn629f` 并写入 binding；`GET /v1/scopes/{id}` 返回标题 `KnowStack · alpha` 及指向该目录哈希的 `powercontext.plugin` external reference。
- 再次读取 alpha 未新增 Scope 创建或 binding 写入（各保持 1 次），binding 被复用。
- beta 目录解析到不同的 Scope `scp_4fcahtsbh8xpdjgypp9h1ktvs3`。**注意：** 这一轮 beta 读空发生在 alpha 写入前／删除后，只能证明两目录映射到不同 Scope，不构成隔离强度的证明；隔离另见下节。
- 服务层真实链路：`read` → `remember`（`POST /v1/memory/remember` 200）→ 回读标题/正文一致 → `update_memory`（真实 `If-Match` `PUT` 200，revision 1→2）→ `delete_memory`（`POST /v1/atomic-memory/lifecycle` 200，`state_version` 0→1）→ 回读 active 为 0 条。
- 清理：两个测试 binding 均通过 `POST /v1/scope-bindings/clear` 清除，解析回到 404；清除后重新读取 alpha 以同一幂等键回到**原** Scope（未产生第二份 Scope）；收尾再次清除 binding。
- 残留核对：`POST /v1/atomic-memory/list` 显示 alpha active 为空，beta active 为空；真实 KnowStack 工作区目录 `E:\code\ai-platform-amd64\KnowStack` 的 binding 解析仍为 404，全程未被创建或修改。
- 请求统计：63 次 HTTP 调用，`POST /v1/scopes` 3 次（其中 1 次为幂等重放，仅产生 2 个 Scope）、`PUT /v1/scope-bindings` 3 次、记忆写入 2 次（remember + lifecycle）。

## 数据隔离与检索真实验证

第二轮针对"数据隔离检索"单独执行，复用同一对目录与 Scope（因此不新增残留 Scope），全部断言通过：

- **并存期隔离：** alpha 写入 2 条 active、beta 写入 1 条 active 且都不删除，随后同时读取：alpha 读到 2 条且全部含 `ZQ7ISOLATIONALPHA` 标记、无 beta 内容；beta 读到 1 条且全部含 `ZQ7ISOLATIONBETA` 标记、无 alpha 内容（连标题也未泄漏）。这是上一轮缺失的关键时序。

- **隔离边界是目录而非会话：** alpha 目录换用另一 turn 编号读取，仍看到同样的 2 条，说明同目录多会话共享预期一致。
- **服务端 list 按 `scope_id` 隔离：** alpha 2 条、beta 1 条，beta 列表内无 alpha 数据。
- **服务端 search 按 `scope_id` 隔离：** `POST /v1/atomic-memory/search` 用 alpha 标记检索，alpha 命中 2 条、beta 命中 0 条；且 search 只返回 active，清理后自身标记检索为 0 命中。
- **Artifact 路由越界被拒：** 用 alpha 的 `artifact_id` 走 beta 的 Scope 路由返回 404，走 alpha 路由返回 200。
- **清理：** 5 条测试记忆全部置为 `forgotten`，两个 Scope 的 active 均为 0；两个测试 binding 清除后解析回 404。请求统计 82 次，其中 `POST /v1/scopes` 与 `PUT /v1/scope-bindings` 各 2 次（复用既有 Scope，非新建）。

### 这是数据分区，不是访问控制（实测边界）

第三轮用一个**没有任何目录身份、binding 或读取令牌的裸 HTTP 客户端**探测，结论必须写清楚：

- 匿名客户端用 `scope_id` 直接 `POST /v1/atomic-memory/list` 读 alpha：**200，返回 1 条**（含本次探针标记）。即知道 Scope ID 就能读该 Scope 全部记忆。
- 匿名 `GET /v1/scopes?limit=100` 默认列表返回 4 个既有 Scope（`Default`、`powercontext`、`PI Desktop isolation test A/B`），**不含**本插件的两个 Scope；但加上 `external_reference_kind=powercontext.plugin` 后即可枚举出这两个 KnowStack Scope。默认列表隐藏只降低偶然发现概率，不构成边界。
- 分区本身仍然成立：用 beta 的 Scope 检索 alpha 标记命中 0、alpha 自身命中 1；未知 `scope_id` 返回 404；插件层 beta 读取 0 条且不含 alpha 内容。清理后两个 Scope active 均为 0，binding 均回 404。

因此本验证证明的是**按目录的命名空间分区（数据不串）**，不是**访问控制隔离（谁能读）**。当前 Local Server 为 `access_mode: disabled` 的单用户本机部署，没有鉴权：同机任何进程只要拿到 `scope_id` 即可读该 Scope。插件的防线是"Scope 只能由可信会话目录推导、Agent 无法指定"——它防误用与串项目，不防本机恶意进程。若需要后者，必须启用 PowerContext 的 Access 模式或为本机服务加鉴权。

**残留说明：** PowerContext 未提供删除 Scope 的接口，测试目录对应的 2 个 Scope 仍在服务端：alpha Scope 含 4 条 forgotten 归档条目、beta 含 1 条，全部处于 forgotten 状态（不参与 active 读取与检索，可恢复）。两者均已无 binding，任何目录都解析不到，也不影响真实项目记忆。探测中确认服务端已有的 4 个 Scope（`Default`、`powercontext`、`PI Desktop isolation test A/B`）不属于本插件，全程未被读取内容或修改。

要补上"访问控制"这一层，需要 PowerContext 后端启用 Access 模式并做权限收缩。接口要求、角色矩阵、迁移命令、测试矩阵与待实测项见 [PowerContext 访问控制后端实现方案](powercontext-access-implementation-plan.md)。

### 服务端更新后的复核（2026-12-01）

本机服务端已重启到含 R2 受限 provisioning 的版本：`/v1/server-info` 报 `api_contract_version 1.6`，运行中 OpenAPI 含 `workspace.provision` / `workspace.provisioner`，`PUT /v1/scope-bindings` 新增 409。

**但 `/health/ready` 仍是 `access_mode: disabled`、`authentication_provider: disabled`，不带凭据读取 Scope 仍返回 200** —— 代码上线了，访问控制没开。因此上面"分区≠访问控制"的结论在当前运行态依然成立。

在**隔离实例**（真实 app + `enforced` + 独立 SQLite + 生产认证实现 `MultiBearerAuthenticationProvider`）上跑 29 项自建断言，29/29 通过：无凭据 401、无授权 403、provisioner 越界建 Scope/绑他人 Scope/非允许目录全部 403、同键改绑 409 `scope_binding_conflict` 且原绑定不变、跨 Scope 读/写/取 Artifact/检索全部 403；`disabled` 模式下新校验不生效（与当前生产一致）。详见方案的 §12。

顺带确认一项设计后果：持有 `server.observe` 即可 `GET /v1/scopes` 枚举**全部** Scope 元数据（含未授权者），正文仍 403；而解析 binding 必须 `server.observe`，所以 KnowStack 主体必然具备该枚举能力。

## 验收边界

已覆盖：真实 Server 上的自动创建、绑定、复用、按目录数据分区（含并存期 list/search/Artifact 路由越界）与"分区≠访问控制"的边界实测、写入、条件更新、生命周期删除与清理。未覆盖：PI-Desktop 桌面端 reload 与新增 `net.fetch` 权限的图形授权（需用户在应用内完成）、在真实业务项目目录上的长期使用、发布包生成，以及启用 PowerContext Access 模式后的多用户鉴权行为。PowerContext binding API 的外部改绑竞态限制见上文。