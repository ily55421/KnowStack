# KnowStack 0.8.0 官方平台更新材料

> **准备完成不等于发布。** 本材料用于把现有知栈升级到 0.8.0；尚未上传、提交审计或在平台发布，也未创建 GitHub Release。真实宿主安装、最旧支持版本及其他操作系统仍待验收。`PluginCheck` / `PluginPack` 通过不能代替这些验收或平台审核。

## 上传对象与源码锚点

准备时已在作者控制台只读核实：`local.project-memory-api-probe` 是账号已有的 KnowStack。本次更新同一插件，不创建新 ID。

| 字段 | 本次值 |
| --- | --- |
| 名称 | 知栈 · KnowStack |
| 插件 ID | `local.project-memory-api-probe` |
| 版本 | `0.8.0` |
| 源码仓库 | https://github.com/new-Beginner/KnowStack |
| 源码 tag | `v0.8.0`（提交并打标签后回填） |
| 源码提交 | 提交后回填 |
| 固定源码链接 | https://github.com/new-Beginner/KnowStack/tree/v0.8.0 |
| 官方打包产物 | `dist/local.project-memory-api-probe-0.8.0.piplug` |
| 文件大小 | 3,036,392 字节 |
| SHA256 | `b78e81ccf3c6aa818b6f24a90d99d3fd02b6e8f482dd23094747587890f7f649` |
| 包内文件数 | 134，全部 store-only（压缩长度等于原始长度），无嵌套安装包 |
| 清单声明的宿主范围 | `>=0.20.1`，未在最旧版本逐项实测 |

安装包由 PI-Desktop `PluginPack` 生成。**不要手工压缩**——安装器只接受 store-only 未压缩包。

打包前已将本地 Agent 工具的运行时簿记目录 `.agents/` 移出工作区（已加入 `.gitignore`），因此包内不含该目录；
这也是包内文件数（134）与 0.7.0 包（143）之差的原因——两者都是移出后打包，差值来自本轮新增源码文件数。
本发布说明属于之后补充的材料，不包含在源码标签和安装包内。

## 可直接粘贴的更新说明

```text
KnowStack 0.8.0：作业领得更快，读超时更短，计时日志可落盘

- 轮询改链式续跑：Renderer 领到作业并处理完立即再领，不再等满 300ms 定频间隔。一次工具调用排多个作业时，第二个作业过去要白等一整个轮询周期。空闲时仍是 300ms 间隔，空闲时的调用次数与此前完全一致。
- 读类作业独立超时：会话核验与记忆读取改用 5 秒预算（此前与写入共用 30 秒），读超时只会让 read_memory 更快失败；写入类保持 30 秒，超时后转"结果待确认"并阻断后续写入的语义不变。
- 作业计时拆成排队与执行两段：排队 = 入队到被领取，执行 = 领取到结果返回。此前两者相加成一个"排队等待"，既掩盖轮询间隔，也让"从未被领取"和"领取了但没回报"呈现为完全相同的记录。
- 新增轮询计数：侧栏直接显示 next 的调用、空转与领取次数，不再靠统计时间跨度反推空转率。
- 计时日志落盘：写入工作区内单一文件 .knowstack/timings.jsonl（上限 2000 行，每 15 秒或卸载时写入，启动时读回），重载插件不再清空历史。为此新增 fs.read / fs.write 两项权限，范围仅限该文件；未打开工作区或写入不可用时静默降级为仅内存，不影响记忆读写。
- 日志内容安全由模块自身保证：只存通道名、耗时、操作名与安全错误码，记忆正文、项目路径、会话 ID 和宿主私有消息在形状校验阶段就写不进去。
- 修复计时默认使用系统时钟的问题：时钟回退会产生负耗时，被统计拒绝后，一次成功的宿主调用会变成失败调用。
- 修复卸载时最后一批计时记录写不出去的问题。

升级提示：本版新增 fs.read / fs.write 两项权限，范围仅限工作区内 .knowstack/timings.jsonl 一个文件，升级后需正常 reload 并由宿主确认授权；未授权时插件照常工作，只是计时日志不落盘。自动保存默认开启、模型删除默认关闭、按原 ID 修改始终可用等行为不变；原生记忆仍经固定内部 Renderer 通道整表保存，不能保证其他窗口并发修改时的原子性。

已通过 222 项 Node 回归及主题、侧栏、设置、切换、输入和提醒浏览器检查。浏览器使用模拟项目，并非实际宿主安装验收；轮询续跑与读超时的真实收益需在真实宿主中使用一段时间后再看侧栏的"排队平均"与"轮询空转"。
```

## 提交前保留的说明

- 权限：在 0.7.0 的 `agent.tool.register`、`agent.extension`、`renderer.extension`、`ui.view` 之外，**新增 `fs.read` 与 `fs.write`**，`manifest.fs` 将两者范围限定为 `.knowstack/timings.jsonl` 单一文件（root 为 workspace）。因此升级需要重新授权；`rendererCallMethods` 未变。
- 计时日志只写这一个文件，不写原生记忆、不写设置、不写其他任何路径；宿主自身数据目录按契约不对插件开放，故未使用。`.knowstack/` 已加入 `.gitignore`。
- 日志内容形状在模块内校验：通道名限 `[a-zA-Z0-9]{1,64}`、操作限六个固定值、状态限固定集合、错误码必须匹配 `/^[A-Z_]{1,64}$/`；不安全的错误码从记录中剥离，而非整条丢弃。
- `stats` 仍走 `onPanelInvoke('memory.stats')`，借用当前 Renderer lease，不接受面板自带的会话或轮次参数；与记忆面板一样要求有活动本地会话，远程项目与无会话时拒绝。
- 记忆写入模型未变：保存前核验会话、项目与快照，保存后回读；宿主整表保存不是跨窗口原子比较并交换。结果不确定时停止继续写入，不盲目重试。本版未减少为其服务的核验次数。
- **未做主进程→Renderer 事件唤醒**：宿主 `events` / `bus` 属后台插件进程，Renderer 能否收到推送未验证，故未新增相关权限。
- **未合并 session 作业**：`read_memory` 仍是 2 作业、`remember` 仍是 3 作业；合并会改动归属核验时序，属安全模型邻域，本版不做。
- 新逻辑在 Node 模拟宿主中验证；没有用真实重要记忆试改试删，也没有宣称商店批准。

## 已执行的发布检查

| 证据 | 结果与范围 |
| --- | --- |
| `node --test tests/*.test.cjs` | 222 通过，0 失败（0.7.0 为 212，新增 10） |
| `node tests/theme-cdp.cjs` | 通过 |
| `node tests/docked-cdp.cjs` | 128 通过，0 失败（4 种宽度 × 明暗主题） |
| `node tests/settings-cdp.cjs` | 通过 |
| `node tests/switching-cdp.cjs` | 通过 |
| `node tests/memory-input-cdp.cjs` | 通过 |
| `node tests/outdated-cdp.cjs` | 通过 |
| `node --check`（主进程 JS、Renderer MJS、测试 CJS） | 全部通过 |
| `git diff --check` | 无空白错误 |
| `PluginCheck` 与 `PluginPack` | 见下方打包结果 |
| 安装包结构 | 134 个条目全部 store-only，无嵌套安装包，不含 `.git/` `.agents/` `.knowstack/` `dist/` `node_modules/` 与凭据文件 |

具体实现和证据见 [0.8.0 验证说明](verification-0.8.0.md)、[0.7.0 验证说明](verification-0.7.0.md)、[0.6.0 能力及边界](verification-0.6.0.md)、[切换修复](verification-switching-0.6.1.md)、[设置修复](verification-0.6.2.md)、[主题修复](verification-0.6.3.md)。模拟耗时数据不是实机性能承诺。

## 继续官方更新

1. 在 [官方作者控制台的发布新版本页](https://plugins.aiuo.net/console/publish/upload) 选择 **KnowStack — local.project-memory-api-probe**。
2. 选择本次 `dist/local.project-memory-api-probe-0.8.0.piplug`，核对版本为 0.8.0，不要选择同目录的 Side Chat 或历史版本包。
3. 源码 tag 填 `v0.8.0`，更新说明使用上方文案；确认 GitHub 上 tag 已可访问且仍指向固定源码提交。
4. 检查包的 SHA256 与本文件一致，保存所有真实侧栏草稿，按 [0.8.0 验证步骤](verification-0.8.0.md) 确认安装、统计面板与 `.knowstack/timings.jsonl` 落盘。
5. 用户确认后再执行"上传并审计"。审计结果、拒绝原因及实际发布状态均以平台回执为准，本次仅停在准备阶段。

官方依据：[插件开发指南](https://github.com/vastsa/PI-Desktop/blob/main/docs/plugin-development.md)。`pi-plugin publish` 只生成本地 `.submission.json` 和包，不会上传；本次使用宿主官方工具打包，网页更新表单只要求插件、包、源码 tag 和更新说明，不需要为准备工作创建平台提交。
