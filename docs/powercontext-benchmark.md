# PowerContext 借鉴分析与优化对比方案

> **分析对象**：`oceanbase/powercontext`，commit `80c52f7bb60d01fa916e0cec7d567a5c6148db9b`（2026-11-23，Apache-2.0）。
> **对比对象**：知栈 · KnowStack `0.6.3`（插件 ID `local.project-memory-api-probe`，本仓库当前源码）。
> **基线状态**：`node --test tests/*.test.cjs` → **202 通过 / 0 失败**；`git status` 干净。本轮**未修改任何源码**，仅产出本方案。

---

## 0. 结论先行

PowerContext 是一个「Server + Scope + Artifact + 多宿主插件」的完整上下文/记忆系统，体量和依赖远大于 KnowStack；**它的架构不能搬，能搬的是它把「不可信输入、失败必降级、结果必须可验证」做成工程机制的十几个具体手法**。

与本项目最可比的是 `integrations/pi/plugins/powercontext/`（原生 Pi 包，同样只做宿主侧插件、不拥有模型执行）。

按「收益 / 风险 / 与现有需求的冲突」排序，建议：

| 优先级 | 事项 | 一句话理由 |
| --- | --- | --- |
| **P0-1** | 统一三条写入路径的条目校验（24/300 + 凭据扫描） | 现已存在真实的校验缺口：手动侧栏可存入超长条目和密钥 |
| **P0-2** | 写入前对全部字符串字段做密钥预检 | 现在只扫 `content`，不扫 `title`，且正则覆盖面窄 |
| **P1-1** | 结构化、内容无关的诊断（cooldown + 有界缓冲） | 现在生产代码零日志，失败只能靠工具卡文案，无法复盘 |
| **P1-2** | 「指引引用的工具必须已注册」的自检测试 | 现在靠固定 pattern 断言，新增工具时容易漏 |
| **P2-1** | 回合结束信号触发自查（非自动写入） | 现在收尾完全依赖提示词，README 已自认不能保证执行 |
| **P2-2** | 收尾 checkpoint 的有界预算模式 | 依赖 P2-1 先落地 |

**明确不建议搬**：上下文召回 + 字节预算、Scope/工作区绑定、Atomic Memory 类型学、`pc_*` 工具家族、传输安全面。理由见 [第 4 节](#4-明确不适用的项及理由)。

---

## 1. 先划清可迁移的边界

| | KnowStack（当前项目） | PowerContext |
| --- | --- | --- |
| 存储 | **宿主原生项目记忆**（单一存储） | 自建 Server（SQLite/MySQL/OceanBase）+ Scope |
| 网络 | **无任何网络出口**，无 `net.fetch` | 核心就是 HTTP 客户端 + 认证 + 传输策略 |
| 记忆形态 | 扁平 `{id, title, content}`，整表保存 | Atomic Memory（decision/constraint/current-state/…）+ revision + ETag + lifecycle |
| 宿主关系 | 宿主可信 `sessionId`/`turnId` 决定归属 | 工作区路径哈希作为**外部绑定键** |
| 规模 | 5 个 Agent 工具、4 个权限、约 20 个源文件 | 12 个宿主集成、数十个 `pc_*` 工具、Rust Gateway、Helm、可观测栈 |
| 治理方式 | 需求稿 R01–R14 + 提示词指引 + 串行队列 + 回读 | 显式确认闸门 + 预算边界 + 评测门禁 + 生成代码溯源 |

**结论**：可迁移的是**机制层**（校验、确认、降级、可观测、可测试性），不是**架构层**。任何引入第二套存储、网络出口或重复全量注入的"借鉴"都会直接违反 KnowStack 的 R01/R02 与 [README 的既定边界](/E:/code/ai-platform-amd64/KnowStack/README.md:111)。

---

## 2. 逐维对比

| 维度 | KnowStack 现状（位置） | PowerContext 做法（位置） | 判断 |
| --- | --- | --- | --- |
| 条目长度/结构校验 | `remember` 与 `update` 校验 24/300；**手动编辑器不校验** | 全工具统一 typebox schema，`minLength/maxLength/pattern` 在注册期即约束 | **借鉴（P0-1）** |
| 密钥识别 | 2 处手写正则，只扫 `content` | `prompt-privacy.ts` 单一来源 + 跨宿主共享夹具 `tests/fixtures/automatic_prompt_privacy.json` | **借鉴（P0-2）** |
| 写入确认 | `autoSave` 开→直存；关→工具卡人工确认 | `confirmDurableWrite`：无交互 UI 时返回 `confirmation_required` **拒绝写入** | **部分借鉴**（KnowStack 侧栏即 UI，但"无 UI 时拒绝"的判据可以补） |
| 错误码与恢复建议 | 错误码齐全（`STALE_BASIS`/`PREVIOUS_WRITE_UNVERIFIED`…），但无 `recovery` 字段 | `toToolResult` 统一 `{ok, code, message, recovery?, status, request_id}` | **借鉴（低优先）** |
| 超时后的未知结果 | `BRIDGE_TIMEOUT` → `unverified` + 阻断后续写入 | 生成类超时返回 `unknown_write_outcome` 并提示"先查候选再重试" | 已有等价机制，**不搬** |
| 失败可观测性 | 生产代码**零日志**（仅旧诊断代码有 `console.warn`） | `diagnostics.ts`：内容无关 JSONL + 60s cooldown + off/stderr/文件三态 sink | **借鉴（P1-1）** |
| 生命周期覆盖 | 仅 `before_agent_start` 注入指引；收尾靠提示词 | `before_agent_start`/`agent_end`/`session_before_compact`/`session_before_switch`/`session_shutdown` | **借鉴（P2-1，需实机验证）** |
| 收尾预算控制 | 无（没有待落盘 journal） | `flush.ts`：1s 边界预算 + `flushMaxCalls`(1–16) + cursor 确认 | **借鉴（P2-2，低价值）** |
| 外部响应校验 | 原生 IPC 结果逐个字段强校验（很严格） | `validatePreparedContext`：字段集合/字节数/上限逐一校验 | **KnowStack 更严，不搬** |
| 指引可测试性 | 固定 pattern 断言 | 扫描指引+工具描述里的所有 `pc_*` 令牌，断言已在注册集合内 | **借鉴（P1-2）** |
| 配置即校验 | `project-settings.js` 序列化校验较完整 | `config.ts`：`envInteger` 上下限 + 跨字段约束 + 布尔白名单 | KnowStack 无环境变量入口，**不适用** |
| 工程纪律 | 无生成代码溯源；`pathKey`/`normalizePath`、`norm`/`normalizeText`、`copy` 各有一份重复实现 | `AGENTS.md` 明确"共享契约的 helper 必须共用"，生成副本带 `// Generated from …` 标记 + `make check` 拒陈旧副本 | **借鉴（顺手做，见 P0-1 附注）** |

---

## 3. 建议整合的项

### P0-1　统一三条写入路径的条目校验

**现状（已验证）**

KnowStack 有三条能改变原生记忆的路径，校验强度不一致：

| 路径 | 入口 | 长度校验 | 密钥扫描 |
| --- | --- | --- | --- |
| Agent `remember` | [memory-service.js](/E:/code/ai-platform-amd64/KnowStack/memory-service.js:18) `validateItems` | title ≤24、content ≤300、title 禁 `\r\n` | 有（仅 content） |
| Agent `update_memory` | [native-memory.mjs](/E:/code/ai-platform-amd64/KnowStack/renderer/native-memory.mjs:104) | title ≤24、content ≤300 | 有（仅 content） |
| **手动侧栏保存** | [memory-editor.mjs](/E:/code/ai-platform-amd64/KnowStack/renderer/memory-editor.mjs:104) → [native-memory.mjs](/E:/code/ai-platform-amd64/KnowStack/renderer/native-memory.mjs:94) `replace` | **无**（只查类型/非空/ID 唯一） | **无** |

两个可直接观察的后果：

1. 手动存入 `content` 超过 300 字的条目后，`update_memory` 永远拒绝修改它（该路径强制 ≤300），用户只能再手动编辑——修正路径被自己的校验堵死。
2. 粘贴进侧栏的密钥会被写入原生记忆，而同一段文本走 Agent `remember` 会被拒绝。`tests/*.test.cjs` 中没有任何用例覆盖编辑器保存路径的 24/300 限制。

> 旁证：手动新增的条目 ID 形如 `knowstack-manual-<uuid>`（[memory-editor.mjs](/E:/code/ai-platform-amd64/KnowStack/renderer/memory-editor.mjs:195)），与 Agent 路径的 `knowstack-[0-9a-f]{32}` 不同——两条路径早已分叉，不是新问题，但解释了为什么会漂移。

**借鉴点**：PowerContext 所有工具参数都由同一份 typebox schema 约束（`src/tools.ts`），长度、pattern、必填在注册期就统一，不存在"某个入口漏校验"。

**具体改点**

1. 在 `renderer/memory-editor.mjs` 的 `save` 校验块（第 104 行起）补上：`title.trim().length ≤ 24`、`content.trim().length ≤ 300`、`title` 禁 `\r\n`，与 `update` 路径完全一致。
2. 新增 `renderer/entry-guard.mjs`，导出 `checkEntry(entry)` 与 `containsCredential(text)`；`native-memory.mjs` 的 `replace` 分支改为先过 `checkEntry` 再 `snapshot()`。
3. **主进程侧与 Renderer 侧是 CJS/ESM 两套模块系统，无法直接 import**。采用 PowerContext 的解法：单一来源 + 生成副本 + 漂移测试——凭据正则文本放一份，另一份由测试断言两者字面相等（`tests/` 新增一条 `assert.equal(mainSidePattern.source, rendererSidePattern.source)`）。这比"两边各写一遍"可维护。
4. 顺手收敛重复 helper：`copy`（[memory-service.js](/E:/code/ai-platform-amd64/KnowStack/memory-service.js:5) 与 [outdated-reports.js](/E:/code/ai-platform-amd64/KnowStack/outdated-reports.js:4)）、`pathKey`（[project-settings.js](/E:/code/ai-platform-amd64/KnowStack/project-settings.js:3)）与 `normalizePath`（[native-memory.mjs](/E:/code/ai-platform-amd64/KnowStack/renderer/native-memory.mjs:3)）实现完全相同、命名不同；`norm` 与 `normalizeText` 同理。至少统一命名并互相引用，避免下一个人改一份漏一份。

**风险**：低。只收紧手动路径，不改 Agent 行为；可能让极少数"用户就是想存一条长笔记"的场景被拒——但原生记忆的设计目标就是 6–16 字标题 + 1–3 句正文，收紧即回归需求。

**验证**：新增用例覆盖「编辑器保存 title 25 字被拒」「content 301 字被拒」「title/content 含 `sk-…` 与 `Bearer …` 被拒」；跑 `node --test tests/*.test.cjs` 与 `node tests/memory-input-cdp.cjs`、`node tests/docked-cdp.cjs`。

---

### P0-2　写入前对全部字符串字段做密钥预检

**现状**：[memory-service.js](/E:/code/ai-platform-amd64/KnowStack/memory-service.js:18) 的正则只覆盖 PEM 私钥、`sk-[a-zA-Z0-9]{20,}`、`api_key/password/token: <12位以上>`，且**只作用于 `content`**。`title` 不扫；`update` 的 `title/content` 也不扫（只做长度）。

**借鉴点**：PowerContext `src/prompt-privacy.ts` 的 `SECRET_PATTERNS` + `containsSecret()`：

- 覆盖 `bearer <tok>`、`sk-`、`sk_live_/sk_test_`、`github_pat_`、`ghp_/gho_/ghu_/ghs_/ghr_`、`xox[baprs]-`；
- 键名支持任意前缀（`OPENAI_API_KEY`、`X-Api-Key`、`--password`、`dbPassword`），同时**排除** `max_tokens`、`password_min_length`、`pad_token` 这类配置词；
- 区分"布尔/占位符是配置"与"真实赋值是凭据"；
- `invoke.ts` 的 `hasSecret()` 对 payload **递归**遍历所有字符串字段，命中即 `SecretRejectedError` 拒绝发送。

**具体改点**

1. 把 P0-1 的 `containsCredential` 扩展到 `validateItems`（title + content）与 `mutationItems`（update 的 title/content、delete/report 的 reason/evidence——后者在 [outdated-reports.js](/E:/code/ai-platform-amd64/KnowStack/outdated-reports.js:17) 已有一份，一并统一）。
2. 只做**拒绝**，不做 `scrubSecrets` 那样的替换——KnowStack 的记忆是用户要长期复用的结论，静默替换会改变语义，与 R06"不能为了缩短内容丢掉决定结论是否成立的条件"冲突。

**风险**：低。误报最多让某条记忆存不进去，用户可改写措辞；不影响已有数据。

**验证**：新增 `tests/` 用例：`remember` 的 title 含 `Bearer abc123…` 被拒；`update_memory` 的 evidence 含 `ghp_…` 被拒；正文含 `max_tokens=4096`、`password_min_length=8` **不**被误拒。

---

### P1-1　结构化、内容无关的诊断

**现状**：生产代码路径（`main.js`、`memory-service.js`、`renderer/*.mjs`）**没有任何日志或诊断输出**；`console.warn` 只出现在未被 manifest 加载的旧诊断代码里。失败信息只能通过工具卡文案和内联错误文本看到，用户遇到一次无法复现的 `HOST_CALL_FAILED` 时，双方都没有证据。

**借鉴点**：PowerContext `src/diagnostics.ts`：

- `failureEvent()` 把异常归类为稳定词表（`authentication_failed` / `version_mismatch` / `server_unavailable` + `recovery` / `invalid_response`），并对自动路径上的 4xx 域状态做抑制，避免噪音；
- `createDiagnosticEmitter()` 以 `(event, outcome, host, lifecycle_event, scope_correlation)` 为键做 **60 秒冷却**，同类失败不重复刷；
- sink 三态：`off` / `stderr` / 绝对路径（`~/` 展开）；**只接受无歧义的绝对路径**，拼错值（如 `STDER`）保持静默而不是在 cwd 建出一个野文件；
- 硬约束：**绝不写入请求体、提示词、模型输出、向量、凭据、socket 路径**。

**落地差异（必须注意）**：PowerContext 从 `process.env` 读 `POWERCONTEXT_PI_DIAGNOSTICS`，但 PI-Desktop 插件的 `main.js` 运行在独立进程、**无权访问宿主环境变量**。所以不能照搬 env 方案。建议分两步：

1. **不新增权限的版本**（推荐先做）：新增 `diagnostics.js`（主进程）与 `renderer/diagnostics.mjs`，内存中保留有界环形缓冲（如 50 条，含时间戳、事件、结果、错误码、会话/项目相关性哈希，**不含记忆正文**）；在 [memory-service.js](/E:/code/ai-platform-amd64/KnowStack/memory-service.js:96) 的 `rpc` 超时分支、[native-memory.mjs](/E:/code/ai-platform-amd64/KnowStack/renderer/native-memory.mjs:127) 的 `catch`、[knowstack.mjs](/E:/code/ai-platform-amd64/KnowStack/renderer/knowstack.mjs:140) 的 poll `catch` 调用。展示复用现有工具卡错误行与侧栏，**不新增权限、不改 manifest**。
2. **可选增强**：若用户希望落盘，需要显式申请 `fs.write` 并在 manifest 声明 scope——这会触发重新加载与授权，KnowStack 的 README 已明确警告扩权必须正常 reload。作为可选项，由用户决定，不默认开启。

**风险**：低。缓冲只存内容无关的元数据；默认不影响任何行为。唯一要小心的是**不要把记忆标题/正文写进诊断**。

**验证**：新增用例：连续 10 次同类失败只产生 1 条诊断；缓冲上限被截断；诊断记录中不含任何条目标题或正文子串。

---

### P1-2　「指引引用的工具必须已注册」自检测试

**现状**：[knowstack-extension.js](/E:/code/ai-platform-amd64/KnowStack/knowstack-extension.js:4) 的 `GUIDANCE` 与 `manifest.json` 里 5 个工具的 `description` 各自维护工具名。[tests/turn-guidance.test.cjs](/E:/code/ai-platform-amd64/KnowStack/tests/turn-guidance.test.cjs:7) 断言了一批固定 pattern，但**没有"反向校验"**：如果将来给 GUIDANCE 加一句提到某个工具名，而该工具未注册（或改了名前缀），测试不会失败。

**借鉴点**：PowerContext `tests/guidance.spec.ts` 的做法——

```ts
for (const name of (GUIDANCE + tools.map(t => t.description).join('\n')).match(/\bpc_[a-z_]+\b/g) ?? []) {
  expect(names.has(name), `unavailable tool referenced in Pi guidance: ${name}`).toBe(true)
}
```

即：**把模型可见的指引和工具描述里出现的所有工具令牌抽出来，断言都在已注册集合内**。其指引文本也明确要求模型"选操作前先确认该工具名在当前工具目录中存在，不存在就停止并明说不可用"，而不是猜一个别名。

**具体改点**：新增 `tests/guidance-drift.test.cjs`：

1. 正则 `plugin_local_project_memory_api_probe_[a-z_]+` 扫描 `GUIDANCE` + `manifest.contributes.agentTools[*].description`；
2. 断言每个令牌 ∈ 已注册工具名集合（由 `manifest.id` 推导前缀，与 [knowstack-extension.js](/E:/code/ai-platform-amd64/KnowStack/knowstack-extension.js:3) 的推导逻辑一致）；
3. **加强为双向**：反向断言每个已注册工具至少在 GUIDANCE 或自身 description 中被提及一次，防止新增工具静悄悄地没有指引。

**风险**：低。纯测试。注意双向断言可能对"内部用但不该让模型主动调"的工具误报，需要留一个显式豁免名单。

**验证**：`node --test tests/*.test.cjs`；人为在 GUIDANCE 里加一个假工具名确认测试失败。

---

### P2-1　回合结束信号触发自查（**不是**自动写入）

**现状**：收尾完全依赖提示词驱动。[README](/E:/code/ai-platform-amd64/KnowStack/README.md:111) 明确承认这一点：

> 每轮开场检查和收尾提炼由任务 Agent 执行扩展提示词，不是宿主强制生命周期读写；不能承诺模型绝不漏调用、一定有新知识或所有同义改写都能识别。

Renderer 侧只订阅了 `session:activated`（[view-client.mjs](/E:/code/ai-platform-amd64/KnowStack/renderer/view-client.mjs:90)）+ 1.5s 轮询 + `sessionsChanged`，用于项目列表同步，不涉及记忆收尾。

**借鉴点**：PowerContext 在 `extensions/powercontext.ts` 注册了 5 个生命周期钩子，其中 `agent_end`、`session_before_compact`、`session_before_switch`、`session_shutdown` 都触发同一个 `flushPending(...)`，且每个边界有独立预算。它解决的是"待落盘 journal 别丢"。

**KnowStack 版本（关键差异）**：KnowStack **没有**待落盘的 journal，也不应该有——记忆内容必须由模型提炼（R09：没有值得保存的新结论就不凑条目）。所以**不能**照搬成"插件在回合结束时自动保存"。正确的借鉴是：

> 在回合结束信号到来时，做一次**轻量自查**：若本轮存在仍处于 `awaiting_review` 且未过期的候选，或本轮从未调用过 `read_memory`，则在工具卡/侧栏给一条内容无关的提示，提醒用户或模型补做；**不代替模型决定保存什么**。

宿主插件契约记录了 `session:turnEnded` 事件携带 `{ sessionId, turnId, reason }`、每个宿主回合结算一次、不重放——这正是需要的信号。

**风险**：**中，且必须先验证**。以下均未核实：该事件在插件主进程是否可用（还是仅 Renderer 桥）、是否需要额外权限、多个窗口/插件进程是否都能收到、以及它与本插件现有 300ms 轮询是否会叠加成重复提示。**在实机验证通过前不要实现**。

**验证**：先做最小探针——只在事件触发时写一条 P1-1 的诊断记录，reload 后正常聊几轮，确认事件确实到达且不重复；再决定是否做提示逻辑。

---

### P2-2　收尾 checkpoint 的有界预算模式

**现状**：人工候选的 15 分钟过期已在 [memory-service.js](/E:/code/ai-platform-amd64/KnowStack/memory-service.js:85) 的 `sweep()` 中实现，但用户看不到"这条候选即将过期"。

**借鉴点**：`src/flush.ts` 的 `CLOSING_BUDGET_MS = 1000`、`flushMaxCalls`（默认 4，范围 1–16，队列等待/所有待处理 Scope/重试共用同一份预算）、cursor 确认（`current_cursor >= position` 才认账）、`remaining_work` 再消耗一次有界调用、失败或取消都保留待处理位置、`settleWithinBoundary` 在超额时返回安全值而不是挂起。

**判断**：价值有限。KnowStack 没有 journal，这个模式大部分用不上。唯一可搬的是**"预算耗尽时返回安全值 + 内容无关的 `deadline_exceeded` 诊断"**，用于 P2-1 的自查提示本身（避免提示逻辑卡住回合）。列为低优先，P2-1 落地后再评估。

---

## 4. 明确不适用的项及理由

| PowerContext 机制 | 为什么不搬 |
| --- | --- |
| `POST /v1/context/prepare` 召回 + `maxBytes`(512–32768) 字节预算 + `boundedRecallQuery` | 需要 Server 与网络出口；KnowStack 无 `net.fetch` 权限，且需求稿明确"沿用宿主提供的原生记忆上下文，不再重复全量注入"。照搬会同时违反 R01 和既定边界 |
| `scope.ts`：工作区路径 SHA-256 作为外部绑定键 | **KnowStack 的做法更严格**：归属来自宿主可信 `sessionId`，再由固定 IPC 核验唯一项目组，不受 cwd 影响、不认任意路径。不要反向简化 |
| Atomic Memory 类型学（decision / constraint / current-state / task-outcome / next-step / agent-note）、revision、ETag、lifecycle(active/forgotten/merged/retired) | 需要改原生记忆 schema，会触发 `UNSTRUCTURED_MEMORY` / `NONCANONICAL_MEMORY` 拒绝路径，且依赖宿主支持。最近的本地近似是 `skipped.reason === 'existing_topic'` |
| `pc_*` 工具家族（handoff / experience / skill / candidate review / topic memory / external skill） | 每一类背后都是 Server 能力。引入会重建那套复杂度，并把 KnowStack 的边界从"5 个记忆工具"扩成一个新系统 |
| 传输安全（`normalizeServerUrl`、`redirect: 'manual'`、有限响应体、凭据不进 URL、证书校验） | KnowStack 没有网络出口，无对应攻击面。其中"有限响应体 + 拒绝重定向"的思路留给将来若新增任何网络能力时再用 |
| "检查不等于授权"、"空检索是正常结果"、"确认成功才说已保存" | KnowStack 的 R09/R10 + 回读回执已经覆盖，重复实现是浪费 |
| `config.ts` 的环境变量解析（上下限、跨字段约束、布尔白名单） | 插件主进程无权访问宿主环境变量，没有对应入口 |

---

## 5. 附带发现（来自宿主插件契约，非 PowerContext）

- **`planSafeActions`**：宿主在 Plan/Goal 模式下默认隐藏并拒绝 Agent 工具，只有通过运行时注册的 `planSafeActions` 显式 opt-in 的只读 `action` 才会放行。KnowStack 的 [main.js](/E:/code/ai-platform-amd64/KnowStack/main.js:16) 没有传这个字段，因此 Plan/Goal 模式下 5 个工具都会不可用——包括只读的 `read_memory`。可考虑给 `read_memory` opt-in，写工具保持拒绝。**需实机验证**，且这属于宿主契约而非 PowerContext，如不需要可直接忽略。

---

## 6. 验证计划与基线

**本轮已执行的验证**

```bash
node --test tests/*.test.cjs   # → 202 pass / 0 fail
git status --short             # → 干净（未修改任何源码）
```

**每个改动项执行后必须重跑**

```bash
node --check main.js
node --check memory-service.js
node --check outdated-reports.js
node --check project-settings.js
node --check renderer/native-memory.mjs
node --check renderer/memory-editor.mjs
node --check renderer/knowstack.mjs
node --test tests/*.test.cjs
node tests/memory-input-cdp.cjs
node tests/outdated-cdp.cjs
node tests/settings-cdp.cjs
node tests/docked-cdp.cjs
node tests/switching-cdp.cjs
node tests/theme-cdp.cjs
```

> CDP 脚本需要本机 Chrome（可用 `CHROME_PATH` 指定），且需先把 `TMP`/`TEMP`/`TMPDIR`/`PI_SCRATCH_DIR` 指到会话 scratch、`KNOWSTACK_SCREENSHOT_DIR` 指定截图位置。这些脚本只操作模拟数据。

**新增测试要求**

| 改动 | 必须新增的用例 |
| --- | --- |
| P0-1 | 编辑器保存 title 25 字 / content 301 字 / title 含 `\r\n` 被拒；超长条目存不进去也改不了 |
| P0-2 | title 与 evidence 含密钥被拒；`max_tokens`、`password_min_length`、`pad_token` 不误拒 |
| P1-1 | 同类失败 60s 内只记 1 条；缓冲上限截断；诊断内容不含条目标题/正文 |
| P1-2 | 指引中出现未注册工具名 → 测试失败；新增工具无指引 → 测试失败 |
| P2-1 | 事件重复触发不产生重复提示；无候选时不提示 |

**明确不做**：本轮未运行 `PluginCheck` / `PluginPack`——没有源码改动，不存在待打包产物。若后续真的实施改动并准备发版，再用这两个工具，且不要手工压缩安装包。

---

## 7. 边界与未验证项

1. **PowerContext 侧**：只做了浅克隆（`--depth 1`）的静态阅读，未运行其任何测试或服务。所有引用均为该 commit 的源码与文档，不代表其最新状态。
2. **P2-1 全部未验证**：`session:turnEnded` 在本插件进程的可用性、权限要求、多窗口行为均未核实，实现前必须先做实机探针。
3. **P1-1 的落盘形态未验证**：`fs.write` 权限申请后的宿主授权流程需要 reload 才能确认，按 KnowStack 既有边界，不应默认开启。
4. **原生整表保存的非原子性未变**：本方案不触及这一底层限制（[需求稿第 140 行](/E:/code/ai-platform-amd64/KnowStack/KnowStack-requirements.md:140)）。P0/P1 的各项都只在写入前加强校验与可观测性，不改变"读—改—整表存—回读"的既有模型。
5. **未做真实宿主端到端验收**：KnowStack 自身的 README 已记录"真实 Renderer、工具目录、人工确认卡和新版原生写入仍需实机验证"。本方案的所有改动同样遵循这一边界——单元测试与模拟 DOM 通过不等于宿主验收通过。
