# KnowStack 0.9.8 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.8.piplug`
- 文件数：108
- 字节数：2,801,812
- SHA-256：`02344fa4630f40d1838fae6c73b6f80ec98dd148779c2245469018f2c6ad5679`
- 构建：`check-release --list` → 干净暂存 → `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 108 项未压缩且逐文件哈希与源码一致 → 删除暂存。
- 宿主证据：当前已安装 0.9.7；自动模式正式 resolve/list 请求均 200，`read_memory` 返回 `route: auto`。
- 验证：354/354 测试通过。
- 验证记录：[0.9.8 验证说明](verification-0.9.8.md)。