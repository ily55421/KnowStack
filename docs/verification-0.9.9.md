# KnowStack 0.9.9 验证记录

## 真实缺陷

0.9.8 宿主中，`read_memory` 已返回 `backend: powercontext`、`route: auto`，但设置页仍显示 `auto-fallback`。检查 `renderer/project-controls.mjs` 后发现：

- `refresh()` 先执行 `scanProjects()`，成功后才调用 `backend get`。
- 项目扫描失败时直接进入 catch，只发布项目列表错误，不刷新后端状态。
- 因此无论后端路由是否恢复，设置页都会一直保留上一次降级状态。

## 修复

在 refresh 的 catch 分支中独立调用 `backend get`，发布最新路由；只有后端查询也失败时才保留旧状态。项目列表错误提示继续保留。

## 回归测试

`backend route still refreshes when project scanning fails`：

1. 设置后端为 `auto`、路由为 `auto-fallback`。
2. 让项目扫描失败，触发表轮询。
3. 断言后端查询次数增加，界面状态为 `auto-fallback`。
4. 将路由改为 `auto`，再次轮询。
5. 断言界面 `route` 更新为 `auto`，项目列表错误提示仍存在。

```powershell
node --test tests/*.test.cjs
```

结果：**355/355 通过**。

## 宿主证据

- 当前安装 0.9.8。
- 本轮 `read_memory` 返回 `configuredBackend: auto`、`backend: powercontext`、`route: auto`。
- 宿主日志中正式 resolve/list 请求均为 200。
- 因此剩余问题是设置页状态刷新，而不是 PowerContext 不可达。

## 实机边界

0.9.9 的路由刷新缺陷已由回归测试覆盖；安装后仍需在设置页观察一次 `auto-fallback → auto` 是否自动更新，以完成真实宿主验收。