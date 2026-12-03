# KnowStack 0.9.16 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.16.piplug`
- 文件数：116
- 字节数：2,851,832
- SHA-256：`68a8c31ec17aaea47c9bae296f1b11d64254370f5ead4a9a3f2f13fce5eaa96f`
- 校验文件：`dist/local.project-memory-api-probe-0.9.16.piplug.sha256`
- 旧 0.9.15 及更早包保留。
- 修复：少量读取成功后大面积 `BRIDGE_TIMEOUT`。根因是单次 `bridge.invoke` 无超时，挂起 IPC 占住读取槽直到 30 秒。本版增加单次 IPC 5 秒超时，只读重试一次、写入绝不重试，同时在途读取上限降为 2。
- 构建：`check-release --list` → 干净暂存（116 项逐文件 SHA-256 比对）→ `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 116 项未压缩、逐文件哈希一致、无禁止目录 → 复制到 `dist` 并生成 `.sha256`。
- 验证：381/381 Node 回归通过，`check-release` 与 `git diff --check HEAD` 通过。
- 验证记录：[0.9.16 验证说明](verification-0.9.16.md)。

## 安装边界

升级后需正常 reload，并关闭再打开一次「项目记忆」视图。单次 IPC 超时只释放插件槽位，不能取消底层宿主调用；但读取槽最迟约 10 秒（超时+一次重试）释放，不再被 30 秒作业预算长期占住。
