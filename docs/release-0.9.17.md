# KnowStack 0.9.17 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.17.piplug`
- 文件数：117
- 字节数：2,854,572
- SHA-256：`31101c37c289be22becd198e17c7a23771dffcf9c13439a38feef9f4721cac05`
- 校验文件：`dist/local.project-memory-api-probe-0.9.17.piplug.sha256`
- 旧 0.9.16 及更早包保留。
- 修复：原生记忆读取默认超时由 30 秒提高到 60 秒；写入 RPC 总预算保持 30 秒。
- 构建：`check-release --list` → 干净暂存（117 项逐文件 SHA-256 比对）→ `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipArchive` 核验 117 项未压缩、逐文件哈希一致、无禁止目录 → 复制到 `dist` 并生成 `.sha256`。
- 验证：381/381 Node 回归通过，`check-release` 与 `git diff --check HEAD` 通过。
- 验证记录：[0.9.17 验证说明](verification-0.9.17.md)。

## 安装边界

升级后需正常 reload，并关闭再打开一次「项目记忆」视图。设置页应显示 0.9.17；随后用 `read_memory` 和遥测日志确认实际读取结果。本包已完成源码回归和包内容核验，尚未冒充真实宿主安装验收。
