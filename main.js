'use strict';
const crypto = require('node:crypto');
const manifest = require('./manifest.json');
const { createService } = require('./memory-service.js');
const { createJsonFileBackend } = require('./json-file-backend.js');
const { createTimingLog } = require('./timing-log.js');
let service;
let log;
let disposeSessions;

async function onLoad() {
  if (service) await service.stop();
  disposeSessions?.(); disposeSessions = null;
  // The log is created before the service so the very first tool call is captured. Only the two
  // methods it actually needs are handed over — never the whole `pi.fs` surface — and a missing
  // grant simply means memory-only diagnostics rather than a failed load.
  log = createTimingLog({ pluginVersion: manifest.version, instanceId: crypto.randomUUID(), fs: pi.fs ? {
    readText: path => pi.fs.readText(path),
    writeText: (path, content) => pi.fs.writeText(path, content),
  } : null });
  log.start();
  const getSettings = () => pi.plugin.getSettings();
  const setSettings = partial => pi.plugin.setSettings(partial);
  const jsonFile = pi.fs?.readText && pi.fs?.writeText ? createJsonFileBackend({
    readText: file => pi.fs.readText(file),
    writeText: (file, body) => pi.fs.writeText(file, body),
    ...(typeof pi.fs.stat === 'function' ? { stat: file => pi.fs.stat(file) } : {}),
  }) : null;
  // 会话 → 项目快照缓存：工具调用携带的是调用方 sessionId，而 getActive() 反映的是界面当前
  // 选中的会话。用户切到别的对话时二者不一致，此时用本进程已确认过的快照继续工作；
  // 从未确认过的会话仍然失败关闭，绝不改写其他项目的记忆。
  const sessionSnapshots = new Map();
  const rememberSession = snapshot => {
    if (!snapshot?.sessionId) return;
    sessionSnapshots.delete(snapshot.sessionId);
    if (typeof snapshot.projectPath !== 'string' || !snapshot.projectPath || snapshot.source === 'remote') return;
    sessionSnapshots.set(snapshot.sessionId, Object.freeze({ ...snapshot }));
    if (sessionSnapshots.size > 128) sessionSnapshots.delete(sessionSnapshots.keys().next().value);
  };
  try {
    const events = pi.events ?? pi, subscribe = events.on;
    if (typeof subscribe === 'function') {
      const dispose = subscribe.call(events, 'session:activated', rememberSession);
      disposeSessions = () => { if (typeof dispose === 'function') dispose(); else events.off?.('session:activated', rememberSession); sessionSnapshots.clear(); };
    }
  } catch { /* 事件通道不可用时仍通过活动会话核验 */ }
  // 项目路径由主体进程解析，不经 Renderer 桥接；Renderer 与模型都不能指定目录。
  const getSession = async ({ sessionId }) => {
    let active = null;
    try { active = await pi.session?.getActive?.(); } catch { active = null; }
    if (active?.sessionId === sessionId && active.projectPath && active.source !== 'remote') {
      rememberSession(active);
      return active;
    }
    const known = sessionSnapshots.get(sessionId);
    if (known) return known;
    throw Object.assign(new Error('SESSION_UNAVAILABLE'), { code: 'SESSION_UNAVAILABLE' });
  };
  service = createService({
    getSession,
    getLlmContext: () => pi.session.getLlmContext(),
    getSettings,
    setSettings,
    jsonFile,
    forceBackend: 'json-file',
    log,
  });
  const handlers = { read_memory: service.read, search_memory: service.search, remember: service.remember, report_outdated_memory: service.reportOutdated, deprecate_memory: service.deprecate, revoke_memory: service.revoke };
  for (const definition of manifest.contributes.agentTools) {
    const execute = handlers[definition.name];
    if (typeof execute !== 'function') throw new Error('Unknown KnowStack tool');
    await pi.agent.registerTool({ ...definition, execute });
  }
}
async function onRendererCall(method, args) {
  if (!service) throw new Error('KnowStack is not loaded');
  // 已退出生产使用的调度／同步能力在入口关闭，兼容实现仅供隔离回归使用。
  if (['next', 'report', 'authorize', 'sync'].includes(method)) {
    throw Object.assign(new Error('PLUGIN_METHOD_UNAVAILABLE'), { code: 'PLUGIN_METHOD_UNAVAILABLE' });
  }
  if (method === 'review') {
    const active = await pi.session.getActive();
    if (!active?.sessionId || active.sessionId !== args?.sessionId) throw new Error('PANEL_CONTEXT_CHANGED');
  }
  return service.renderer(method, args);
}
async function onUnload() {
  const unloading = service; service = null;
  disposeSessions?.(); disposeSessions = null;
  if (unloading) await unloading.stop();
  for (const { name } of manifest.contributes.agentTools) await pi.agent.unregisterTool(name);
}
async function onPanelInvoke(channel, args = {}) {
  if (!service || !['memory.context','memory.editor','memory.mode','memory.stats'].includes(channel)) throw new Error('Unknown view request');
  // 诊断只读取本插件的有界遥测，不需要也不应绑定当前项目。
  if (channel === 'memory.stats') return service.renderer('stats', { lease: service.lease() });
  const active = await pi.session.getActive();
  if (!active?.sessionId || !active.projectPath || active.source === 'remote') throw new Error('NO_PANEL_PROJECT');
  if (channel === 'memory.context') return { sessionId: active.sessionId, projectPath: active.projectPath, ...(await service.backendInfo()) };
  if (args.sessionId !== active.sessionId) throw new Error('PANEL_CONTEXT_CHANGED');
  if (channel === 'memory.mode') return service.mode({ ...args, sessionId: active.sessionId });
  return service.editor(args, { sessionId: active.sessionId, turnId: `editor:${active.sessionId}` });
}
module.exports = { onLoad, onUnload, onRendererCall, onPanelInvoke };
