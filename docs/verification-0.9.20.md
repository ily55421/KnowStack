# 0.9.20 验证说明

## 改动范围

新增 `search_memory(query, limit)` 只读 Agent 工具，默认最多返回 5 条、最多 8 条，搜索 JSON 响应上限 12 KiB。检索使用 NFKC/大小写归一化、英文和技术标识符匹配、中文相邻二/三元片段、标题优先、固定阈值与确定性排序。搜索沿用完整读取快照和 `readToken`；写入去重、修改/删除 ID 校验仍针对完整条目集。完整 `read_memory` 保留，供全量检查与编辑。

搜索仍读取并解析整个 `.knowstack/memory.json`；本版只减少模型返回上下文，没有减少磁盘读取或 JSON 解析工作量。没有增加持久索引、外部依赖、网络权限或存储格式。

## 自动化验证结果

- `node --test tests/*.test.cjs`：**400/400 通过**。
- 定向命令 `node --test tests/memory-search.test.cjs tests/turn-guidance.test.cjs tests/knowstack.test.cjs tests/json-file-backend.test.cjs`：**116/116 通过**。
- `tests/memory-search.test.cjs` 覆盖 NFKC、全角英文、中文片段、标题优先、稳定排序、返回上限、64/65 个词项边界、UTF-8 响应裁剪、精确字节预算，以及 `hasMore` 与 `truncatedResults` 的独立状态。
- `tests/json-file-backend.test.cjs` 使用独立临时真实文件和真实 JSON 后端，覆盖有限命中及零命中、只读不改写、同轮/同会话令牌、未返回条目去重和 ID 修改/删除、跨项目隔离、过期令牌、外部修订冲突及写后回读失败后的不确定写入保护；测试文件在结束时清理。
- `tests/knowstack.test.cjs`、`tests/knowstack-ui.test.cjs`、`tests/turn-guidance.test.cjs` 与 `tests/view-host.test.cjs` 覆盖完整快照集成、只读工具卡和每轮搜索指引。搜索响应不再虚构 `sessionId`，需要建立会话索引时指引改用完整读取返回的可信身份。
- 对 12 个相关 JavaScript 源码和测试文件逐一执行 `node --check`：通过。
- `git diff --check`：通过。

## 发布与插件目录检查

- `node scripts/check-release.cjs`：通过；版本 `0.9.20`、**120 个受控发行文件**、`2,839,299` 字节。
- 实现阶段 `PluginCheck(directory=".")`：通过，工具报告当时工作目录有 **601 个潜在打包文件**。这是对整个源码目录的目录级检查，不代表 601 个受控发行文件。
- PluginCheck 保留一个高风险权限警告：`agent.tool.register`、`agent.extension`、`renderer.extension`、`fs.write` 需要用户明确授权。本轮没有新增权限或扩大文件范围。
- 实现阶段未运行 PluginPack；后续安装包生成结果见仓库中的 0.9.20 构建记录。

## 性能与准确率口径

阶段一基准使用生产 JSON 后端与合成数据，覆盖 16/200/1000/2000 条；结果存于本会话 scratch，不进入仓库。搜索每次仍读取并解析完整 JSON，优化只减少模型收到的返回上下文，不减少磁盘读取。测试中的虚拟文件系统计时不作为真实磁盘性能数据。词法排序属于确定性启发式，尚未用人工标注查询集测 Precision@5 / MRR，不承诺同义改写召回。

## 未验证与后续验收

- 实现阶段未在 PI-Desktop 中安装/重载本版；后续已安装 0.9.20 并完成真实检索抽样，见仓库中的安装后检索效率实测记录。自动化与 PluginCheck 通过仍不等同于完整宿主验收。
- 未执行 CDP 浏览器验证或人工标注准确率评估。安装/重载 0.9.20 后，应确认工具目录出现 `search_memory`、每轮返回少量命中且完整读取仍可用；面板所属项目不在当前工作区时，仍遵循原有文件授权限制。
