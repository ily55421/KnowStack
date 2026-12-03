# KnowStack 0.9.7 验证记录

## 根因

0.9.5/0.9.6 的自动模式依赖独立 `GET /health/ready`，而显式 PowerContext 走正式 API 可成功。两者在同一宿主、同一地址表现不同，说明独立探测请求与正式 API 的宿主封装路径存在差异；继续调整健康探测超时不能根治。

## 修复

- `auto` 默认乐观选择 PowerContext，首次真实读取调用 `powerContext.read()`。
- 只有正式读取抛出 `POWERCONTEXT_UNAVAILABLE` 或 `POWERCONTEXT_TIMEOUT` 才缓存原生降级，并立即使旧凭证失效后读取原生。
- `POWERCONTEXT_UNAUTHORIZED`、`POWERCONTEXT_PERMISSION_DENIED`、响应校验等错误不降级。
- 降级结论缓存 30 秒；后台每 10 秒释放结论，下一次真实读取重试 PowerContext。
- 独立 `health()` 代码保留但自动路由不再调用。
- 下拉框与 option 使用 `--ds-bg-secondary`、`--ds-text-primary`、`--ds-border-default`。

## 自动化验证

```powershell
node --test tests/*.test.cjs
```

结果：**353/353 通过**。

关键用例：

- `自动模式忽略独立健康探测失败，只用正式 PowerContext 读取决定路由`：让 `health()` 抛错，正式读取成功，最终 `backend=powercontext`，`health` 调用次数 0。
- `自动模式遇到未授权或权限拒绝时失败关闭，不降级到原生`：401/403 返回原错误码，原生读取次数 0。
- `自动模式下服务不可达时降级到原生并标注原因`：正式读取不可达 → 原生读取成功，结果 `auto-fallback`。
- `后台定时释放降级结论后，真实读取恢复时自动切回 PowerContext`：服务恢复后重试真实读取，路由回到 `auto`。
- 设置样式断言覆盖输入框与下拉框/option 的 `--ds-*` 变量。

## 实机边界

- 真实 HTTP 的正式读取与同步链路已在 0.9.4/0.9.5 验证；本版改变的是自动模式选择后端的判据，不改变 PowerContext API 请求本身。
- 仍需安装 0.9.7 后在真实宿主确认自动模式状态；若正式读取仍失败，状态行会显示具体错误码，而不会再被独立健康探测的 `UNAVAILABLE` 掩盖。

## 真实 auto 模式端到端（2026-01 实测）

将同一真实同步脚本的 `storageBackend` 设为 `auto`，对 `http://127.0.0.1:18473` 执行：

- 第一次同步：`added:2`，Scope `scp_29de227h1gttmrb7a9tnew5wqk`。
- 第二次同步：`added:0, duplicates:2`。
- 目标回读两条一致；随后 `forgotten` 清理为 0 条活动记录；临时目录删除。
- 未调用独立 `health()`，自动模式通过正式 PowerContext API 完成读写，结果 PASS。