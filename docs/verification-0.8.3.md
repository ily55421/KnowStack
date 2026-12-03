# KnowStack 0.8.3 优化与发行验证

本版在现有 0.8.2 源码基础上完成四项局部优化，不改变原生项目记忆的单一存储、写入核验、审批和不确定结果保护，不新增权限或文件访问范围。

## 实现与回归位置

| 项目 | 实现 | 验证 |
| --- | --- | --- |
| 日志启动／卸载竞态 | `timing-log.js` 的所有持久化入口先等历史读取和合并；历史读取最多等待 500ms，超时后仅保留内存，迟到读取不触发合并或落盘 | `tests/timing-log.test.cjs` 覆盖并行 flush／周期写入／stop、在途写入补刷、历史合并、读取挂起及迟到响应 |
| 无项目统计 | `main.js` 在项目检查之前分派白名单内的 `memory.stats`，仍使用本插件当前 lease；编辑和模式操作继续核验本地项目 | `tests/view-host.test.cjs` 验证无会话及远程会话可读统计，记忆和模式通道继续拒绝 |
| 受限诊断 | 日志新增版本、格式、随机加载标识；wait 固定超时阶段；统计展示最近领取时间和最近回报的未决读作业快照，JSON 含超时阶段汇总 | 日志形状与隐私断言、`tests/optimization-0.8.3.test.cjs`、`tests/docked-browser.html` |
| 在途模式查询合并 | 会话归属核验之后按规范化项目路径合并在途读取；成功或失败即移除；设置写入清除旧共享请求，新读取排在写入之后 | 独立优化回归覆盖 16 个并发读取、失败恢复、项目隔离、写入后新值；旧会话核验回归继续执行 |

## 诊断字段解释

- `schemaVersion: 1`：新日志字段格式版本。无标记的旧日志仍可读取，不推断其插件版本。
- `pluginVersion`：产生该日志记录的插件源码版本；历史条目保持原标记，不在重载时改写。
- `instanceId`：每次插件加载随机生成的 UUID，不是会话 ID、项目 ID 或设备身份。
- `wait.phase: queue_timeout`：服务端超时时作业尚未被预留；`claimed_timeout`：已预留但未及时获得有效回执；其他结算为 `settled`。预留阶段包含设置核验、Renderer 内队列及宿主调用，因此不能把 `claimed_timeout` 等同于数据库超时或已发生写入。
- `poll.lastClaimAt`：最近一次已交付作业的领取起点，本次加载内的内存信息，不是心跳，也不持久化轮询计数。
- `readState.pendingReadJobs`／`lastReadStartedAt`／`observedAt`：最近有效回报中的 Renderer 本地读作业快照，包含尚未退出底层 IPC 的超时作业，数量为 0–2。多窗口各自统计，迟到或未回报时可能陈旧；不是跨窗口实时总数，也不证明 IPC 被取消。

日志持久化范围仍为 `.knowstack/timings.jsonl`，最多 2000 行。新增字段经过固定集合、数值和版本／UUID 格式校验；不保存记忆正文、项目路径、会话 ID 或宿主私有错误。诊断从记忆工具回执剥离，不作为模型可写入数据。日志历史加载超时只影响诊断落盘，不重放任何记忆写入。

## 可复现检查

从项目根目录运行，Node.js 22+；Chrome 浏览器测试只操作模拟项目。

```powershell
$env:TMP = $env:PI_SCRATCH_DIR
$env:TEMP = $env:PI_SCRATCH_DIR
$env:TMPDIR = $env:PI_SCRATCH_DIR
node scripts/check-release.cjs
if ($LASTEXITCODE -ne 0) { throw '发版检查失败' }
$testFiles = @(Get-ChildItem .\tests\*.test.cjs | ForEach-Object { $_.FullName })
node --test --test-reporter=spec @testFiles
if ($LASTEXITCODE -ne 0) { throw 'Node 回归失败' }
foreach ($suite in 'docked','settings','switching','theme','memory-input','outdated') {
    node "tests/$suite-cdp.cjs"
    if ($LASTEXITCODE -ne 0) { throw "浏览器回归失败：$suite" }
}
git diff --check HEAD
```

打包先取 `node scripts/check-release.cjs --list` 受控清单，复制到独立空暂存目录，调用官方 PluginCheck 和 PluginPack。交付只复制官方生成的未压缩 `.piplug`，逐项核对包内版本、条目数量、压缩方式和文件哈希，保留已有旧包。

## 已完成的自动验证

- Node 回归：289 项通过，0 失败；包括本版新增的 9 项边界回归。
- 发版检查与受控运行脚本语法检查通过；`git diff --check HEAD` 通过。
- Chromium 模拟共 247 项检查、24 个场景通过：正式侧栏 144／8，设置 24／2，切换 18／2，主题 31／2，输入 8／8，提醒 22／2（检查数／场景数）。
- 侧栏新增断言覆盖诊断懒加载、无项目统计、版本和超时阶段 JSON 导出、读作业快照及敏感字段排除，宽窄屏和浅深主题都通过。
- 一次限定四项优化的静态只读审查未发现可证实的实质缺陷；审查未重复执行自动测试。
- 干净暂存目录只含受控清单的 95 个文件，与源码逐项 SHA-256 一致；官方 PluginCheck 通过。唯一警告是已有高风险权限需宿主显式授权，本版未增加权限。

## 验收边界

自动回归与 Chromium 模拟不代表真实宿主安装、授权、长期后台可用性或跨窗口整表保存原子性。本版不自动安装、发布或执行真实记忆增删测试；升级需用户正常安装／重载。保留完整的写前复核、回读验证和 `unverified` 不重放规则。
