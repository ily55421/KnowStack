# KnowStack 0.9.21 验证说明

## 本版范围

将项目 JSON 记忆文件扩展为 schema v2 治理元数据基础。旧 schema v1 只读时不写回；首次明确写入时迁移到 v2，并给无来源的旧条目标记 `unverified/missing`。更新记录最多 100 个历史快照，单个项目记忆文件上限 16 MiB。写后回读比较按结构而非 JSON 属性顺序判断。

本版不包含可信 session 原话核验、候选审核状态机、语义键冲突解决、墓碑撤回或物理擦除策略变更。新增及编辑内容的证据仍不可标为 `verified`；删除仍保持原有物理删除语义。

## 自动化验证

实际结果：

```text
node --check json-file-backend.js              通过
node --check memory-governance.js               通过
node --check scripts/package-files.cjs          通过
node --test tests/json-file-backend.test.cjs     13/13 通过
node --test tests/*.test.cjs                     401/401 通过
node scripts/check-release.cjs                   通过（123 个受控文件，2,858,933 字节）
PluginCheck（受控清单干净暂存副本）             通过（123 个文件）
```

`PluginCheck` 提示 `agent.tool.register`、`agent.extension`、`renderer.extension`、`fs.write` 属高风险权限，安装或重新加载时仍需用户明确授权。

## 场景覆盖

- 缺失文件继续按空项目处理；路径越界和损坏文件仍失败关闭。
- v1 读取不改写磁盘；v1 首次追加后成为 v2，旧 ID 与正文保留并标记未核验。
- Agent 更新为旧数据生成旧版本快照，递增 revision，状态仍是未核验。
- 同标题去重、项目隔离、跨窗口 stamp 冲突、不确定写保护、容量限制与编辑器替换回归继续覆盖。
- JSON 属性顺序改变不会造成伪读回失败。

## 验收边界

模拟虚拟文件系统和本地冒烟测试不等同于 PI-Desktop 宿主安装验收。未在真实宿主验证新包 reload、权限确认、侧栏保存或真实会话行为；本版不新增宿主权限。
