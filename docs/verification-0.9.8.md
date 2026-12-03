# KnowStack 0.9.8 验证记录

## 宿主实机证据

不再仅凭截图和测试台判断，直接检查当前 PI-Desktop 安装目录与宿主日志：

- 安装路径：`C:\Users\dds\.pi-desktop\plugins\installed\local.project-memory-api-probe`
- `manifest.json` 版本：**0.9.7**
- 安装的 `memory-service.js` 含 `autoDecision`，且自动路由不再调用 `powerContext.health`
- `logs/app/plugin.log` 中 0.9.7 加载后：
  - `POST http://127.0.0.1:18473/v1/scope-bindings/resolve` → 200
  - `POST http://127.0.0.1:18473/v1/atomic-memory/list` → 200
- 本轮宿主 `read_memory` 返回：`configuredBackend: auto`、`backend: powercontext`、`route: auto`

结论：0.9.7 的自动路由已在真实宿主成功执行。用户截图里的「已自动降级」是旧设置界面状态，不是当前正式 API 仍然不可达。

## 主题根因

当前深色主题中 `--ds-bg-secondary` 仍是浅色，0.9.6/0.9.7 使用它作为输入框和下拉框背景，因此出现白底控件。

0.9.8 改为与设置面板外层相同的 `--ds-bg-elevated-opaque`，文字使用 `--ds-text-primary`，option 同步覆盖。

## 版本可见性

设置页标题旁新增当前加载版本徽标（例如 `0.9.8`），由 Renderer 的 `VERSION` 传入，避免包已更新但旧界面难以辨认。

## 自动化验证

```powershell
node --test tests/*.test.cjs
```

结果：**354/354 通过**。

- 输入框/下拉框/option 样式断言改为 `--ds-bg-elevated-opaque`。
- 新增 `settings display the loaded plugin version so stale UI is identifiable`：版本徽标显示传入版本。

## 实机边界

- 0.9.8 的 CSS 与版本徽标尚未在真实宿主中安装验收；安装后标题旁应显示 `0.9.8`，控件背景应与设置面板一致。
- 自动路由的正式 API 成功已由 0.9.7 宿主日志确认，不需要再切换成显式 PowerContext。