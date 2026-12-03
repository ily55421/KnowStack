# KnowStack 0.9.15 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.15.piplug`
- 文件数：115
- 字节数：2,848,113
- SHA-256：`33a729e7163bce8dff415ecbdf2175e04cf2f9525faa95f79675c15a0dbb2a21`
- 校验文件：`dist/local.project-memory-api-probe-0.9.15.piplug.sha256`
- 旧 0.9.14 及更早包保留。
- 修复：主服务 `next()` 在标记作业已领取后仍等待 `backendInfo()` / `settings()`，一旦等待挂起会停止整个 Renderer 领取循环，导致多个项目读写全部 30 秒超时。本版将领取改为纯同步检查，权限与开关校验后移到 `authorize`，并传回具体错误码。
- 构建：`check-release --list` → 干净暂存（115 项逐文件 SHA-256 比对）→ `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 115 项未压缩、逐文件哈希一致、无禁止目录 → 复制到 `dist` 并生成 `.sha256`。
- 验证：379/379 Node 回归通过，`check-release` 与 `git diff --check HEAD` 通过。
- 验证记录：[0.9.15 验证说明](verification-0.9.15.md)。

## 安装边界

升级后需正常 reload，并关闭再打开一次「项目记忆」视图。本版消除领取阶段异步等待导致的全插件停摆；宿主 `bridge.invoke` 仍不能取消，但单次授权/读取故障会按作业截止时间失败并释放名额。
