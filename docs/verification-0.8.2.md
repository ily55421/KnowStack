# KnowStack 0.8.2 八项优化验证

本次保持原生项目记忆单一存储和固定 Renderer 通道，权限与 0.8.1 相同。版本同步覆盖 manifest、Renderer 握手、版本测试断言、README 与 CHANGELOG。

## 行为与测试位置

| 优化 | 实现与验证 |
| --- | --- |
| 追加容量 | 主服务去重后检查最终总量，Renderer 保存前再次检查；覆盖 2000+1、1999+2、1999+1、满容量重复候选以及绕过主服务的直接任务 |
| 统一校验 | `memory-rules.mjs` 共用标题 1–24、正文 1–300、标题换行及疑似凭据规则；未修改的历史字段可保留，新增和修改字段须合规 |
| 模式读取恢复 | 模式错误与项目身份错误分开处理；有效身份、已读内容和草稿保留，持续模式失败不再导致跟随刷新重入 |
| 审核卡查询 | 单张卡片只保留一个查询；临时失败允许重试查询，真实过期才停止；审批使旧查询失效，晚响应不能覆盖审批结果 |
| 编辑器令牌 | 保存时显式判断有效期；写前拒绝后重新读取，仅原修订哈希、原文和项目均一致才继续一次，结果不明绝不重放 |
| 后台开销 | 无作业时 `next` 最长等待 1000ms，入队和结算即时唤醒；项目目录不变时读取模式而不重复同步，相同状态不通知，设置控件按项目保留 |
| 长列表输入 | 基线按 ID 缓存、修改集合按条目维护；无关条目不参与逐字序列化，UI 持有控件引用，仅更新变化条目，改回原值恢复干净状态 |
| 发版检查 | `scripts/check-release.cjs` 核对版本、权限、文档链接、运行依赖与受控打包清单；`--list` 输出干净暂存目录的来源清单 |

## 可复现命令

从项目根目录执行，Node.js 22+，浏览器验证需要 Chrome。先将 TMP/TEMP/TMPDIR 指向本会话 `PI_SCRATCH_DIR`。

```powershell
node scripts/check-release.cjs
$testFiles = @(Get-ChildItem .\tests\*.test.cjs | ForEach-Object { $_.FullName })
node --test @testFiles
node tests/docked-cdp.cjs
node tests/settings-cdp.cjs
node tests/switching-cdp.cjs
node tests/theme-cdp.cjs
node tests/memory-input-cdp.cjs
node tests/outdated-cdp.cjs
git diff --check
```

最终自动验证结果：全部 280 项 Node 测试通过，0 失败；`node scripts/check-release.cjs` 与 `git diff --check` 通过。按受控清单复制 93 个文件到干净暂存目录后，PluginCheck 通过；唯一警告是已有高风险权限需要宿主授权，本次没有新增权限。

| Chromium 模拟场景 | 通过项数 | 场景数 |
| --- | ---: | ---: |
| 正式侧栏、即时校验与节点保留 | 136 | 8 |
| 设置页 | 24 | 2 |
| 项目切换 | 18 | 2 |
| 主题 | 31 | 2 |
| 输入与焦点 | 8 | 8 |
| 过时提醒 | 22 | 2 |
| 合计 | 239 | 24 |

长列表的确定性回归使用 2000 条记忆连续编辑 50 次，验证没有读取无关基线字段，原值恢复后 `dirty` 为 false；浏览器回归确认输入节点保留、超限禁用保存及修正后恢复。此验证不宣称真实宿主的具体性能提升比例。

## 打包与边界

`node scripts/check-release.cjs --list` 输出允许进入干净暂存目录的文件。它包含正式运行模块、README/CHANGELOG 和使用文档，排除旧诊断入口、测试、`.agents/`、`.knowstack/`、`Temp/` 及历史发布草稿。使用 PluginCheck/PluginPack 对暂存目录检查和打包，不能手工压缩 `.piplug`。

本次模拟测试只操作内存数据与浏览器测试夹具，没有用真实项目记忆执行超限、无效输入、并发或删除探针。结构校验与模拟验证不代表宿主安装、授权、后台页面可用性或跨窗口整表写入原子性。仍需用户正常安装/重载后的实机验收。
