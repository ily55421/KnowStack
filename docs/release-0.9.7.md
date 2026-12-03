# KnowStack 0.9.7 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.7.piplug`
- 文件数：107
- 字节数：2,798,185
- SHA-256：`ddc16dc61e6a46293085f6bf07eee6ca27a4cbaed763b125f724f6a8c165e8ea`
- 构建：`check-release --list` → 干净暂存 → `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 107 项未压缩且逐文件哈希与源码一致 → 删除暂存。
- 验证：353/353 测试通过；真实 `auto` 模式同步 2 条、重复 0 新增 2 已存在、回读一致、forgotten 清理 PASS。
- 验证记录：[0.9.7 验证说明](verification-0.9.7.md)。