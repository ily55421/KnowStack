'use strict';
const crypto = require('node:crypto');
const manifest = require('./manifest.json');
const { createService } = require('./memory-service.js');
const { createPowerContextBackend } = require('./powercontext-backend.js');
const { createServiceIds } = require('./service-ids.js');
const { createTimingLog } = require('./timing-log.js');
let service;
let log;

async function onLoad() {
  if (service) await service.stop();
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
  // 目录身份存放在 .knowstack/service-ids.json；缺少该文件的读写授权时 PowerContext 后端失败关闭。
  const identity = pi.fs?.readText && pi.fs?.writeText ? createServiceIds({
    readText: file => pi.fs.readText(file),
    writeText: (file, body) => pi.fs.writeText(file, body),
  }) : null;
  const powerContext = pi.net?.fetch ? createPowerContextBackend({
    getSettings,
    fetch: request => pi.net.fetch(request),
    identity,
  }) : null;
  service = createService({
    getSettings,
    setSettings,
    powerContext,
    log,
  });
  const handlers = { read_memory: service.read, remember: service.remember, report_outdated_memory: service.reportOutdated, update_memory: service.update, delete_memory: service.delete };
  for (const definition of manifest.contributes.agentTools) {
    const execute = handlers[definition.name];
    if (typeof execute !== 'function') throw new Error('Unknown KnowStack tool');
    await pi.agent.registerTool({ ...definition, execute });
  }
}
async function onRendererCall(method, args) {
  if (!service) throw new Error('KnowStack is not loaded');
  // 同步只能作用于当前活动会话的项目：会话身份由主体进程解析，Renderer 不能指定。
  if (method === 'sync') {
    const active = await pi.session.getActive();
    if (!active?.sessionId) throw new Error('NO_PANEL_PROJECT');
    return service.renderer('sync', { ...args, sessionId: active.sessionId });
  }
  return service.renderer(method, args);
}
async function onUnload() {
  // Awaited: the log must reach disk before the plugin process goes away.
  if (service) await service.stop();
  service = null;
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
