# KnowStack 0.9.10 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.10.piplug`
- 文件数：110
- 字节数：2,819,806
- SHA-256：`0fb3e08750c32b9e62945373742361f742f6ef5785cb4c068598af5822da4cc0`
- 校验文件：`dist/local.project-memory-api-probe-0.9.10.piplug.sha256`
- 旧 0.9.9 包保留，SHA-256：`6db872edba9f709e45fb76cecb7c8ad42fc28a6ed7bc43d04d34de568dc8e6be`。
- 源码变化：原生同项目读取并发、写入按绑定 FIFO 排队、读取不占写并发槽、移除固定 4 个未完成 IPC 上限，以及遥测计数边界修复。
- 构建：`check-release --list` → 干净暂存 → 110 项逐文件 SHA-256 比对 → `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 110 项未压缩且逐文件哈希一致 → 复制到 `dist` 并生成 `.sha256`。
- 验证：372/372 Node 回归通过，`check-release` 与 `git diff --check HEAD` 通过。
- 验证记录：[0.9.10 验证说明](verification-0.9.10.md)。

## 安装边界

本包已完成自动化模拟验证和归档内容核验，尚未执行真实宿主安装验收。升级后需正常 reload，并在插件设置中确认显示 0.9.10。
