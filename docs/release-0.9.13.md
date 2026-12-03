# KnowStack 0.9.13 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.13.piplug`
- 文件数：113
- 字节数：2,839,813
- SHA-256：`9c1d3a5209427f3592729a4dc21907cfb89a380ef4bd4f330bf789ef41082760`
- 校验文件：`dist/local.project-memory-api-probe-0.9.13.piplug.sha256`
- 旧 0.9.12 包保留。
- 修复（紧急）：0.9.12 的失败回报块在写入作业抛错时 `return` 跳过 `finally`，`activeJobs` 不递减、`schedule(0)` 不执行，渲染器领取循环停摆；此后 `mode`/`read` 无人领取，30 秒后排超时，表现为「未保存 / RENDERER_JOB_FAILED」与「无法读取项目开关」。本版执行与回报分离、名额释放固定在 `finally`，失败回执保留真实错误码，并给渲染器读取并发加 `READ_LIMIT = 4` 硬上限。
- 构建：`check-release --list` → 干净暂存（113 项逐文件 SHA-256 比对）→ `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 113 项未压缩、逐文件哈希一致、无禁止目录 → 复制到 `dist` 并生成 `.sha256`。
- 验证：378/378 Node 回归通过，`check-release` 与 `git diff --check HEAD` 通过。
- 验证记录：[0.9.13 验证说明](verification-0.9.13.md)。

## 安装边界

升级后需正常 reload，并**关闭再打开一次「项目记忆」视图**（旧 webview 仍运行旧代码）。本包为自动化模拟与本地端到端核验，尚未执行真实宿主安装验收。
