# KnowStack 0.9.12 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.12.piplug`
- 文件数：112
- 字节数：2,833,661
- SHA-256：`fe9ebcdffe5be2af950364500b0a33ad85acef3ae59eaf4f70b339d3878c8506`
- 校验文件：`dist/local.project-memory-api-probe-0.9.12.piplug.sha256`
- 旧 0.9.11 包保留，SHA-256：`da073145cf7b110623e729f1de92f4d01462d81c04ff03887339040d62030e23`。
- 修复：右侧面板在 `load()` 失败或宿主调用不返回后会永久停在「读取中」/空白（`busy` 永不释放），本版给面板宿主调用加 60 秒有界等待，并在无草稿时按 1.5s / 3s / 6s 自动重试；有草稿时绝不自动重试。
- 构建：`check-release --list` → 干净暂存（112 项逐文件 SHA-256 比对）→ `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 112 项未压缩、逐文件哈希一致、无禁止目录 → 复制到 `dist` 并生成 `.sha256`。
- 验证：376/376 Node 回归通过，`check-release` 与 `git diff --check HEAD` 通过。
- 验证记录：[0.9.12 验证说明](verification-0.9.12.md)。

## 安装边界

本包已完成自动化模拟验证和归档内容核验，尚未执行真实宿主安装验收。升级后需正常 reload，并关闭再打开一次「项目记忆」视图，因为旧的 webview 仍在跑旧代码。
