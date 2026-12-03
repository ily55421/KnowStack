# KnowStack 0.9.3 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`），因此可以记录安装包哈希。

- 安装包：`dist/local.project-memory-api-probe-0.9.3.piplug`
- 文件数：103
- 字节数：2,772,811
- SHA-256：`f4475b2f45840b2775acecf7c5991aab7ed154a491277c042a61f85bcdc22343`
- 构建：`node scripts/check-release.cjs --list` → 复制到干净暂存目录 `Temp/piplug-stage` → `PluginCheck`（通过，2 条已知高权限/回环警告）→ `PluginPack` → 复制到 `dist/` → 解包逐文件比对（103/103 与源码一致）→ 删除暂存目录。
- 验证记录：[0.9.3 验证说明](verification-0.9.3.md)。