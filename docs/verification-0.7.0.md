# KnowStack 0.7.0 调用耗时统计验证说明

> 本版新增侧栏「调用耗时统计」面板，用于测量宿主记忆桥调用与作业排队等待的实际成本，并让失败可见。
> 不新增权限，不改记忆读写、去重、保存确认与删除策略。所有数字来自 Node 模拟宿主，**不是实机性能承诺**。

## 1. 为什么做这个

0.6.x 的性能讨论一直缺少数据：渲染器以 300ms 定频轮询领取作业，插件启用后持续产生约 3.3 次/秒的无收益 IPC，
但没有任何测量能说明单次宿主桥调用到底几毫秒，因此无法判断"减少轮询"或"减少 IPC 次数"哪个更值得做。
同时，写入失败此前只能从工具卡文案看到，无法聚合、无法复盘。

本版把这两件事变成可观测的：**记录每次桥调用耗时与失败、每次作业排队等待，并在侧栏展示**。

## 2. 记录什么，不记录什么

| 记录 | 不记录 |
| --- | --- |
| 宿主通道名（`sessionGet` 等） | 记忆标题、正文、条目 ID |
| 单次调用耗时（ms，两位小数） | 项目路径、会话 ID、turnId |
| 调用是否失败 | 请求入参、响应内容 |
| 作业操作名（`read`/`append`/…） | 宿主错误消息原文 |
| 作业结算状态与安全错误码 | 任何可推断项目身份的字段 |

安全错误码只在匹配 `/^[A-Z_]{1,64}$/` 时记录，与全服务其余错误码同一形状；宿主私有消息不可能搭车进入统计。
测试断言统计 JSON 与计时记录中不含 `PRIVATE`、`D:`、`alpha`、条目正文等特征。

**计时不外泄给模型**：`report` 时先记录，再从回执中 `delete receipt.timings` 才 resolve，
否则每轮 `read_memory` 都会往模型上下文多灌几百字节无关注噪声。有专门测试锁住该行为。

## 3. 数据从哪来

- **桥调用计时**：`renderer/host-call.mjs` 的 `callHost` 增加可选 `stats`/`clock` 参数，计时包住 `bridge.invoke`。
  不传 `stats` 时行为与此前完全一致（有测试锁住）。
- **作业计时**：`renderer/native-memory.mjs` 的 `runNativeJob` 包一层，公开签名不变，计时快照附到结果 `timings` 字段。
- **排队等待**：`memory-service.js` 的 `rpc()` 把所有结算路径（成功、超时、卸载、阻断）统一走 `settle`，
  因此等待时间只测一次且覆盖全部结局。
- **存储与聚合**：主进程只做有界存储（各 200 条），聚合逻辑集中在共享 ESM 模块 `renderer/ipc-stats.mjs`。
  主进程是 CJS、Renderer 是 ESM，无法直接 import，因此不让主进程长出第二份相同算术。

## 4. 面板行为

- 默认折叠（`<details>`），**首次展开才拉取**：关闭时零额外桥调用、零布局变化。
- 三张表：按通道的桥调用、按操作的排队等待（带失败列）、失败明细（status 与安全错误码）；外加汇总行。
- 支持刷新与复制 JSON；剪贴板通道不可用时退化为选中文本域手动复制。
- 宿主不支持 `memory.stats` 时只显示一句降级说明，不影响记忆读写。
- 走 `onPanelInvoke('memory.stats')`，借用当前 Renderer lease，**不新增任何权限**；
  与记忆面板一样要求有活动本地会话，远程项目与无会话时拒绝。

折叠 + 懒加载是刻意设计：CDP 测试的 mock bridge 对未知通道会抛错，且 320px 窄栏有溢出断言。
闭合时两者都不触发，因此 `docked-cdp` 的 128 项布局断言原样通过。

## 5. 实测基线与失败路径

用 Node 模拟宿主（桥调用带人为延迟）测得 3 轮 `read_memory` + `remember`：

| 指标 | 值 |
| --- | --- |
| 作业数 | 15（每轮 5：3 个 session + 1 个 read + 1 个 append） |
| 宿主桥调用 | 48（**每轮 16**：read 4 + append 12） |
| 按通道 | sessionGet 21、projectGroupMemoryGet 12、projectGroupList 12、projectGroupMemorySave 3 |
| 排队等待平均 / 最大 | 52.07 / 172.00 ms |

三种失败路径逐一验证，两种此前的缺口已修复：

| 失败形态 | 修复前 | 修复后 |
| --- | --- | --- |
| 宿主返回错误信封 `{ok:false, error:{code:'NOT_FOUND'}}` | 失败计数 **0**（`invoke` 正常 resolve，被记为成功） | 1，errorCode `HOST_NOT_FOUND` |
| 宿主 `invoke` 抛异常 | 2 | 2，errorCode `HOST_TIMEOUT` |
| 保存成功但回读不一致 | 原始记录有 `unverified`，但聚合丢弃、面板不显示 | 1，errorCode `UNSTRUCTURED_MEMORY` |

> 注：`read_memory` 单独一次为 4 次桥调用、2 个作业；`remember` 一次为 12 次桥调用、3 个作业
> （`remember` 与 `save` 各做一次会话核验）。这与 0.6.x 的行为一致，本版只是把它测了出来。

## 6. 本轮执行的检查

| 证据 | 结果 |
| --- | --- |
| `node --test tests/*.test.cjs` | **212 通过，0 失败**（0.6.3 为 202，新增 10） |
| `node tests/theme-cdp.cjs` | 通过 |
| `node tests/docked-cdp.cjs` | **128 通过，0 失败**（4 种宽度 × 明暗主题） |
| `node tests/settings-cdp.cjs` | 通过 |
| `node tests/switching-cdp.cjs` | 通过 |
| `node tests/memory-input-cdp.cjs` | 通过 |
| `node tests/outdated-cdp.cjs` | 通过 |
| `node --check`（主进程 JS、Renderer MJS、测试 CJS） | 全部通过 |
| `git diff --check` | 无空白错误 |

新增测试覆盖：聚合与有界窗口、非法记录拒绝、内容无关性、`callHost` 计时可选且不改变行为、
`runNativeJob` 结果必带计时、服务层记录与上限、计时从回执剥离、宿主错误信封计为失败、
`mergeWaits` 失败聚合与安全码过滤、`memory.stats` 面板通道白名单与 lease 作用域。

## 7. 仍未验证 / 边界

1. **单次宿主 IPC 的真实成本未测**：上述耗时来自 Node 模拟宿主的人为延迟，真实宿主里 `sessionGet`、
   `projectGroupList`（全量枚举）和 `projectGroupMemoryGet`（整表序列化）各需几毫秒到几十毫秒仍未知。
   **这正是本版要采集的数据**——装到真实宿主后用一段时间，再看面板数字。
2. **统计只在内存中**：重载插件即清空（上限 200 条快照 + 200 条等待记录）。要跨重载保留需申请 `fs.write`
   并触发 reload 授权，按最小权限边界未默认开启。
3. **未做实机安装验收**：所有浏览器检查使用模拟宿主与模拟项目数据，不代表真实 PI-Desktop 安装结果。
4. **未覆盖手动编辑器的自有桥调用**：`createMemoryAccess` 在面板上下文里的 `sessionGet`/`projectGroupList`/`get`
   不经过 `runNativeJob`，因而不在统计内；手动保存的写入作业本身是覆盖的。
5. **未触及整表保存的非原子性**：本版只加测量，不改变"读—改—整表存—回读"模型，也不减少为其服务的核验次数。
