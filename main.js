'use strict';
const manifest = require('./manifest.json');
const { createService } = require('./memory-service.js');
const { createTimingLog } = require('./timing-log.js');
let service;
let log;

async function onLoad() {
  if (service) await service.stop();
  // The log is created before the service so the very first tool call is captured. Only the two
  // methods it actually needs are handed over — never the whole `pi.fs` surface — and a missing
  // grant simply means memory-only diagnostics rather than a failed load.
  log = createTimingLog({ fs: pi.fs ? {
    readText: path => pi.fs.readText(path),
    writeText: (path, content) => pi.fs.writeText(path, content),
  } : null });
  log.start();
  service = createService({
    getSettings: () => pi.plugin.getSettings(),
    setSettings: partial => pi.plugin.setSettings(partial),
    log,
  });
  const handlers = { read_memory: service.read, remember: service.remember, report_outdated_memory: service.reportOutdated, update_memory: service.update, delete_memory: service.delete };
  for (const definition of manifest.contributes.agentTools) {
    const execute = handlers[definition.name];
    if (typeof execute !== 'function') throw new Error('Unknown KnowStack tool');
    await pi.agent.registerTool({ ...definition, execute });
  }
}
async function onUnload() {
  // Awaited: the log must reach disk before the plugin process goes away.
  if (service) await service.stop();
  service = null;
  for (const { name } of manifest.contributes.agentTools) await pi.agent.unregisterTool(name);
}
async function onRendererCall(method, args) {
  if (!service) throw new Error('KnowStack is not loaded');
  return service.renderer(method, args);
}
async function onPanelInvoke(channel, args = {}) {
  if (!service || !['memory.context','memory.editor','memory.mode','memory.stats'].includes(channel)) throw new Error('Unknown view request');
  const active = await pi.session.getActive();
  if (!active?.sessionId || !active.projectPath || active.source === 'remote') throw new Error('NO_PANEL_PROJECT');
  // Timing diagnostics are session-scoped but not project-scoped: they describe this plugin's own
  // bridge cost, so they stay readable without binding them to the selected project's memory.
  if (channel === 'memory.stats') return service.renderer('stats', { lease: service.lease() });
  if (channel === 'memory.context') return { sessionId: active.sessionId, projectPath: active.projectPath };
  if (args.sessionId !== active.sessionId) throw new Error('PANEL_CONTEXT_CHANGED');
  if (channel === 'memory.mode') return service.mode({ ...args, sessionId: active.sessionId });
  return service.editor(args, { sessionId: active.sessionId, turnId: `editor:${active.sessionId}` });
}
module.exports = { onLoad, onUnload, onRendererCall, onPanelInvoke };
