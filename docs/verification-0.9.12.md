# KnowStack 0.9.12 验证记录

## 真实缺陷

用户报告：右侧「项目记忆」面板里原本可看的记忆内容详情不见了。

只读诊断（不改插件状态）：

1. 已安装 `~/.pi-desktop/plugins/installed/local.project-memory-api-probe` 为 0.9.11；`renderer/memory-view.html`、`memory-view.mjs` 与 manifest 的 `contributes.views`（`id: memory`, `entry: renderer/memory-view.html`）均完整，宿主日志无视图加载错误。
2. 工作区 `.knowstack/timings.jsonl`：0.9.11 期间面板每 1.5 秒都在成功完成 `memory.context` + `memory.mode`（`session` 作业均 9–473ms 结算），证明面板 webview 存活并持续心跳。
3. 但整段会话**没有任何一次面板发起的 `memory.editor` 读取**（唯一 `read` 来自 `read_memory` 工具，313ms 成功），说明编辑器从未进入读取阶段。
4. 代码确认：`memory-editor.mjs` 的 `load()` 先 `publish({ busy: true })`，随后等待宿主调用；一旦该调用失败（如阻塞期间的 `BRIDGE_TIMEOUT`）或长期不返回，`busy` 不会被后续流程重置，而 `load()` 开头的 `if (stopped || state.busy) return` 会挡掉一切后续尝试。面板因此永久停在「正在读取项目记忆…」或空白，只有人工点「重新读取」或重载插件才能恢复。
5. `view-client.mjs` 原先直接返回 `bridge.invoke(...)`，没有超时；宿主 `invoke` 又没有取消接口，悬挂调用会让面板无限等待。

## 修复

- `view-client.mjs`：面板所有宿主调用加有界等待（默认 60000ms，可用 `timeoutMs` 覆盖）。超时以 `HOST_TIMEOUT` 结束，只让面板回到可重试状态，**不声称底层调用已终止**。
- `memory-editor.mjs`：`load()` 失败且当前没有未保存草稿时，按 1.5s / 3s / 6s 有界自动重试（成功后清零）；`state.dirty` 为真时一律不自动重试，避免覆盖用户修改；`stop()` 清除待执行的重试定时器；上下文真正变化时重置重试预算。
- `memory-view.mjs`：面板启动失败时显示具体错误码（如 `BOOT_FAILED`），不再只有笼统提示。

## 回归覆盖

- `a hung host call times out instead of wedging the panel forever`：`invoke` 永不返回时，`context.ready()` 在超时内以 `HOST_TIMEOUT`（或上下文不可用）结束，而不是永久挂起。
- `a failed panel load retries by itself and restores memory content`：首次加载失败后 `busy` 必须释放，1.5 秒后自动重试成功并恢复条目。
- `automatic retry never overwrites an unsaved draft`：存在未保存草稿时，失败加载不清草稿，且自动重试不会触发覆盖。

## 执行结果

```powershell
$env:TMP = $env:PI_SCRATCH_DIR
$env:TEMP = $env:PI_SCRATCH_DIR
$env:TMPDIR = $env:PI_SCRATCH_DIR
node --test tests/*.test.cjs
node scripts/check-release.cjs
```

- Node 回归：376 项通过，0 失败。
- 发版检查：0.9.12 元数据、文档链接、权限表与受控依赖检查通过。

## 验证边界

以上为自动化模拟验证，不等于真实宿主验收。升级后需正常 reload，并关闭再打开一次「项目记忆」视图（旧 webview 仍是旧代码），确认：

- 面板能显示记忆条目与正文，而不是停在「正在读取项目记忆…」或空白。
- 断网/阻塞恢复后，面板无需人工点击即可自动恢复内容。
- 若有未保存草稿，自动重试不会覆盖草稿。

宿主 `bridge.invoke` 仍没有取消能力；本版只是不再让一次悬挂调用把面板永久锁死。
