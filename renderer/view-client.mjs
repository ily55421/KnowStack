import { normalizePath } from './native-memory.mjs';
const fail = code => Object.assign(new Error(code), { code });

// 同窗口的轻量失效提示，不申请宿主 bus 权限；跨窗口变化由低频身份/模式核对兜底。
const rendererChanges = new Set();
export function subscribeRendererChanges(listener) {
  rendererChanges.add(listener);
  return () => rendererChanges.delete(listener);
}
export function notifyRendererChange(change = {}) {
  for (const listener of rendererChanges) { try { listener(change); } catch {} }
}

export function createViewClient(bridge, {
  schedule = setInterval, unschedule = clearInterval, timeoutMs = 60000,
  document: doc = globalThis.document, active = true, pollMs = 15000, inactivePollMs = 60000, now = Date.now,
} = {}) {
  let stopped = false, selection = null, version = 0, pending = null, contextPending = null, changing = false, cached = null, contextError = 'PANEL_CONTEXT_CHANGING';
  let generation = 0, requestedKey = '', unsubscribeActivation, checkedAt = -Infinity;
  let timer = null, pageActive = active, hintsQueued = false, memoryInvalidated = false, pendingHint = false;
  const source = {};
  const identity = value => JSON.stringify([value?.sessionId ?? '', normalizePath(value?.projectPath) ?? '']);
  let mode = { autoSave: false, autoDelete: false, autoDeprecate: false, loaded: false, busy: false, error: '' };
  const contexts = new Set(), modes = new Set();
  // 宿主 invoke 没有取消接口：超时只让面板回到可重试状态，不声称底层调用已终止。
  const invoke = (channel, args) => {
    if (stopped) throw fail('UNLOADED');
    const budget = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60000;
    let deadlineTimer;
    const deadline = new Promise((resolve, reject) => {
      deadlineTimer = setTimeout(() => reject(fail('HOST_TIMEOUT')), budget);
      deadlineTimer?.unref?.();
    });
    // 同步发起调用，激活信号必须立刻发出 memory.context。
    let started;
    try { started = Promise.resolve(bridge.invoke(channel, args)); }
    catch (error) { clearTimeout(deadlineTimer); throw error; }
    return Promise.race([started, deadline]).finally(() => clearTimeout(deadlineTimer));
  };
  const publishMode = patch => { if (!stopped) { mode = { ...mode, ...patch }; for (const fn of modes) fn(mode); } };
  const same = s => !stopped && !!selection && identity(selection) === requestedKey && s?.sessionId === selection.sessionId && s?.contextVersion === selection.contextVersion;
  const refresh = ({ hint = false } = {}) => {
    if (stopped) return Promise.resolve();
    if (pending) {
      if (hint || !pendingHint) return pending;
      generation++; pending = null;
    }
    pendingHint = hint;
    const epoch = generation;
    // 编辑器只等待身份；mode 仍在后台完成。显式 refresh 等待两者。
    contextPending = (async () => {
      const next = await invoke('memory.context');
      if (stopped || epoch !== generation) return;
      if (!next?.sessionId || !normalizePath(next.projectPath)) throw fail('NO_PANEL_PROJECT');
      requestedKey = identity(next); checkedAt = now();
      if (next.sessionId !== selection?.sessionId || normalizePath(next.projectPath) !== selection?.projectPath || next.storageKey !== selection?.storageKey) {
        selection = Object.freeze({ sessionId: next.sessionId, projectPath: normalizePath(next.projectPath), storageKey: next.storageKey, backend: next.backend, contextVersion: ++version });
        contextError = ''; cached = null; publishMode({ loaded: false, autoDeprecate: false, error: '' });
        for (const fn of contexts) fn();
      }
      return selection;
    })();
    pending = (async () => {
      try {
        const selected = await contextPending;
        if (stopped || epoch !== generation) return;
        if (!changing) {
          try {
            const value = await invoke('memory.mode', { action: 'get', sessionId: selected.sessionId });
            if (epoch === generation && same(selected)) publishMode({ ...value, autoDeprecate: value?.autoDeprecate === true, loaded: true, error: '' });
          } catch {
            if (epoch === generation && same(selected)) publishMode({ loaded: false, error: '无法读取项目开关，请刷新核对。' });
          }
        }
      } catch (error) {
        if (stopped || epoch !== generation) return;
        checkedAt = -Infinity;
        const code = ['NO_PANEL_PROJECT', 'PANEL_CONTEXT_CHANGED'].includes(error?.code || error?.message) ? (error.code || error.message) : 'PANEL_CONTEXT_UNAVAILABLE';
        if (selection || contextError !== code) { selection = null; cached = null; version++; contextError = code; for (const fn of contexts) fn(); }
        publishMode({ loaded: false, error: '无法核对当前项目或开关，请重新读取。' });
      } finally { if (epoch === generation) pending = null; }
    })();
    return pending;
  };
  const get = () => { if (stopped) throw fail('UNLOADED'); if (!selection) throw fail(contextError); return selection; };
  const read = async selected => {
    const result = await invoke('memory.editor', { action: 'read', sessionId: selected.sessionId });
    if (!same(selected)) throw fail('PANEL_CONTEXT_CHANGED');
    if (result.status !== 'read') throw Object.assign(fail(result.errorCode || 'HOST_CALL_FAILED'), { step: result.errorStep });
    return { ...result, stamp: result.readToken, sessionId: selected.sessionId };
  };
  const context = {
    get,
    async ready() {
      // 复用激活或恢复可见时刚完成的身份检查，不在编辑器 follow 中再发一轮。
      if (pending || !selection || identity(selection) !== requestedKey || now() - checkedAt > 250) {
        void refresh({ hint: true }); await contextPending.catch(() => {});
      }
      return get();
    },
    subscribe(fn) { contexts.add(fn); return () => contexts.delete(fn); },
  };
  const write = async (basis, payload, expected, options) => {
    if (!same(options.selection) || basis.sessionId !== options.selection.sessionId || !options.isCurrent?.()) return { status: 'failed', errorCode: 'PANEL_CONTEXT_CHANGED' };
    try {
      const result = await invoke('memory.editor', { ...payload, sessionId: basis.sessionId, readToken: basis.readToken });
      if (!result?.status) throw fail('INVALID_MEMORY');
      if (result.status !== expected) return result;
      const after = await read(options.selection);
      if (after.project.key !== basis.project.key || after.project.path !== basis.project.path) throw fail('PANEL_CONTEXT_CHANGED');
      notifyRendererChange({ kind: 'memory', sessionId: basis.sessionId, source });
      return { status: expected === 'replaced' ? 'saved' : expected, basis: after };
    } catch (error) { return { status: 'unverified', errorCode: error?.code === 'PANEL_CONTEXT_CHANGED' ? error.code : 'HOST_CALL_FAILED' }; }
  };
  const access = {
    async current(selected) { if (!same(selected)) throw fail('PANEL_CONTEXT_CHANGED'); cached = await read(selected); return { projects: [cached.project], project: cached.project }; },
    async projects() { const selected = get(); cached = await read(selected); return [cached.project]; },
    async read(project) { if (!cached || cached.project.key !== project.key) throw fail('PANEL_CONTEXT_CHANGED'); return cached; },
    save(basis, entries, options = {}) { return write(basis, { action: 'save', entries, deletedIds: options.deletedIds ?? [] }, 'replaced', options); },
    govern(basis, action, memoryId, options = {}) {
      if (!['deprecate', 'restore'].includes(action)) return Promise.resolve({ status: 'failed', errorCode: 'MEMORY_STATUS_INVALID' });
      return write(basis, { action, memoryId }, action === 'deprecate' ? 'deprecated' : 'restored', options);
    },
  };
  const modeController = {
    getState: () => mode,
    subscribe(fn) { modes.add(fn); fn(mode); return () => modes.delete(fn); },
    async set(key, value) {
      if (stopped || changing || !mode.loaded || !['autoSave', 'autoDelete', 'autoDeprecate'].includes(key) || typeof value !== 'boolean') return;
      const selected = get(); if (!same(selected)) return;
      changing = true; publishMode({ busy: true, error: '' });
      try {
        const result = await invoke('memory.mode', { action: 'set', sessionId: selected.sessionId, [key]: value });
        if (same(selected)) {
          publishMode({ ...result, autoDeprecate: result?.autoDeprecate === true, loaded: true });
          notifyRendererChange({ kind: 'settings', sessionId: selected.sessionId, source });
        }
      } catch { if (same(selected)) publishMode({ loaded: false, error: '开关未确认保存，请刷新核对。' }); }
      finally { changing = false; publishMode({ busy: false }); }
    },
  };
  const flushHints = () => {
    if (stopped || doc?.hidden || hintsQueued) return;
    hintsQueued = true;
    void Promise.resolve().then(() => {
      hintsQueued = false;
      if (stopped || doc?.hidden) return;
      void refresh({ hint: true });
      const epoch = generation, notifyMemory = memoryInvalidated;
      memoryInvalidated = false;
      if (notifyMemory) void contextPending.then(selected => {
        if (epoch !== generation || !same(selected)) return;
        cached = null;
        for (const fn of contexts) fn({ memoryChanged: true });
      }).catch(() => {});
    });
  };
  const unsubscribeChanges = subscribeRendererChanges(change => {
    if (stopped || change.source === source || change.sessionId && selection && change.sessionId !== selection.sessionId) return;
    if (change.kind === 'memory') memoryInvalidated = true;
    flushHints();
  });
  // 未选中记忆子页也核对身份，只降低兜底频率；整个文档隐藏时释放定时器。
  const resetTimer = () => {
    if (timer !== null) unschedule(timer);
    timer = null;
    if (stopped || doc?.hidden) return;
    const interval = pageActive ? pollMs : inactivePollMs;
    timer = schedule(() => { if (!stopped && !doc?.hidden) void refresh({ hint: true }); }, interval);
    timer?.unref?.();
  };
  const activated = value => {
    const key = identity(value);
    if (stopped || key === requestedKey) return;
    requestedKey = key; generation++; pending = null; checkedAt = -Infinity;
    void refresh({ hint: true });
  };
  const visible = () => { resetTimer(); if (!doc?.hidden) { void refresh({ hint: true }); if (memoryInvalidated) flushHints(); } };
  const focused = () => { if (!doc?.hidden) void refresh({ hint: true }); };
  try { unsubscribeActivation = bridge.on?.('session:activated', activated); } catch {}
  doc?.addEventListener?.('visibilitychange', visible);
  doc?.defaultView?.addEventListener?.('focus', focused);
  resetTimer();
  return {
    context, access, modes: modeController, refresh,
    setActive(value) {
      if (stopped || pageActive === Boolean(value)) return;
      pageActive = Boolean(value); resetTimer();
      if (pageActive && !doc?.hidden) { void refresh({ hint: true }); if (memoryInvalidated) flushHints(); }
    },
    stop() {
      if (stopped) return;
      stopped = true; generation++;
      if (timer !== null) unschedule(timer);
      timer = null; unsubscribeActivation?.(); unsubscribeChanges();
      doc?.removeEventListener?.('visibilitychange', visible);
      doc?.defaultView?.removeEventListener?.('focus', focused);
      contexts.clear(); modes.clear();
    },
  };
}
