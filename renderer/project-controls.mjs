import { normalizePath } from './native-memory.mjs';

// One fixed read-only channel. A failed/malformed scan must never become an empty list.
export async function scanProjects(bridge) {
  const channel = bridge?.channels?.invoke?.projectGroupList;
  if (typeof channel !== 'string' || typeof bridge?.invoke !== 'function') throw new Error('PROJECT_LIST_UNAVAILABLE');
  const response = await bridge.invoke(channel);
  if (response?.ok !== true || !Array.isArray(response.data?.groups)) throw new Error('PROJECT_LIST_UNAVAILABLE');
  const projects = [];
  const seen = new Set();
  for (const group of response.data.groups) {
    if (!group || typeof group !== 'object') throw new Error('INVALID_PROJECT_LIST');
    if (group.remote || (typeof group.primaryPath === 'string' && group.primaryPath.startsWith('remote-project:'))) continue;
    if (!Array.isArray(group.roots) || !group.roots.length) throw new Error('INVALID_PROJECT_LIST');
    const paths = group.roots.map(root => normalizePath(root?.path));
    for (const projectPath of paths) {
      if (!projectPath || projectPath.startsWith('remote-project:')) throw new Error('INVALID_PROJECT_LIST');
      if (seen.has(projectPath)) throw new Error('AMBIGUOUS_PROJECT_LIST');
      seen.add(projectPath);
    }
    const primary = normalizePath(group.primaryPath);
    const projectPath = paths.includes(primary) ? primary : paths[0];
    const name = typeof group.name === 'string' && group.name.trim()
      ? group.name.trim()
      : projectPath.split('/').filter(Boolean).at(-1) || projectPath;
    projects.push({ name, path: projectPath, paths });
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.path.localeCompare(b.path));
}

export function createProjectController({ bridge, call, schedule = setInterval, unschedule = clearInterval }) {
  let stopped = false;
  let pending = null;
  let catalogKey;
  let state = { backend: 'auto', route: 'native', fallbackReason: null, autoSave: true, autoDelete: false, nativeConcurrency: 2, nativeReadTimeout: 30000, projects: [], loaded: false, busy: false, error: '', message: '', syncResult: null };
  const listeners = new Set();
  const publish = patch => {
    if (stopped) return;
    const next = { ...state, ...patch };
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const listener of listeners) listener(state);
  };
  // 后端响应同时包含「已选后端」和「本次实际路由」；下拉框必须显示用户的选择，不能显示降级后的路由。
  const shownRouting = info => ({ backend: info?.configuredBackend ?? info?.backend ?? 'native',
    route: info?.route ?? 'native', fallbackReason: info?.fallbackReason ?? null });
  // 兼容后端信息中的原生选项命名，缺失时保留最后一次确认值。
  const nativeOptions = info => ({
    nativeConcurrency: info?.nativeConcurrency ?? info?.concurrency ?? state.nativeConcurrency,
    nativeReadTimeout: info?.nativeReadTimeout ?? info?.readTimeout ?? state.nativeReadTimeout,
  });

  const refresh = () => {
    if (stopped) return Promise.reject(new Error('Plugin unloaded'));
    if (pending) return pending;
    pending = (async () => {
      try {
        const projects = await scanProjects(bridge);
        if (stopped) return state;
        const key = JSON.stringify(projects.map(project => [project.path, project.name, [...project.paths].sort()]));
        const value = await call('projects', key === catalogKey ? { action: 'get' } : { action: 'sync', projects });
        const backend = await call('backend', { action: 'get' });
        catalogKey = key;
        publish({ ...value, ...backend, ...shownRouting(backend), ...nativeOptions(backend), loaded: true, error: '' });
        return { ...value, ...backend, ...nativeOptions(backend) };
      } catch {
        // 项目扫描失败不能阻断后端状态刷新，否则自动路由恢复后设置页会一直显示旧降级状态。
        try {
          const backend = await call('backend', { action: 'get' });
          publish({ ...backend, ...shownRouting(backend), ...nativeOptions(backend) });
        } catch { /* 宿主离线时保留最后一次有效状态 */ }
        publish({ error: '无法读取或同步项目列表。请检查宿主连接后点击“刷新”；现有设置未被清空。' });
        throw new Error('PROJECT_SYNC_FAILED');
      } finally {
        pending = null;
      }
    })();
    return pending;
  };

  let changeQueue = Promise.resolve();
  const inFlight = new Map();

  const change = args => {
    if (stopped) return Promise.reject(new Error('Plugin unloaded'));
    const opKey = JSON.stringify(args);
    if (inFlight.has(opKey)) return inFlight.get(opKey);

    const execute = async () => {
      if (stopped) return state;
      publish({ busy: true, error: '', message: '' });
      try {
        if (args.action === 'backend' || args.action === 'server' || args.action === 'native-options') {
          const patch = args.action === 'native-options'
            ? { action: 'set', nativeConcurrency: args.nativeConcurrency, nativeReadTimeout: args.nativeReadTimeout }
            : args.action === 'server'
              ? { action: 'set', powerContextBaseUrl: args.url }
              : { action: 'set', backend: args.backend };
          const value = await call('backend', patch);
          publish({ ...value, ...shownRouting(value), ...nativeOptions(value), loaded: true, message: '已保存', syncResult: null });
          await refresh();
          return state;
        }
        if (args.action === 'sync') {
          const value = await call('sync', {});
          publish({ syncResult: value, loaded: true, message: '' });
          return value;
        }
        await refresh();
        if (stopped) return state;
        const value = await call('projects', args);
        publish({ ...value, loaded: true, message: '已保存' });
        return value;
      } catch (error) {
        if (stopped) return state;
        if (args.action === 'sync') {
          const errorCode = String(error?.errorCode || error?.code || 'SYNC_FAILED');
          publish({ syncResult: { status: 'failed', errorCode: /^[A-Z_]{1,64}$/.test(errorCode) ? errorCode : 'SYNC_FAILED',
            added: 0, duplicates: 0, conflicts: 0, failed: 0, remaining: 0 } });
          return state;
        }
        publish({ error: '设置未能确认保存。请刷新核对后再操作。', message: '' });
        return state;
      } finally {
        inFlight.delete(opKey);
        if (inFlight.size === 0) publish({ busy: false });
      }
    };

    const next = changeQueue.then(execute, execute);
    changeQueue = next.catch(() => {});
    inFlight.set(opKey, next);
    return next;
  };

  const timer = schedule(() => { if (inFlight.size === 0) void refresh().catch(() => {}); }, 2000);
  timer?.unref?.();
  let unsubscribe;
  const changed = bridge?.channels?.event?.sessionsChanged;
  if (changed && typeof bridge.on === 'function') {
    unsubscribe = bridge.on(changed, () => { if (inFlight.size === 0) void refresh().catch(() => {}); });
  }
  void refresh().catch(() => {});
  return {
    refresh,
    getState: () => state,
    subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); },
    setBackend: backend => change({ action: 'backend', backend }),
    setDefault: (value, key = 'autoSave') => change({ action: 'default', [key]: value }),
    setServerUrl: url => change({ action: 'server', url }),
    setNativeOptions: ({ nativeConcurrency, nativeReadTimeout } = {}) => change({ action: 'native-options', nativeConcurrency, nativeReadTimeout }),
    setProject: (projectPath, value, key = 'autoSave') => change({ action: 'set', path: projectPath, [key]: value }),
    sync: () => change({ action: 'sync' }),
    stop() { stopped = true; unschedule(timer); unsubscribe?.(); listeners.clear(); inFlight.clear(); },
  };
}
