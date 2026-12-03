import { normalizePath } from './native-memory.mjs';
const fail = code => Object.assign(new Error(code), { code });

// 提醒编辑器也通过主进程的已选后端，复用同一读取凭证与写入校验。
export function createServiceMemoryAccess(call) {
  const read = async sessionId => {
    const result = await call('editor', { action: 'read', sessionId });
    if (result?.status !== 'read') throw fail(result?.errorCode || 'HOST_CALL_FAILED');
    return { ...result, sessionId, stamp: result.readToken };
  };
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
    async save(basis, entries, options = {}) {
      if (!options.isCurrent?.()) return { status: 'failed', errorCode: 'PANEL_CONTEXT_CHANGED' };
      try {
        const result = await call('editor', { action: 'save', sessionId: basis.sessionId, readToken: basis.readToken, entries });
        if (result?.status !== 'replaced') return result;
        return { status: 'saved', basis: await read(basis.sessionId) };
      } catch { return { status: 'unverified', errorCode: 'HOST_CALL_FAILED' }; }
    },
  };
}
