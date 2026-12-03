# KnowStack 0.9.20 安装包构建记录

## 交付文件

- 安装包：`dist/local.project-memory-api-probe-0.9.20.piplug`
- 插件 ID：`local.project-memory-api-probe`
- 版本：`0.9.20`
- 文件数：120
- 包大小：2,854,886 字节
- SHA-256：`3f542fd0227ad68a53bfe2ca4ef9227321cc587f0d5556cf559e0c1d964e79f5`

## 构建与核验

- 打包前完整测试：`node --test --test-reporter=tap 'tests/*.test.cjs'`，400/400 通过，0 失败、0 跳过。
- `node scripts/check-release.cjs`：通过；120 个受控文件，最终源文件合计 2,839,299 字节。
- 按受控清单复制到本轮专用干净暂存目录，打包时 120 个文件的 SHA-256 与当时源码一致。
- 暂存目录 `PluginCheck` 通过，120 个文件；仅保留既有高风险权限提示：`agent.tool.register`、`agent.extension`、`renderer.extension`、`fs.write` 需要安装时明确授权。
- 使用官方 `PluginPack` 生成安装包后，再只读核对包内 manifest 的 ID、版本和 `search_memory` 工具声明。
- 包内 120 个条目均满足 `CompressedLength == Length`，每项内容哈希与打包时的源码、暂存副本一致；未混入 `.git/`、`.agents/`、`.knowstack/`、测试、IDE 元数据、缓存或嵌套安装包。
- 复制到项目 `dist/` 后再次核对整包 SHA-256，确认与官方打包回执相同。
- 打包后恢复了两处既有界面行为：`THEME_CSS` 注入与“已有同主题记忆”提示，并补回归断言。现有 `.piplug` 保留为较早构建件，未被覆盖；本次源码提交包含修复，如需同步安装包需重新构建。

## 验证边界

功能与回归覆盖见 [0.9.20 验证说明](verification-0.9.20.md)；安装后的真实检索抽样见 [检索效率实测](release-0.9.20-search-efficiency.md)。

本记录描述安装包生成与静态核验。后续已安装 0.9.20 并完成检索抽样，但未执行 CDP 浏览器验收或上传发布。
