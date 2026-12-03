# KnowStack 0.9.6 验证记录

## 问题

0.9.5 中显式选择 PowerContext 可以正常访问，但「自动」仍降级；同时深色主题下 Local Server 输入框文字看不清。

自动探测原预算仅 500ms，而宿主 `pi.net.fetch` 需要经过 IPC 与权限网关；健康服务本身正常时也可能超过该预算。设置页每 2 秒轮询与后台每 10 秒心跳还可能同时发起探测，进一步放大延迟。

## 修复

- `HEALTH_TIMEOUT_MS` 500 → 3000，宿主探测请求与本地 race 使用同一预算。
- `healthInFlight` 按 baseUrl 合并在途探测；并发调用共享同一 Promise。
- 设置页降级原因缺省显示 `POWERCONTEXT_UNAVAILABLE`。
- 输入框背景/文字/边框改用 `--ds-bg-secondary`、`--ds-text-primary`、`--ds-border-default`，保存按钮改用 `--ds-bg-elevated-opaque`；增加 `caret-color: currentColor` 与 `color-scheme: light dark`。

## 自动化验证

```powershell
node --test tests/*.test.cjs
```

新增/更新：

- `health tolerates slow host IPC and deduplicates concurrent probes`：模拟宿主 750ms 才返回 200（超过旧 500ms 预算），探测成功；两个并发 `health({force:true})` 只发 1 次请求；请求 `timeoutMs` 为 3000。
- 设置页自动降级状态即使缺少 `fallbackReason` 也显示 `POWERCONTEXT_UNAVAILABLE`。
- 设置样式断言：输入框规则包含 `--ds-bg-secondary` 与 `--ds-text-primary`。

结果：**351/351 通过**。

## 实机边界

- 本机真实服务 `127.0.0.1:18473/health/ready` 仍为 200，插件真实 HTTP 探测约 40ms；这是 Node 直连，不等同于宿主 `pi.net.fetch` 的 IPC 路径。
- 尚未在真实宿主中对 0.9.6 做自动/显式切换验收。安装后应保持「自动」，观察状态行是否变为「PowerContext（自动检测正常）」；若仍降级，新版会显示具体错误码，便于继续定位。