# KnowStack 0.9.6 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.6.piplug`
- 文件数：106
- 字节数：2,792,953
- SHA-256：`a720ff19da94fdd09aa6e0b209b71e82ce4ceff880caf09de8ec7c6ed64d46d4`
- 构建：`check-release --list` → 干净暂存 → `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 106 项未压缩且逐文件哈希与源码一致 → 删除暂存。
- 验证：351/351 测试通过；真实 HTTP 错误端口降级、保存正确端口恢复 PASS；750ms 慢 IPC 与并发探测合并测试通过。
- 验证记录：[0.9.6 验证说明](verification-0.9.6.md)。