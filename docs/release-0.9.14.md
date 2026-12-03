# KnowStack 0.9.14 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.14.piplug`
- 文件数：114
- 字节数：2,843,698
- SHA-256：`333d31963e1b8c5ed08794e718a136969ea982c15fa4e69201b84b5a793b336d`
- 校验文件：`dist/local.project-memory-api-probe-0.9.14.piplug.sha256`
- 旧 0.9.13 包保留。
- 修复：真实项目 `E:\workspace\tf` 中读取作业被领取后大多未调用宿主记忆 API。根因是主服务已限流并排队，Renderer 又叠加一层读取信号量，形成重复排队。本版移除 Renderer 二次队列，读取限流、排队和超时统一由主服务管理。
- 构建：`check-release --list` → 干净暂存（114 项逐文件 SHA-256 比对）→ `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 114 项未压缩、逐文件哈希一致、无禁止目录 → 复制到 `dist` 并生成 `.sha256`。
- 验证：378/378 Node 回归通过，`check-release` 与 `git diff --check HEAD` 通过。
- 验证记录：[0.9.14 验证说明](verification-0.9.14.md)。

## 安装边界

升级后需正常 reload，并关闭再打开一次「项目记忆」视图。本版移除插件内部重复队列，不能取消宿主 `bridge.invoke`；若 4 个在途读取同时永久挂起，主服务会在各自截止时间失败并释放名额，后续排队读取按主服务队列预算处理。
