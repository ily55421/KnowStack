# KnowStack 0.9.11 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`）。

- 安装包：`dist/local.project-memory-api-probe-0.9.11.piplug`
- 文件数：111
- 字节数：2,826,785
- SHA-256：`da073145cf7b110623e729f1de92f4d01462d81c04ff03887339040d62030e23`
- 校验文件：`dist/local.project-memory-api-probe-0.9.11.piplug.sha256`
- 旧 0.9.10 包保留，SHA-256：`0fb3e08750c32b9e62945373742361f742f6ef5785cb4c068598af5822da4cc0`。
- 修复：0.9.10 的读取无限并发导致宿主 IPC 被铺满，实测 19 次读取各自跑满 30 秒且 `read_memory` 返回 `BRIDGE_TIMEOUT`。本版改为在途读取上限 4 + 排队等待，会话检查独立预算 2，队列总上限 64。
- 构建：`check-release --list` → 干净暂存 → 111 项逐文件 SHA-256 比对 → `PluginCheck`（通过，2 条既有高权限/回环警告）→ `PluginPack` → `ZipFile.OpenRead` 核验 111 项未压缩且逐文件哈希一致、无禁止目录 → 复制到 `dist` 并生成 `.sha256`。
- 验证：373/373 Node 回归通过，`check-release` 与 `git diff --check HEAD` 通过。
- 验证记录：[0.9.11 验证说明](verification-0.9.11.md)。

## 安装边界

本包已完成自动化模拟验证和归档内容核验，尚未执行真实宿主安装验收。升级后需正常 reload，并在插件设置确认显示 0.9.11；建议随后观察 `read_memory` 是否恢复正常及 `.knowstack/timings.jsonl` 是否不再持续出现 `claimed_timeout`。
