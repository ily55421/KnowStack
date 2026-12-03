# KnowStack 0.9.3 验证记录

## 目标

PowerContext 未启动时，用户希望记忆功能仍可用；服务正常时又希望自动用上 PowerContext。0.9.3 通过**新增的可选模式**实现自动路由，而不是改变既有语义：

- `native` / `powercontext`：与 0.9.2 完全一致；显式 PowerContext 仍然失败关闭，绝不回退。
- `auto`：设置页「自动（优先 PowerContext）」。可用则走 PowerContext，探测失败则降级到 PI 原生，并在界面与工具结果里标注实际路由与原因。

## 实现

| 位置 | 作用 |
| --- | --- |
| `powercontext-backend.js` `health()` | 探测 `GET /health/ready`，500ms 超时；成功缓存 30s、失败缓存 5s，缓存键是 baseUrl。只判断可达性，不解析记忆内容。返回 `{ ok, code }`，`code` 为 `POWERCONTEXT_UNAVAILABLE` / `POWERCONTEXT_TIMEOUT` / `POWERCONTEXT_UNAUTHORIZED` / `POWERCONTEXT_PERMISSION_DENIED` 等固定码。 |
| `memory-service.js` `backendInfo()` | 接受 `auto`；按探测结果算出实际 `backend`，返回 `backend`（实际）、`configuredBackend`（所选）、`route`、`fallbackReason`。`backendSignature` 纳入实际路由，路由翻转即递增 epoch、清空 `bases`、把待审批候选置为 `BACKEND_CHANGED`。 |
| `memory-service.js` `read()` | 读取结果新增 `configuredBackend`、`route`、`fallbackReason`（仅在降级时出现）。 |
| `renderer/project-controls.mjs` | 下拉框显示 `configuredBackend`（用户的选择），同时把 `route`/`fallbackReason` 放进状态；降级不会把下拉框显示改成「PI 原生」。 |
| `renderer/settings-ui.mjs` | 新增第三个选项与「当前使用」状态行：`PI 原生` / `PowerContext` / `PowerContext（自动检测正常）` / `PI 原生（PowerContext 不可达，已自动降级：<原因>）`。一键同步按钮改为按**实际路由**启用，降级时禁用并说明。 |

判定与失效规则：

- 只有确定性的可达性失败才降级；显式 `powercontext` 不探测、不降级。
- 一次操作只在开始时路由一次；路由变化使旧读取凭证、待审批候选、写保护标记全部失效，杜绝「读在 PowerContext、写在原生」。
- 降级期间读写都走原生；新条目只进原生，服务恢复后不自动回灌。

## 自动化验证

```powershell
node --test tests/*.test.cjs
```

结果：**346/346 通过**（0.9.2 为 340，本版新增 6 个用例）。

新增用例：

- `health probe reports reachability, classifies denials and caches the answer`：200 → `{ok:true}` 且第二次探测命中缓存（fetch 仅 1 次）；503 → `POWERCONTEXT_UNAVAILABLE`；401 → `POWERCONTEXT_UNAUTHORIZED`；连接被拒 → `POWERCONTEXT_UNAVAILABLE`；`NET_DOMAIN_NOT_ALLOWED` → `POWERCONTEXT_PERMISSION_DENIED`。
- `自动模式在服务正常时路由到 PowerContext，并在读取结果里标注 route`：`backend='powercontext'`、`configuredBackend='auto'`、`route='auto'`，且完全不读原生。
- `自动模式下服务不可达时降级到原生并标注原因`：`backend='native'`、`route='auto-fallback'`、`fallbackReason='POWERCONTEXT_UNAVAILABLE'`，读到原生条目。
- `自动模式降级期间写入只进原生，恢复后旧读取凭证失效`：降级时 remember 落原生（原生保存 1 次）；探测恢复后重新读取得到 `route='auto'`；用降级期间的旧 `readToken` 提案被拒绝。
- `显式 PowerContext 不可达时仍失败关闭，绝不回退原生`：返回 `POWERCONTEXT_UNAVAILABLE`，且全程 0 次原生读取。
- `settings show the effective route for automatic mode and keep the chosen backend selected`：下拉框保持 `auto`；状态行在三种路由下文案正确；降级时同步按钮禁用并提示「已降级到 PI 原生」。

## 已知取舍（未覆盖）

- **探测缓存带来的时间窗**：服务在成功探测后 30 秒内挂掉，最多仍会按旧结论路由一次，失败按显式模式同样失败关闭（`POWERCONTEXT_UNAVAILABLE`），不会写坏数据；服务恢复后最多 5 秒内重新路由到 PowerContext。
- **显式 PowerContext 不做探测**：因此设置页在显式模式下只显示「当前使用：PowerContext」或「本轮尚未确认可用性」，不会预告服务是否在线——这是保留失败关闭语义的代价。
- **未做真实宿主点击与真实服务降级演练**：验证基于 Node 测试台；`GET /health/ready` 已在 0.9.0/0.9.1 对运行中的本机 Server 观察为 200，本版未重新对运行中的服务做「关掉服务→降级→恢复」的端到端演练。
- 降级期间的原生写入不会自动同步；恢复后需手动点一键同步（0.9.2 功能）。