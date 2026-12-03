# PowerContext 访问控制后端实现方案

> 目标：把当前"按 Scope 的数据分区"升级为"按主体的访问控制"，让同机上没有凭据或没有授权的进程无法读取 KnowStack 项目的记忆。
>
> 范围：本文是 **PowerContext 后端**（`D:\code\ai\powercontext`）的实现方案，附 KnowStack 客户端配合改动。文档放在 KnowStack 仓库便于与集成验证同处查阅。
>
> 事实基础：本文所有接口、角色、环境变量、命令参数均取自 PowerContext 源码，标注了文件与行号。标注 **待实测** 的条目尚未在本机验证，不得当作结论。

---

## 1. 现状与问题

### 1.1 已实测的事实

| 探测 | 结果 |
| --- | --- |
| 裸 HTTP 客户端（无目录/binding/令牌）`POST /v1/atomic-memory/list {scope_id}` | 200，读到该 Scope 全部 active 记忆 |
| 同上，`GET /v1/scopes?external_reference_kind=powercontext.plugin` | 200，枚举出所有 KnowStack Scope |
| Beta Scope 检索 Alpha 标记 | 0 命中（分区成立） |
| `GET /health/ready` | `access_mode: disabled`、`authentication_provider: disabled`、`access_provider: disabled` |

结论：当前隔离是**命名空间分区**，不是**访问控制**。任何能连到 `127.0.0.1:18473` 的进程都可以读任意 Scope。

### 1.2 源码现状

PowerContext 已内置完整的 Access 子系统，只是默认关闭：

- `src/powercontext/cli/config.py:187`：`POWERCONTEXT_SERVER_ACCESS_MODE` 默认 `disabled`（可选 `enforced`）。
- `src/powercontext/ops/local_policy.py:104-105`：本地部署默认同时写 `ACCESS_MODE=disabled`、`AUTH_ENABLED=false`。
- `src/powercontext/server/cli.py:1021-1034`：`ACCESS_MODE=enforced` 时创建 `AccessControlService`，并把静态 Bearer 对应的主体 `service:server-token` 作为 bootstrap administrator。
- `src/powercontext/builtin/authz/service.py:1785-1792`：`access_control_for_mode()` 在 `enforced` 且无 PDP 时抛 `AccessUnavailableError`（fail closed）。
- `src/powercontext/builtin/authz/errors.py`：`AccessIdentityRequiredError`（无身份）、`AccessDeniedError`（无权）、`AccessUnavailableError`（依赖不可用），对外错误码分别为 `access_identity_required`、`access_denied`、`access_unavailable`。

即：**不需要新写鉴权子系统，需要的是"开启 + 收缩权限 + 迁移存量 + 客户端带凭据"**。

---

## 2. 目标与威胁模型

### 2.1 目标

1. 未携带有效凭据的请求一律拒绝（401）。
2. 知道 Scope ID 但没有该 Scope 授权的主体一律拒绝（403）。
3. KnowStack 只对自己目录绑定的 Scope 有读写权限；越权读取返回 403。
4. 授权可审计、可撤销、可轮换，且不要求重启为每次请求重建策略。
5. 关闭 Access 时行为与现在完全一致（可回滚）。

### 2.2 明确不做

- 不防"拿到 KnowStack 令牌的本机进程"：那等价于 KnowStack 本身。令牌保护放在客户端侧（见 §7.2）。
- 不做跨机/多租户网络暴露：仍只监听回环地址。
- 不替代 KnowStack 授权模型（approvals、autoSave 等），二者正交。

---

## 3. 目标架构

```
PI-Desktop (KnowStack main.js)
   │  Authorization: Bearer <knowstack-token>
   ▼
PowerContext Server  ──►  AuthenticationProvider（Bearer → PrincipalRef）
   │                          │
   │                          ▼
   │                      AccessControlService（PDP）
   │                          │  主体 + 动作 + 资源 → allow/deny
   ▼                          ▼
 Scope / Artifact 存储   ★ 授权绑定表（access bindings）+ 审计
```

关键约束（源码事实）：每个路由在 `src/powercontext/http/_generated/operations.py` 声明了 `AccessRequirement`，请求命中路由前完成鉴权与授权，未通过则 401/403。

---

## 4. 权限矩阵（KnowStack 所需）

下表 `AccessRequirement` 取自 `operations.py`，动作来自 `builtin/authz/models.py:378-412`。

| KnowStack 操作 | 路由 | 需要的动作 | 满足它的角色 | 备注 |
| --- | --- | --- | --- | --- |
| 解析目录 binding | `POST /v1/scope-bindings/resolve` | `server.observe` | `server.observer` | 只读解析，最小权限 |
| 列出 active 记忆 | `POST /v1/atomic-memory/list` | `scope.read` | `scope.viewer` / `scope.contributor` | |
| 检索 | `POST /v1/atomic-memory/search` | `scope.read` | 同上 | |
| 读取 Artifact | `GET /v1/scopes/{s}/artifacts/atomic-memory/{id}` | `artifact.read` | `scope.viewer` 的子动作 | |
| 新增记忆 | `POST /v1/memory/remember` | `scope.contribute` | `scope.contributor` | |
| 修改记忆（PUT + If-Match） | `PUT .../artifacts/atomic-memory/{id}` | `artifact.write` | **`artifact.owner`** | `scope.contributor` 的子动作不含 `artifact.write`（models.py:395-400） |
| 删除（forgotten 生命周期） | `POST /v1/atomic-memory/lifecycle` | resolver `atomic_memory_domain_access` | 由领域服务动态判定 | `app.py:5121-5123` 静态返回空，实际授权在领域层 |
| **创建 Scope** | `POST /v1/scopes` | **`server.admin`** | `server.admin` | `operations.py:783` |
| **写入/清除 binding** | `PUT /v1/scope-bindings`、`POST /v1/scope-bindings/clear` | **`server.admin`** | `server.admin` | |

### 4.1 核心矛盾

KnowStack 现在会**自动**创建 Scope 并写 binding（缺 binding 时幂等初始化）。这两步都要 `server.admin`。若直接把 `server.admin` 交给插件令牌：

- 优点：零改动即可工作。
- 缺点：插件令牌等同服务器管理员，一旦本机进程窃取令牌即可创建/改绑任意 Scope——**访问控制的目标部分落空**。

因此方案分两条路线，推荐 R1。

---

## 5. 实现路线

### R1（推荐，先落地）：管理员预配置 + 插件只解析

后端改动量最小，语义最干净：

1. 运维为每个项目目录创建 Scope 并写 binding（管理员令牌或本地 CLI）。
2. 给 KnowStack 的主体授予 `server.observer` + 目标 Scope 的 `scope.contributor`。
3. KnowStack 关闭自动初始化，改为**只解析**；解析失败给出明确错误，不再自动建 Scope。

代价：新项目目录需要管理员动作，自动 Provisioning 消失。

### R2（推荐，随后）：受限 Provisioning 端点

保留自动化的同时不授予 `server.admin`：

1. 新增动作 `workspace.provision`（或专用角色 `workspace.provisioner`），仅允许：
   - `POST /v1/scopes`（受限于请求体必须携带 `powercontext.plugin` external reference 且目录哈希在允许列表内）
   - `PUT /v1/scope-bindings`（仅当 `key.integration/kind` 为 `pi-desktop/workspace` 且 `external_id` 在允许列表内、且当前无其它 binding）
2. 允许列表来源：部署配置（如 `POWERCONTEXT_PROVISIONING_DIRECTORIES`，逐行目录绝对路径；服务端自行做 `path.resolve` + SHA-256，绝不接受客户端直接给哈希）。
3. 端点内实现"仅创建、不覆盖"：当前 `ScopeApplication.bind()` 走 `set_binding()` upsert（`src/powercontext/builtin/scope/application.py:253-269`），需新增 `bind_if_absent()` 语义并在同一事务内先查后写，冲突返回 409。这同时消除 KnowStack 侧已知的外部改绑竞态。

R2 的验收标准：同一 binding 键第二次写入不同 Scope 必须 409，且不得改变原绑定。

### R3（不推荐，仅作记录）：直接授予 `server.admin`

可用于单机、单信任域、快速验证；文档与安全说明中必须写明等价于管理员权限。

---

## 6. 后端实施步骤

### P0 准备（不改行为）

1. `powercontext server access-ownership-migrate --action plan`（`server/cli.py:578-636`）输出存量 ownership 缺口清单。
   - 该命令在 `ACCESS_MODE=disabled` 时也可运行，用于切换前预演。
2. 记录 `/health/ready` 基线；确认数据库与配置文件位置（`POWERCONTEXT_SERVER_DATABASE_URL`、env 文件）。
3. **待实测**：`ACCESS_MODE=enforced` 后 `/health/ready` 是否需要认证。若需要，需给探活单独豁免或让客户端带令牌。

### P1 开启强制访问控制（最小闭环）

1. 配置（环境变量或 `powercontext` 配置向导写入）：
   - `POWERCONTEXT_SERVER_ACCESS_MODE=enforced`
   - `POWERCONTEXT_SERVER_AUTH_ENABLED=true`
   - `POWERCONTEXT_SERVER_AUTH_TOKEN=<强随机>`
   缺失令牌时启动会失败并提示 `set POWERCONTEXT_SERVER_AUTH_TOKEN=... or disable Access Control`（`server/cli.py:112-116`）。
2. 启动后该令牌主体为 `service:server-token`，且被 bootstrap 为 administrator（`server/cli.py:1021-1033`）。
3. **存量迁移**（切换后写操作必需）：
   ```
   powercontext server access-ownership-migrate --action apply \
     --owner service:server-token --maintenance-confirmed [--scope-id <id> ...]
   ```
   `apply` 强制要求 `--owner TYPE:ID` 与 `--maintenance-confirmed`（已停止所有使用该库的服务进程）。
   `atomic-memory` 属 `OWNED_ARTIFACT_FAMILIES`（`src/powercontext/server/ownership.py:53`），存量 Artifact 无 owner 关系时 PUT/forget 会被 403。
4. 验证：无令牌 → 401 `access_identity_required`；错误令牌 → 401；正确令牌 → 200。

### P2 多主体（脱离"单令牌 = 管理员"）

`MultiBearerAuthenticationProvider`（`src/powercontext/server/authentication.py:132+`）读取受保护的 JSON 身份文件，`identities[]` 每项含 `credential_id`、`token_digest`（SHA-256）、`subject`（Principal）。轮换在下一请求生效。

分配建议：

| 主体 | 令牌用途 | 角色 |
| --- | --- | --- |
| `service:pc-admin` | 运维/迁移/Dashboard | `server.admin` |
| `service:knowstack` | 插件 | `server.observer` + 各项目 Scope 的 `scope.contributor` |
| `service:pc-readonly` | 观测/审计 | `server.observer` |

授予通过 Access API（`/v1/access/bindings/create`，请求体含 `subject`、`resource`、`role`、`idempotency_key`，可选 `reason`、`expires_at`）；资源形如 `{type:"scope", scope_id}`、`{type:"server"}`。撤销用 `/v1/access/bindings/revoke`（需 `expected_version`），替换用 `/replace`。审计用 `/v1/access/audit/list`。

### P3 收缩 Provisioning（R2）

1. 新增动作/角色与两条受限路径（见 §5 R2）。
2. `bind_if_absent()` 事务内先查后写 + 409 冲突。
3. 目录允许列表配置与校验；拒绝客户端传入的哈希以外的任何标识。
4. 移除 KnowStack 主体的 `server.admin`，回归 §4 矩阵。

---

## 7. KnowStack 客户端配合改动

### 7.1 请求头

`powercontext-backend.js` 现在只发 `Accept` / `Content-Type`。需要：

- `Authorization: Bearer <token>`（所有主进程发出的请求）。
- 令牌读取失败 → 直接 `POWERCONTEXT_UNAUTHORIZED` 失败关闭，**不回退原生存储**。
- 401 `access_identity_required` → `POWERCONTEXT_UNAUTHORIZED`；403 `access_denied` → `POWERCONTEXT_FORBIDDEN`；503 `access_unavailable` → `POWERCONTEXT_UNAVAILABLE`。三者都不得重试写入。
- 现有 `manifest.json` 的 `net.domains` 无需变化（仍只允许回环地址）。

### 7.2 令牌存储（需产品决策）

| 方案 | 安全性 | 改动 |
| --- | --- | --- |
| 插件设置明文（当前设置存储） | 差（`%APPDATA%` 可读） | 无 |
| DPAPI 加密文件（Windows，当前用户） | 中 | 新增 `.knowstack/` 下文件 → 需扩大 `fs.read` 范围 |
| 宿主密钥存储 API（若 PI 提供） | 好 | 需宿主能力确认 |

推荐：优先宿主密钥存储；否则 DPAPI + 最小 `fs.read` scope，并在 manifest 安全说明中写明。

### 7.3 行为收缩

- `resolveScope()` 在 R1 下改为只解析（无 provisioning）；新增设置项 `autoProvision`（默认关）在 R2 可用。
- 错误提示区分"未授权（要令牌）"与"未绑定（要管理员建 Scope）"，避免用户误以为是插件故障。
- 文档与 UI 文案把"隔离"改为"分区（默认）+ 访问控制（开启 Access 后）"。

---

## 8. 测试矩阵

| # | 场景 | 期望 |
| --- | --- | --- |
| 1 | 无 Authorization 调用 list/list scopes/create | 401 `access_identity_required` |
| 2 | 错误 Bearer | 401 |
| 3 | knowstack 令牌读**自己** Scope | 200，数据正确 |
| 4 | **knowstack 令牌读他人 Scope** | **403 `access_denied`** ← 关闭此前隔离缺口的关键断言 |
| 5 | knowstack 令牌 `GET /v1/scopes` 枚举 | 200 但只含有权 Scope（**待实测**：是否按授权过滤） |
| 6 | knowstack 令牌创建 Scope / 写 binding | 403（R1/R2 下均不得成功） |
| 7 | 管理员令牌创建 + 绑定 | 201/200 |
| 8 | 存量 Artifact（未迁移）PUT | 403；迁移后 200 |
| 9 | R2 同键二次绑定不同 Scope | 409，原绑定不变 |
| 10 | 令牌轮换（MultiBearer 文件替换） | 旧令牌 401，新令牌 200，无需重启 |
| 11 | 撤销 scope.contributor 后写入 | 403，读取视剩余角色 |
| 12 | 关闭 Access（回滚） | 恢复当前行为，无残留拦截 |
| 13 | KnowStack 收到 401/403 | 失败关闭、无重试、UI 明确报错、无原生回退 |
| 14 | 并发 provisioning（R2） | 同目录只产生 1 个 Scope，1 个 binding |

回归要求：上述 1–14 全部落成可重复脚本（真实 Server + 临时目录），并在切换前后各跑一次。

---

## 9. 上线与回滚

| 阶段 | 动作 | 回滚 |
| --- | --- | --- |
| A | P0 计划模式盘点 | 无副作用 |
| B | 开 `enforced`（P1），管理员令牌 | 改回 `ACCESS_MODE=disabled` 并重启 |
| C | 迁移 ownership（apply） | 迁移只增关系；如需撤销用 binding revoke |
| D | P2 多主体 + 给 KnowStack 授权 | 撤 binding / 换回管理员令牌 |
| E | KnowStack 携带令牌、关闭自动初始化 | 客户端回退为无令牌（配合 B 回滚） |
| F | P3 受限 provisioning | 恢复 `server.admin` 临时授权 |

切换窗口内必须停止 KnowStack 的 PowerContext 后端（或切换到 native），避免半迁移状态下写入被 403 计入 `unverified`。

### 验收标准

1. §8 全部 14 项通过，且 #4 在三轮不同目录组合下稳定 403。
2. 未知 Scope ID 仍返回 404（不因鉴权改成 403 而泄漏存在性，**待实测**确认当前语义）。
3. `/health/ready` 的 `access_mode=enforced`、`authentication_provider=ready`。
4. KnowStack 在 401/403 下不写入、不回退、不重试，错误文案可区分原因。
5. 关闭 Access 后一切恢复，无残留 403。

---

## 10. 风险与未决问题

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 存量 Artifact 无 owner | 切换后修改/删除全 403 | 必须先 `access-ownership-migrate --action apply` |
| Scope 创建/绑定需 `server.admin` | 自动化的权限最小化冲突 | R1 先跑通，R2 再收回 |
| `set_binding()` 为 upsert | 外部客户端可改绑 | R2 的 `bind_if_absent()` + 409 |
| 令牌明文存储 | 本机进程可窃取 | DPAPI/宿主密钥存储 |
| 枚举是否按授权过滤未知 | 可能泄漏 Scope 存在性 | §8 #5，需实测并据结果决定是否新增过滤 |
| 审计日志是否含记忆正文 | 隐私 | 切换前抽查 `/v1/access/audit/list` 与访问日志字段 |

---

## 11. 待实测清单（实施前须补齐）

1. `ACCESS_MODE=enforced` 后 `/health/ready` 是否需要凭据。
2. `GET /v1/scopes` 是否按调用者授权过滤 → **已实测：不按 Scope 过滤。** 见 §12.3。
3. 未知 Scope 在 enforced 下返回 404 还是 403 → 仅有 `server.observe` 时未绑定键解析返回 404；无 `server.observe` 时先 403。（见 §12.3）
4. `POST /v1/memory/remember` 创建后是否自动建立 `artifact.owner`（`app.py:4969` 附近为 `owner_write_access(...).establish_artifact_owner(...)`）——**仍待实测**：需在 enforced 实例里先 remember 再 PUT。
5. `POST /v1/atomic-memory/lifecycle` 的领域层授权条件——**仍待实测**："有 contribute 无 owner" 能否 forgotten。
6. Access binding 的 `subject` 命名 → 已用 `service:knowstack` 走通授权与审计（§12.3）。

以上六项建议在隔离的测试部署（独立数据库）上先跑，再动生产库。

---

## 12. 实现状态与实测结论（2026-12-01 更新）

### 12.1 R2 已由后端实现

PowerContext 侧已完成受限 provisioning：新动作 `workspace.provision`、新角色 `workspace.provisioner`（仅 `server` 资源，`server.admin` 同时保留该动作）、目录允许列表 `POWERCONTEXT_SERVER_ACCESS_PROVISIONING_DIRECTORIES`（服务端自行 `abspath`+SHA-256 推导，`ACCESS_MODE=disabled` 时配置即启动失败）、`bind_if_absent()`（事务内先查后写，同键异 Scope → 409 `scope_binding_conflict`），管理员仍走 upsert。§5 的 R2 方案因此**不再需要自行设计**，落地重点转到客户端。

### 12.2 运行态（本机 18473）核验

- `/v1/server-info`：`api_contract_version 1.6`，`package_version 0.1.dev2212+g2cb3acb31`。
- 运行中 OpenAPI 已含 `workspace.provision`、`workspace.provisioner`，`PUT /v1/scope-bindings` 新增 409 响应。
- **但 `/health/ready` 仍为 `access_mode: disabled`、`authentication_provider: disabled`；不带任何凭据读取 Scope 仍返回 200。**

结论：代码已上线，**访问控制尚未启用**，"同机进程用 Scope ID 读取"的缺口在当前运行态依然存在。

### 12.3 隔离实例实测（真实 app + enforced，独立 SQLite）

用生产认证实现 `MultiBearerAuthenticationProvider`（身份文件 + SHA-256 摘要）在隔离实例上跑 29 项断言，**29/29 通过**：

- 认证：无凭据 → 401 `unauthorized`；错误令牌 → 401；有身份无授权 → 403 `forbidden`。
- 受限 provisioning：provisioner 建无引用 Scope、用未列入允许列表的目录、缺少 `powercontext.plugin` 引用、非 `pi-desktop/workspace` 键 → 全部 403；允许目录 → 201 并记录 `powercontext.workspace` 摘要；绑定自己 Scope → 200，重复绑定幂等 200；绑定他人 Scope → 403。
- 改绑：同键换 Scope → 409 `scope_binding_conflict`，且随后解析仍指向原 Scope。
- 解析：仅 provisioner → 403；补授 `server.observer` → 200。
- 越权读写：读他人 Scope → 403；写他人 Scope → 403；跨 Scope 取 Artifact → 403；跨 Scope 检索 → 403。
- `disabled` 模式：无令牌可请求、可建无引用 Scope（新校验不生效，与当前生产一致）。

**发现（未修复，属设计取舍）：** 持有 `server.observe` 的主体调用 `GET /v1/scopes` 会看到**全部** Scope 元数据（标题/摘要），包括未授权的他人 Scope；正文读取仍被 403 拦。由于解析 binding 必须 `server.observe`，KnowStack 主体必然获得该枚举能力。若不可接受，需后端新增更窄的绑定解析动作或对列表做授权过滤。

### 12.4 客户端待办（KnowStack）— 0.9.1 已实现

1. 已实现：所有请求带 `Authorization: Bearer`；令牌仅从 `KNOWSTACK_POWERCONTEXT_TOKEN` 环境变量或宿主注入读取，不落插件设置；401/403 失败关闭、不回退原生、不重试写入。
2. 已实现：创建 Scope 同时带 `powercontext.plugin` 与 `powercontext.workspace`（`sha256(path.resolve(directory))`），并与 binding 键 `external_id` 使用同一摘要；幂等键升级为 `knowstack-project-scope-v2`。
3. 已实现：绑定键固定 `integration=pi-desktop`、`kind=workspace`、`external_id=同一摘要`。
4. 仍待决策：令牌安全存储。当前不落盘（环境变量/宿主注入）；若将来需要持久化，再评估 DPAPI 或宿主密钥存储。

验证见 [0.9.1 验证记录](verification-0.9.1.md)。