# KnowStack 0.9.9 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.9.piplug`
- 文件数：109
- 字节数：2,815,379
- SHA-256：`6db872edba9f709e45fb76cecb7c8ad42fc28a6ed7bc43d04d34de568dc8e6be`
- 旧包备份：`dist/local.project-memory-api-probe-0.9.9.pre-native-concurrency-05640ca6.piplug`（SHA-256 `05640ca661c07d750861fd1bff459ac5b1755f8e90c18a72f95a86d7a7d1dc39`）
- 构建：`check-release --list` → 干净暂存 → `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 109 项未压缩且逐文件哈希与源码一致 → 复制到 `dist` 并生成 `.sha256`。
- 源码变化：原生记忆绑定级有界并发、排队/执行期限拆分、原生并发与读取超时设置。
- 验证：370/370 测试通过，CDP 设置页 24/24 通过。
- 验证记录：[0.9.9 验证说明](verification-0.9.9.md)。