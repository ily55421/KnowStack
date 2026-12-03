# KnowStack 0.9.1 验证记录

## 改动范围（仅客户端）

0.9.0 把 KnowStack 接到 PowerContext，但只在服务端 `access_mode=disabled` 时可用。0.9.1 补齐访问控制客户端侧：

1. **认证**：所有请求带 `Authorization: Bearer`。令牌只从 `KNOWSTACK_POWERCONTEXT_TOKEN` 环境变量或宿主显式注入读取，**不写入插件设置明文**；含换行/控制字符的令牌直接拒绝（`POWERCONTEXT_INVALID_TOKEN`），不发出请求。
2. **错误语义分离**：401 → `POWERCONTEXT_UNAUTHORIZED`；403 → `POWERCONTEXT_PERMISSION_DENIED`。两者都失败关闭：不回退原生存储、不自动重试写入、不在 401/403 后继续自动建 Scope。
3. **受限 provisioning 契约**：创建 Scope 时同时声明 `powercontext.plugin`（值 `local.project-memory-api-probe`）与 `powercontext.workspace`（值为目录 id）。该 id 必须与 `pi-desktop/workspace` binding 的 `external_id` 一致，否则服务端拒绝。
4. **幂等键升级**：`knowstack-project-scope-v2:<id>`。引用集合变化后与旧键不再撞车（旧键对应不同请求体会被服务端判为幂等冲突）。已有 binding 仍优先复用，不重建 Scope。
5. **目录身份改为项目内 id 文件**：`.knowstack/service-ids.json`（`{ id, paths }`），新增该文件的 `fs.read`/`fs.write` 范围；身份缺失/损坏的处理语义见下文「隔离边界」。
6. 设置页增加令牌来源提示；编辑器文案区分未授权 / 令牌非法 / 权限拒绝 / 身份文件不可用。

## 自动验证

- 全量 Node 回归：**334/334 通过**（0.9.0 为 318；本版新增 16 项）。
- `tests/powercontext.test.cjs`：**31/31 通过**。覆盖：
  - 配置令牌后每个请求都带 Bearer；未配置时完全不带；环境变量可作为令牌来源；
  - 401 映射为未授权且不自动建 Scope；403 映射为权限拒绝；含换行/控制字符的令牌零请求；
  - 创建体同时含 `powercontext.plugin` 与 `powercontext.workspace`，后者等于 binding 键 `external_id`（32 位 id），幂等键为 v2；
  - 同一目录的大小写/junction 写法经规范化后收敛到同一路径键。
- `tests/service-ids.test.cjs`：**9/9 通过**。覆盖：首次发号并写入 `{id, paths}`；同路径复用、不同路径互不影响；**主根搬走/复制后继承工作区 id**；**次级根不继承、保持隔离**；文件损坏/值非法失败关闭且不覆盖原文件；读写不可用错误码；并发收敛；空文件视为未初始化；其他路径条目保持不变。
- 模拟服务端新增契约断言：Scope 创建若缺少插件引用、或 `powercontext.workspace` 不是 32 位 id，测试直接失败。
- **enforced 兼容性说明**：目录身份改为 id 文件后，`powercontext.workspace` 的值不再等于服务端 allowlist 里的目录摘要，因此服务端的受限 provisioning 策略目前**不会接受**本标识（会 403）。当前部署是 `access_mode=disabled`，不受影响；若将来开启 enforced，需要管理员预建 Scope/binding，或由后端支持 id 型标识。此前基于 `sha256(dir)` 的 5/5 契约核对对应上一版设计，仅作历史记录。
- `node --check`、manifest JSON 解析、`node scripts/check-release.cjs`、`git diff --check`、`PluginCheck` 全部通过。

## 隔离是主目标；Access 模式是可选项

产品目标是**项目记忆数据按目录隔离**，不是访问控制。隔离由 Scope 分区实现，与 `access_mode` 无关：`disabled` 时同样生效。本机单用户部署保持 `disabled` 即可，令牌改动在未配置 `KNOWSTACK_POWERCONTEXT_TOKEN` 时不发任何认证头，不影响现有行为。

本机 `http://127.0.0.1:18473` 当前即为 `access_mode=disabled`（`api_contract_version 1.6`）。因此下面的隔离验证就是在**实际生产配置**下跑的。

## 真实服务端冒烟（18473）

用 0.9.1 适配器对临时目录 `live-verify-091/ws` 跑真实链路：

- 首次读取创建 Scope：`POST /v1/scopes` 返回 **201**，请求体含 `powercontext.plugin` + `powercontext.workspace`（摘要等于 binding `external_id`）与 `knowstack-project-scope-v2` 幂等键 → 服务端 schema 接受新创建体。
- 再次读取走复用路径（不再发创建请求）。
- 写入 → 回读命中 → `forgotten` 删除 → active 归零。
- 清除 binding 后解析回到 404。共 17 次请求。

残留：测试目录对应 1 个新 Scope（含 1 条 forgotten 归档条目），无 binding；此前 0.9.0 的两个测试 Scope 不变。

## 隔离验证（disabled 模式，真实服务端）

用 0.9.1 代码对同一项目组（`projectGroupId` 相同）的两个目录 `isolation-091/proj-a`、`proj-b` 跑真实链路，86 次请求，全部通过：

- 两个目录解析到**两个独立 Scope**（`scp_1tmkhdm27d924ftje2dvm9nmah` / `scp_4xnqv86me9hxvrvhx0dc26ekec`）。
- 甲写入 2 条、乙写入 1 条，**同时保持 active**：甲只读到自己的 2 条、乙只读到自己的 1 条，正文与标题都不串。
- 服务端 `POST /v1/atomic-memory/list` 按 `scope_id` 隔离（2 / 1）；`search` 用甲的标记在甲命中 2、在乙命中 **0**。
- 用乙的 Scope 路由取甲的 Artifact → **404**。
- 清除甲的 binding 后，乙仍解析到原 Scope 且可读（互不影响）；重新读取甲以同一幂等键回到原 Scope。
- 收尾：两个 Scope active 归零，binding 全部清除并回到 404。

**隔离边界与已知取舍：**

- 边界是**目录**，不是会话：同目录的多个会话共享同一份记忆（预期行为）。
- 不同目录 → 不同 Scope，互不可见；同组目录也不共享。
- **身份来自项目内 id 文件**：`<workspace>/.knowstack/service-ids.json`，格式 `{ id, paths }`。`id` 是工作区自身身份、跟随目录（连同该文件复制或搬走会沿用同一份记忆）；`paths` 按规范化路径（realpath + Windows/macOS 小写）分键，供同组次级根目录各自使用，**次级根不继承 `id`**。
- 文件损坏或值非法 → `POWERCONTEXT_IDENTITY_INVALID` 失败关闭，且**不覆盖**原文件，避免静默换号把记忆拆走；文件缺失（首次）才正常发号。
- 该文件是权威身份：**带着它克隆/复制的目录会共享原项目记忆**，直到删除该文件。这是刻意设计（记忆跟目录走），代价是它必须按敏感文件对待（建议加入 `.gitignore`）。

**身份文件实测（真实服务端）：** 主目录生成 id `ddd3fc1d…` 并绑定 Scope `scp_13a49sh6garjshj1qya2qytsrx`；同组次级目录得到独立 id `ec4044bf…` 与独立 Scope，读不到主目录记忆；把主目录连同 `.knowstack/service-ids.json` 复制到新路径后，新目录解析到**同一个 Scope** 并读到原记忆；收尾已删除测试记忆并清除 binding。

**路径写法实测：** 同一目录的原样 / 全大写 / junction 三种写法经 `directoryIdentity` 归一化后得到同一路径键，指向同一个 Scope；不同目录仍是不同 Scope。

## 验收边界

- 未在真实 `enforced` 部署上执行读写；未验证 `remember` 后是否自动建立 `artifact.owner`，也未验证「有 contribute 无 owner」能否 forgotten（方案 §11 仍列为待实测）。
- 令牌需在**启动 PI-Desktop 之前**写入环境变量；进程内修改不生效。
- 桌面端 reload 与 `net.fetch` 权限授权仍需用户在图形界面完成。
- 发布包未生成。
- 0.9.0 的历史验证见 [0.9.0 验证说明](verification-0.9.0.md)。