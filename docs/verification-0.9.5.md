# KnowStack 0.9.5 验证记录

## 问题与根因

用户启动 PowerContext 后，KnowStack 仍显示「PI 原生（PowerContext 不可达，已自动降级）」，设置中的 Local Server 为 `http://127.0.0.1:18481`。

实机核对：

| 检查 | 结果 |
| --- | --- |
| `GET http://127.0.0.1:18481/health/ready` | 连接被拒绝（目标计算机积极拒绝） |
| `GET http://127.0.0.1:18473/health/ready` | HTTP 200，`status: ready` |
| `Get-NetTCPConnection -LocalPort 18473` | `127.0.0.1:18473` 正在监听，PID 61280 |
| PowerContext 服务进程命令行 | `...\bundled-server\entry.py ... --port 18473` |
| PowerContext 桌面版 `profiles.json` | `endpoint: http://127.0.0.1:18473/` |

结论：服务已启动，但 KnowStack 保存了错误端口 18481。自动模式按预期失败关闭到原生，不是探测代码失效。

## 修复

- Local Server 地址改为可编辑输入框，新增「保存地址」按钮。
- 输入过程中，设置页每 2 秒的轮询不会覆盖用户正在编辑的值。
- 保存只更新地址，不改变已选后端；仅接受 `http://127.0.0.1:<port>` / `http://localhost:<port>`。
- 地址变化使 `backendSignature` 改变，旧读取凭证、待审批候选失效；`auto` 模式立即重新探测并更新实际路由。
- 非法地址（外网、HTTPS、路径、查询、账号密码）直接拒绝，不覆盖已有有效设置。

## 自动化验证

```powershell
node --test tests/*.test.cjs
```

结果：**350/350 通过**（0.9.4 为 348）。新增：

- `后端设置可保存新的回环 Local Server 地址并拒绝非回环地址`：保存 `http://127.0.0.1:18481/` 归一化为无尾斜杠地址且后端选择不变；外网与带路径地址抛 `POWERCONTEXT_INVALID_URL`，有效旧地址保留。
- `settings allow correcting the Local Server URL and save it explicitly`：输入框可编辑；轮询不覆盖正在输入的值；点击保存调用 `setServerUrl(trimmed)`；busy 时按钮禁用且不重复调用。

## 实机验证

- 18473：插件 `health({force:true})` 返回 `{ok:true}`，40ms；普通调用命中缓存 1ms。
- 18481：连接被拒绝；18474（无服务）：插件 `health({force:true})` 返回 `{ok:false, code:"POWERCONTEXT_UNAVAILABLE"}`。
- 同步 E2E 已在前一版对 18473 跑通（2 条新增、重复 0 新增 2 已存在、回读一致、 forgotten 清理）。
- 真实保存链路：设置初始 `auto + :18481` → `backendInfo()` 返回 `auto-fallback/POWERCONTEXT_UNAVAILABLE`；调用 `backend set {powerContextBaseUrl:"http://127.0.0.1:18473/"}` 后返回 `auto/powercontext`，设置持久化为无尾斜杠的 `http://127.0.0.1:18473`，`storageKey` 随地址变化，结果 `PASS`。

## 使用方式

安装 0.9.5 并 reload 后，在设置页把 Local Server 改为 `http://127.0.0.1:18473`，点击「保存地址」。保持「自动」模式，状态行应变为「当前使用：PowerContext（自动检测正常）」。

未验证：本包在真实宿主中安装、编辑并保存地址后的实际界面行为（当前验证为 Node 测试台 + 真实 HTTP 探测）。