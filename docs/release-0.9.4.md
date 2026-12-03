# KnowStack 0.9.4 发布记录

本文件不进安装包（`scripts/package-files.cjs` 排除 `docs/release-*.md`），因此可以记录安装包哈希。

- 安装包：`dist/local.project-memory-api-probe-0.9.4.piplug`
- 文件数：104
- 字节数：2,780,973
- SHA-256：`73fb6a628dd9e5bbcb8d37989e0bfc42b709ae343f50511215dbdfb6b20074fd`
- 构建：`node scripts/check-release.cjs --list` → 复制到干净暂存目录 `Temp/piplug-stage` → `PluginCheck`（通过，2 条已知高权限/回环警告）→ `PluginPack` → 复制到 `dist/` → 解包逐文件比对（104/104 与源码一致）→ 删除暂存目录。
- 实机探测：本机 `GET http://127.0.0.1:18473/health/ready` 经插件 `health({force:true})` 路径返回 `{ok:true}`，耗时 40ms；缓存命中 1ms；虚拟端口 18474 返回 `{ok:false, code:"POWERCONTEXT_UNAVAILABLE"}`。
- 验证记录：[0.9.4 验证说明](verification-0.9.4.md)。
- 实机同步验证：真实 HTTP + 真实身份文件，原生 2 条记忆一键同步到本机 Server 成功（`added:2`），重复执行 `added:0 duplicates:2` 幂等，目标 Scope 回读一致，随后按 `forgotten` 清理为 0 条活动记录（详见验证文档「真实端到端」一节）。