# 0.9.19 验证说明

## 改动范围

0.9.18 把记忆改为项目内 `.knowstack/memory.json` 后，用户反馈右侧「项目记忆」面板不再显示记忆条目。本轮只修复文件后端在两种宿主错误下的分支判断与错误码，不改存储格式、不改视图结构、不改权限范围：

- `json-file-backend.js`：`load()` 识别宿主错误对象的 `code`。宿主把「文件不存在」报成 `NOT_FOUND`（消息形如 `path not found: …`、`File not found: …`），旧代码只匹配 `ENOENT|no such file|not exist` 文本，导致「该项目还没有 memory.json」被当作 `JSON_FILE_READ_FAILED`。现在 `NOT_FOUND` / `ENOENT` 一并按空记忆开始。
- `json-file-backend.js`：越界与权限类错误（`INVALID_ARGUMENT`、`PERMISSION_DENIED`、`UNSUPPORTED`，或消息含 `escapes the plugin's root` / `does not support remote`）改返回专用错误码 `JSON_FILE_OUTSIDE_WORKSPACE`，不再被笼统归入 `JSON_FILE_READ_FAILED`；该分支不写入任何文件。
- `renderer/memory-editor.mjs`：为 `JSON_FILE_OUTSIDE_WORKSPACE`、`JSON_FILE_READ_FAILED`、`JSON_FILE_INVALID`、`JSON_FILE_UNAVAILABLE` 补齐可执行的中文错误文案（提示把该项目切为当前工作区后重开面板），不再是 `HOST_CALL_FAILED` 泛化提示。
- `tests/json-file-backend.test.cjs`：新增两条回归。

## 根因边界

宿主插件文件门面（`app.asar` 内 `out/main`）对**非工具调用**（侧栏视图、卡片）用 `pi.workspace.get().path` 作为文件根，只有工具调用才按会话项目解析（`inFlightTool(...).sessionId → getWorkspacePathForSession`）。因此当面板所属会话的项目不是当前工作区时，`fs.read` 会被安全边界拒绝：先是 `NOT_FOUND`（`memory.json` 尚不存在），文件生成后变成 `INVALID_ARGUMENT`（`path escapes the plugin's root`）。本轮修复让这两种情况都可解释：缺失文件按空记忆，越界明确告知原因。

项目侧复现证据（只读）：`~/.pi-desktop/logs/app/plugin.log` 中 `local.project-memory-api-probe` 自 0.9.18 安装时刻起持续产生失败的 `fs.read` 审计（`NOT_FOUND` 37 次、`INVALID_ARGUMENT` 18 次），而同一插件的 `fs.readText`（诊断日志与读回校验）全部成功；把已安装副本放进隔离环境、用真实 `memory.json` 拷贝调用 `memory.context` / `memory.mode` / `memory.editor` 时返回 `backend: json-file`、`status: read`、16 条记忆，说明视图与数据链本身正常。

## 自动化验证

- `node --test tests/*.test.cjs`：386 项通过、0 失败。
- 新增用例：宿主 `NOT_FOUND`（两种消息形态）视为文件尚不存在并按空记忆返回；越界 `INVALID_ARGUMENT` 与 `PERMISSION_DENIED` 返回 `JSON_FILE_OUTSIDE_WORKSPACE` 且 `writeText` 调用次数为 0。
- `node scripts/check-release.cjs`：版本、README 权限表、文档链接与受控文件范围一致。

## 未验证与已知边界

- 自动化与隔离复现均不等于真实宿主安装验收。安装 0.9.19 并 reload 后，需关闭再打开「项目记忆」视图，确认条目显示；若面板所属会话的项目仍不是当前工作区，应看到 `JSON_FILE_OUTSIDE_WORKSPACE` 的可读提示而不是空白。
- 本轮没有改变「非工具调用的文件根取当前工作区」这一宿主行为，插件无法为其他工作区项目取得读取授权；这是既有安全边界，不是本版可修的部分。
- 面板整片空白与显示错误提示属于不同分支；仅有截图无法区分时，应结合 `plugin.log` 中该插件的 `fs.read` 审计结果判断。
