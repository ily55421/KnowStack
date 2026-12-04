# KnowStack 0.9.24 验证说明

## 侧栏状态筛选

- 打开面板或切换项目时选中「启用」，按后端的可召回条目展示。已弃用、候选、撤回及被墓碑屏蔽的条目归入相应筛选页。
- 条目顶部显示状态、弃用或恢复按钮，以及物理删除入口。已弃用条目只读，可查看弃用原因和历史。存在仍启用的替代记忆时，界面说明恢复限制。
- 标签支持方向键、Home 和 End。切换标签保留草稿，保存后仍保留在其他标签的条目。

## 回归命令

- Node 全量回归 441 项通过，0 失败、0 跳过。
- Chrome 回归共 273 项通过。侧栏 168 项、设置 26 项、项目切换 18 项、鼠标键盘输入 8 项、过时提醒 22 项、主题 31 项。

```powershell
node --test --test-reporter=spec 'tests/*.test.cjs'
node tests/docked-cdp.cjs
node tests/memory-input-cdp.cjs
node scripts/check-release.cjs
```

浏览器回归通过模拟宿主桥接运行正式侧栏组件。已安装的 PI-Desktop 宿主需加载新包后进行实机验收。
