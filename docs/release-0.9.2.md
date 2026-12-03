# KnowStack 0.9.2 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`），因此可以记录安装包的哈希。

- 安装包：`dist/local.project-memory-api-probe-0.9.2.piplug`
- 文件数：102
- 字节数：2,758,525
- SHA-256：`73ba07b04bc63b65fa3b7581f27de93dc0d64a2f031cfa52b001c8cd915bd495`
- 构建方式：`node scripts/check-release.cjs --list` 得到受控清单 → 复制到干净暂存目录 `Temp/piplug-stage` → `PluginCheck`（通过，2 条已知高权限警告：high-risk 权限与回环域名）→ `PluginPack` → 复制到 `dist/` → 删除暂存目录。
- 验证记录：见 [0.9.2 验证说明](verification-0.9.2.md)。