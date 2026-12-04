# KnowStack 0.9.25 验证说明

## 右侧面板

- 默认进入「记忆」。顶层标签支持键盘切换，两个页面独立滚动，返回记忆时保留原有草稿、筛选与位置。操作确认期间不切换页面。
- 「耗时」首次打开时才读取。保留调用及等待的聚合口径、诊断字段、刷新与 JSON 导出。宽表格在卡片内部滚动，刷新失败保留上次数据。

## 本地回归

- Node 全量回归 441 项通过，0 失败、0 跳过。
- Chrome 回归共 281 项通过，覆盖侧栏 176 项、设置 26 项、项目切换 18 项、输入焦点 8 项、过时提醒 22 项和主题 31 项。

```powershell
node --test --test-reporter=spec 'tests/*.test.cjs'
node tests/docked-cdp.cjs
node scripts/check-release.cjs
```

浏览器用模拟数据验证正式侧栏组件；真实 PI-Desktop 需安装或重载新版后确认。
