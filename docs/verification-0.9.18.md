# 0.9.18 验证说明

## 改动范围

本版按用户要求把项目记忆的存储改为「一个项目一个 JSON 文件」，并移除 PowerContext 后端与宿主数据库依赖：

- 新增 `json-file-backend.js`：读写 `<项目目录>/.knowstack/memory.json`，接口与原有后端一致（`read` / `append` / `mutate` / `replace` / `resolveScope` / `health`）。
- `memory-service.js`：新增 `json-file` 后端选择，生产入口通过 `forceBackend: 'json-file'` 固定使用该后端；`basisKey`、读取结果的后端名、写入分派都支持新后端。
- `main.js`：改用 `pi.session.getActive()` 解析当前会话项目（不再经 Renderer/宿主 IPC），并移除 PowerContext 与目录身份文件的加载。
- `manifest.json`：移除 `net.fetch`、`net.domains`、`.knowstack/service-ids.json` 文件范围，`storageBackend` 默认改为 `json-file`。
- `renderer/settings-ui.mjs`：移除后端下拉、Local Server 输入、原生调度输入与同步按钮，改为显示存储位置说明。

## 安全与一致性边界

- 写入按文件串行执行，并与调用方读取时的修订号（`stamp`）比对；修订号不一致时返回 `JSON_FILE_CONFLICT`，绝不覆盖另一个窗口的修改。
- 写入后立即回读并逐条核对；回读失败按 `unverified` 处理，并阻止该文件后续写入，直到人工核对。
- 文件不存在时按空记忆开始；文件损坏、缺字段或 ID 重复时失败关闭（`JSON_FILE_INVALID`），不静默当作空记忆。
- 缺少文件授权时返回 `JSON_FILE_UNAVAILABLE`。
- 会话身份必须与工具调用方一致，远程项目与会话不匹配都失败关闭。
- 追加与替换都受 2000 条上限约束，超限返回 `MEMORY_CAPACITY_EXCEEDED`。

## 自动化验证

- `node --test tests/*.test.cjs`：全部 23 个测试文件通过（含新增 `tests/json-file-backend.test.cjs` 9 项）。
- 新增用例覆盖：文件只落在当前项目目录、读回内容一致、同标题不重复新增、跨窗口修订冲突拒绝写入、损坏 JSON 失败关闭、缺少授权失败关闭、更新/删除只作用于指定 ID、不同项目互不影响、真实文件系统冒烟。
- `node scripts/check-release.cjs`：版本、README 权限表、受控文件范围与打包清单一致。

## 未验证与已知边界

- `pi.fs.writeText` 是否创建 `.knowstack` 目录取决于宿主实现；本项目目录已存在 `.knowstack`，其他项目首次写入若宿主不创建目录会返回 `JSON_FILE_WRITE_FAILED`，需在宿主侧确认。
- 本版不提供自动迁移命令。本次已手工把宿主 `kv` 表里 `projectGroupMemory` / `projectGroups` 的旧数据追加到各项目目录的 `.knowstack/memory.json`：56 个项目中 20 个有记忆，共 211 条，按 20 个项目文件写入；写入前按「标题 + 正文」与 ID 双重去重，采用同目录临时文件 + rename 原子落地，重复执行幂等（第二次 appended=0）。
- 自动化测试通过不等于真实宿主安装验收；安装新包后仍需重载插件、确认设置页显示 `0.9.18`，并在面板与 Agent 工具中确认读写生效。
- 会话解析修正：`main.js` 的 `getSession` 不再只认 `pi.session.getActive()` 的返回值。工具调用携带的是调用方 `sessionId`，而 `getActive()` 反映界面当前选中会话；用户切到其他对话时二者不一致，旧实现会直接 `SESSION_UNAVAILABLE`。现在缓存已确认过的会话快照（并订阅 `session:activated`），未确认过的会话仍失败关闭。已用 `node --test tests/*.test.cjs`（23 个文件全通过）与 `node scripts/check-release.cjs` 回归。
