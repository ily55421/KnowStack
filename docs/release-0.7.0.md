# KnowStack 0.7.0 官方平台更新材料

> **准备完成不等于发布。** 本材料用于把现有知栈升级到 0.7.0；尚未上传、提交审计或在平台发布，也未创建 GitHub Release。真实宿主安装、最旧支持版本及其他操作系统仍待验收。`PluginCheck` / `PluginPack` 通过不能代替这些验收或平台审核。

## 上传对象与源码锚点

准备时已在作者控制台只读核实：`local.project-memory-api-probe` 是账号已有的 KnowStack，线上为 **0.4.4**（平台尚未收录 0.5.x–0.6.3 的更新）。本次更新同一插件，不创建新 ID。

| 字段 | 本次值 |
| --- | --- |
| 名称 | 知栈 · KnowStack |
| 插件 ID | `local.project-memory-api-probe` |
| 版本 | `0.7.0` |
| 源码仓库 | https://github.com/new-Beginner/KnowStack |
| 源码 tag | `v0.7.0`（提交并打标签后回填） |
| 源码提交 | 提交后回填 |
| 固定源码链接 | https://github.com/new-Beginner/KnowStack/tree/v0.7.0 |
| 官方打包产物 | `dist/local.project-memory-api-probe-0.7.0.piplug` |
| 文件大小 | 2,989,389 字节 |
| SHA256 | `d71ca8e99ddf39ff759b5c52d953b7105fbeba5a33746c3c8576dc3c82c56405` |
| 包内文件数 | 131，全部 store-only（压缩长度等于原始长度），无嵌套安装包 |
| 清单声明的宿主范围 | `>=0.20.1`，未在最旧版本逐项实测 |

安装包由 PI-Desktop `PluginPack` 生成。**不要手工压缩**——安装器只接受 store-only 未压缩包。
打包前已将本地 Agent 工具的运行时簿记目录 `.agents/` 移出工作区（已加入 `.gitignore`），
因此包内不含该目录；这也是包内文件数（131）与 0.6.3（125）之差大于新增源码文件数的原因。
本发布说明属于之后补充的材料，不包含在源码标签和安装包内。

## 可直接粘贴的更新说明

```text
KnowStack 0.7.0：调用耗时统计，让桥调用成本与写入失败可见

- 记忆侧栏新增「调用耗时统计」折叠面板：按通道统计每次宿主记忆桥调用的耗时与失败，并按操作统计每次作业从主进程入队到结果返回的排队等待（含轮询间隔）。
- 写入失败现在可聚合复盘：宿主错误、调用超时、保存后回读不一致都会计入，并区分 failed 与 unverified 及其安全错误码；失败最多的操作排在最前。
- 统计只含通道名、耗时和安全错误码，不含记忆正文、项目路径、会话 ID 或宿主错误原文；计时在记录后从工具回执中剥离，不会作为额外上下文传给模型。
- 修复宿主以错误信封形式返回失败时被计为成功调用的问题；该形式是最常见的宿主失败形态，此前统计会显示为全部正常。
- 面板默认折叠、首次展开才拉取，关闭时不产生额外调用也不改变布局；宿主不支持该能力时仅提示，不影响记忆读写。

升级提示：不新增权限，也不需要重新授权。自动保存默认开启、模型删除默认关闭、按原 ID 修改始终可用等行为不变；原生记忆仍经固定内部 Renderer 通道整表保存，不能保证其他窗口并发修改时的原子性。

已通过 212 项 Node 回归及主题、侧栏、设置、切换、输入和提醒浏览器检查。浏览器使用模拟项目，并非实际宿主安装验收；面板中的耗时数字需在真实宿主中使用一段时间后才具备参考价值。
```

## 提交前保留的说明

- 权限：`agent.tool.register`、`agent.extension`、`renderer.extension`、`ui.view`。**本版不新增、不修改任何权限**，因此不需要重新授权；`rendererCallMethods` 仅追加 `stats`，属同一插件自有通道。
- 统计走 `onPanelInvoke('memory.stats')`，借用当前 Renderer lease，不接受面板自带的会话或轮次参数；与记忆面板一样要求有活动本地会话，远程项目与无会话时拒绝。
- 计时数据只在插件进程内存中，上限各 200 条，重载即清空；不写入原生记忆、不写入设置、不落盘，因此不构成第二套知识库。
- 仅使用原生记忆；不接入 Jev、第二套文件知识库、宿主数据库或宿主源码修改。
- 保存前核验会话、项目与快照，保存后回读；宿主整表保存不是跨窗口原子比较并交换。结果不确定时停止继续写入，不盲目重试。本版未改变该模型，也未减少为其服务的核验次数。
- 新面板与统计在真实 Chromium + 模拟宿主中验证；没有用真实重要记忆试改试删，也没有宣称商店批准。

## 已执行的发布检查

| 证据 | 结果与范围 |
| --- | --- |
| `node --test tests/*.test.cjs` | 212 通过，0 失败（0.6.3 为 202，新增 10） |
| `node tests/theme-cdp.cjs` | 通过 |
| `node tests/docked-cdp.cjs` | 128 通过，0 失败（4 种宽度 × 明暗主题） |
| `node tests/settings-cdp.cjs` | 通过 |
| `node tests/switching-cdp.cjs` | 通过 |
| `node tests/memory-input-cdp.cjs` | 通过 |
| `node tests/outdated-cdp.cjs` | 通过 |
| `node --check`（主进程 JS、Renderer MJS、测试 CJS） | 全部通过 |
| `git diff --check` | 无空白错误 |
| `PluginCheck` 与 `PluginPack` | 见下方打包结果 |

具体实现和证据见 [0.7.0 验证说明](verification-0.7.0.md)、[0.6.0 能力及边界](verification-0.6.0.md)、[切换修复](verification-switching-0.6.1.md)、[设置修复](verification-0.6.2.md)、[主题修复](verification-0.6.3.md)。模拟耗时数据不是实机性能承诺。

## 继续官方更新

1. 在 [官方作者控制台的发布新版本页](https://plugins.aiuo.net/console/publish/upload) 选择 **KnowStack — local.project-memory-api-probe**。
2. 选择本次 `dist/local.project-memory-api-probe-0.7.0.piplug`，核对版本为 0.7.0，不要选择同目录的 Side Chat 或历史版本包。
3. 源码 tag 填 `v0.7.0`，更新说明使用上方文案；确认 GitHub 上 tag 已可访问且仍指向固定源码提交。
4. 检查包的 SHA256 与本文件一致，保存所有真实侧栏草稿，按 [0.7.0 验证步骤](verification-0.7.0.md) 确认安装与统计面板。
5. 用户确认后再执行"上传并审计"。审计结果、拒绝原因及实际发布状态均以平台回执为准，本次仅停在准备阶段。

官方依据：[插件开发指南](https://github.com/vastsa/PI-Desktop/blob/main/docs/plugin-development.md)。`pi-plugin publish` 只生成本地 `.submission.json` 和包，不会上传；本次使用宿主官方工具打包，网页更新表单只要求插件、包、源码 tag 和更新说明，不需要为准备工作创建平台提交。
