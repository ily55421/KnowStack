import { normalizePath } from './native-memory.mjs';
const fail = code => Object.assign(new Error(code), { code });

// 提醒编辑器也通过主进程的已选后端，复用同一读取凭证与写入校验。
export function createServiceMemoryAccess(call) {
  const read = async sessionId => {
    const result = await call('editor', { action: 'read', sessionId });
    if (result?.status !== 'read') throw fail(result?.errorCode || 'HOST_CALL_FAILED');
    return { ...result, sessionId, stamp: result.readToken };
  };
  const write = async (basis, payload, expected, options) => {
    const current = () => options.isCurrent?.() === true;
    if (!current()) return { status: 'failed', errorCode: 'PANEL_CONTEXT_CHANGED' };
    try {
      const result = await call('editor', { ...payload, sessionId: basis.sessionId, readToken: basis.readToken });
      if (!result?.status) throw fail('INVALID_MEMORY');
      if (result.status !== expected) return result;
      const fresh = await read(basis.sessionId);
      if (!current() || fresh.project.key !== basis.project.key || fresh.project.path !== basis.project.path) throw fail('PANEL_CONTEXT_CHANGED');
      return { status: expected === 'replaced' ? 'saved' : expected, basis: fresh };
    } catch (error) { return { status: 'unverified', errorCode: error.code === 'PANEL_CONTEXT_CHANGED' ? error.code : 'HOST_CALL_FAILED' }; }
  };
  const contextChanged = () => ({ status: 'failed', errorCode: 'PANEL_CONTEXT_CHANGED' });
  return {
    async current(selection) {
      const basis = await read(selection?.sessionId);
      if (basis.project.path !== normalizePath(selection?.projectPath)) throw fail('PANEL_CONTEXT_CHANGED');
      return { projects: [basis.project], project: { ...basis.project, basis } };
    },
    async read(project) {
      const basis = project.basis;
      if (!basis || basis.project.key !== project.key) throw fail('PANEL_CONTEXT_CHANGED');
      return basis;
    },
    save(basis, entries, options = {}) {
      return write(basis, { action: 'save', entries, deletedIds: options.deletedIds ?? [] }, 'replaced', options);
    },
    govern(basis, action, memoryId, options = {}) {
      if (!['deprecate', 'restore'].includes(action)) return Promise.resolve({ status: 'failed', errorCode: 'MEMORY_STATUS_INVALID' });
      if (options.selection && basis.sessionId !== options.selection.sessionId) return Promise.resolve(contextChanged());
      return write(basis, { action, memoryId }, action === 'deprecate' ? 'deprecated' : 'restored', options);
    },
  };
}
