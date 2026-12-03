# KnowStack 0.9.5 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.5.piplug`
- 文件数：105
- 字节数：2,788,443
- SHA-256：`66015a5af3f38fa4b97f2e9b8be705a3317bd90cdd720753c6056adf88adb5f3`
- 构建：`node scripts/check-release.cjs --list` → 干净暂存目录 → `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → 复制到 `dist/` → `ZipFile.OpenRead` 核验 105 项均未压缩且逐文件 SHA-256 与源码一致 → 删除暂存目录。
- 实机修复验证：`auto + :18481` 为 `auto-fallback/POWERCONTEXT_UNAVAILABLE`；保存 `http://127.0.0.1:18473/` 后立即变为 `auto/powercontext`，设置归一化为 `http://127.0.0.1:18473`，`storageKey` 变化，结果 PASS。
- 验证记录：[0.9.5 验证说明](verification-0.9.5.md)。