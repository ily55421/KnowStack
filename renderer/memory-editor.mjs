import { normalizePath, snapshot, entryStamp } from './native-memory.mjs';
import { callHost, HOST_CODES } from './host-call.mjs';
import { MAX_ENTRIES, cleanEntries, entryIssues } from '../memory-rules.mjs';
import { OPERATION_ERRORS } from './receipt-state.mjs';

const fail = code => Object.assign(new Error(code), { code });
const copy = entries => entries.map(entry => ({ ...entry }));
const legacyCurrent = entry => [undefined, null, 'unverified', 'confirmed'].includes(entry.governance?.status);
export const MEMORY_ERRORS = {
  ...OPERATION_ERRORS,
  BACKEND_CHANGED: '记忆后端已变化，草稿已保留。请重新读取当前后端后再编辑。',
  PROJECT_MEMBERSHIP_CHANGED: '项目组或 Scope 绑定已变化，请重新读取。',
  POWERCONTEXT_SCOPE_NOT_FOUND: '此项目目录未能解析或完成 PowerContext Scope 初始化。请检查服务和权限后重新读取；不要改用其他目录。',
  POWERCONTEXT_UNAUTHORIZED: 'PowerContext 已开启访问控制但缺少有效令牌：请设置 KNOWSTACK_POWERCONTEXT_TOKEN 环境变量并重启 PI-Desktop。',
  POWERCONTEXT_INVALID_TOKEN: 'PowerContext 令牌格式非法（含空白或控制字符），请重新设置 KNOWSTACK_POWERCONTEXT_TOKEN。',
  POWERCONTEXT_PERMISSION_DENIED: 'PowerContext 网络访问或服务权限未获授权，请检查插件授权。',
  POWERCONTEXT_UNAVAILABLE: '无法连接 PowerContext Local Server，请检查服务与网络授权。',
  POWERCONTEXT_INVALID_URL: 'PowerContext 地址无效，仅支持本机回环 HTTP 地址。',
  POWERCONTEXT_TIMEOUT: 'PowerContext 请求超时，请重新读取核对；写入结果不明时不要重试。',
  POWERCONTEXT_CONFLICT: 'PowerContext 条目已变化。草稿已保留，请重新读取后再编辑。',
  POWERCONTEXT_INVALID_RESPONSE: 'PowerContext 返回内容无法完整核验，请重新读取。',
  POWERCONTEXT_IDENTITY_UNAVAILABLE: '无法读取或写入 .knowstack/service-ids.json（项目身份文件）。请确认插件的文件读写授权后重试。',
  POWERCONTEXT_IDENTITY_INVALID: '.knowstack/service-ids.json 内容无效。为避免记忆被拆走，已停止访问；请修复或恢复该文件。',
  POWERCONTEXT_INVALID_REQUEST: 'PowerContext 拒绝此内容或写入条件，请重新核对。',
  POWERCONTEXT_BINDING_NOT_CONFIRMED: '项目目录的 PowerContext binding 尚未能确认；请稍后重新读取，在确认前不要重复提交写入。',
  PREVIOUS_WRITE_UNVERIFIED: '此前写入结果待确认，已停止后续写入。请核对服务中的记忆。',
  BRIDGE_UNAVAILABLE: '宿主记忆接口不可用，请检查插件连接。',
  PANEL_CONTEXT_UNAVAILABLE: '无法识别此面板的当前项目，请检查宿主兼容性后重新读取。未选择其他项目。',
  PANEL_CONTEXT_CHANGING: '面板正在切换会话或项目，请稍后重新读取。',
  NO_PANEL_PROJECT: '此面板当前没有本地项目，请先打开一个项目。',
  REMOTE_PROJECT: '此面板属于远程项目，本版不读写远程项目记忆。',
  PANEL_CONTEXT_CHANGED: '面板项目已变化。旧项目草稿已保留；请重新读取当前项目后再编辑。',
  HOST_CALL_FAILED: '无法完成宿主操作，请检查连接后重新读取。',
  INVALID_PROJECT_LIST: '项目列表异常，未读取或修改记忆。',
  PROJECT_CHANGED: '项目已移除或文件夹归属已变化，请重新选择项目。',
  STALE_BASIS: '记忆已被其他窗口或 Agent 修改。草稿已保留，请重新读取后再编辑。',
  READ_TOKEN_EXPIRED: '读取凭证已过期，草稿已保留，请重新核对原记忆后保存。',
  MEMORY_CAPACITY_EXCEEDED: '项目记忆最多 2000 条，请先整理已有条目。',
  READ_BACK_MISMATCH: '保存后回读与提交内容不一致，请重新读取并核对，不要重复提交。',
  UNSTRUCTURED_MEMORY: '该项目含旧式正文，无法安全编辑，请使用宿主原生记忆界面处理。',
  NONCANONICAL_MEMORY: '记忆结构无法安全保留，请使用宿主原生记忆界面处理。',
  INVALID_MEMORY: '宿主返回了无效记忆，未修改内容。',
  INVALID_ENTRIES: '每条记忆须有正文；新增或修改的标题为 1–24 字、正文为 1–300 字，标题不能换行，也不能包含凭据。',
  JSON_FILE_OUTSIDE_WORKSPACE: '插件的文件授权只覆盖当前工作区，读取不到该项目目录下的 .knowstack/memory.json。请把该项目切换为当前工作区后重新打开面板；未修改任何记忆。',
  JSON_FILE_READ_FAILED: '读取 .knowstack/memory.json 失败，未把文件当作空记忆。请检查文件与授权后重新读取。',
  JSON_FILE_INVALID: '.knowstack/memory.json 内容无效，已停止读写以免覆盖。请修复或恢复该文件。',
  JSON_FILE_UNAVAILABLE: '插件缺少 .knowstack 目录的读写授权，请重新授权后重载插件。',
  JSON_FILE_CONFLICT: '记忆文件已变化，请重新读取后再操作。',
  MEMORY_TARGET_CHANGED: '目标记忆已变化，请重新读取后再操作。',
  MEMORY_STATUS_INVALID: '此记忆的当前状态不支持该操作。',
  MEMORY_REPLACEMENT_CONFLICT: '仍有同主题或内容冲突的当前记忆。请先处理现行结论，再恢复这条记忆。',
  MEMORY_REVOKED: '这条记忆受撤回记录保护。',
  MEMORY_DEPRECATED: '已弃用的正文只能通过恢复操作重新生效。',
  MEMORY_REVISION_LIMIT: '这条记忆的修订历史已达到上限。',
  PREVIOUS_WRITE_UNVERIFIED_JSON: '此前写入结果待确认，已停止后续写入。请核对 .knowstack/memory.json。',
  REMINDER_CHANGED: '提醒对应的记忆或项目已变化，请关闭此窗口并重新检查。未定位或修改其他条目。',
  UNLOADED: '插件已卸载，请重新打开。',
};

// Shared with the Agent bridge in this renderer, so manual and automatic writes do not overlap locally.
export function createMemoryAccess(bridge) {
  const tails = new Map(); let tail = Promise.resolve(); let stopped = false;
  const run = (task, key = null) => {
    const previous = key ? tails.get(key) ?? Promise.resolve() : tail;
    const pending = previous.then(() => { if (stopped) throw fail('UNLOADED'); return task(); });
    const next = pending.catch(() => {});
    if (key) {
      tails.set(key, next);
      const clear = () => { if (tails.get(key) === next) tails.delete(key); };
      void next.then(clear, clear);
    } else tail = next;
    return pending;
  };
  // 主服务已对读取做在途上限与排队管理；Renderer 不再叠加第二层信号量，避免两层队列互相等待。
  const runConcurrent = task => Promise.resolve().then(() => {
    if (stopped) throw fail('UNLOADED');
    return task();
  });
  const call = (key, input) => callHost(bridge, key, input, { guard: () => { if (stopped) throw fail('UNLOADED'); } });
  const projects = async () => {
    const value = await call('projectGroupList');
    if (!Array.isArray(value?.groups)) throw fail('INVALID_PROJECT_LIST');
    const seen = new Set();
    const result = [];
    for (const group of value.groups) {
      if (group?.remote || group?.primaryPath?.startsWith('remote-project:')) continue;
      if (!group || !Array.isArray(group.roots) || !group.roots.length) throw fail('INVALID_PROJECT_LIST');
      const paths = group.roots.map(root => normalizePath(root?.path)).sort();
      if (paths.some(path => !path || path.startsWith('remote-project:') || seen.has(path))) throw fail('INVALID_PROJECT_LIST');
      paths.forEach(path => seen.add(path));
      if (new Set(paths).size !== paths.length || (group.legacy !== true && (typeof group.id !== 'string' || !group.id))) throw fail('INVALID_PROJECT_LIST');
      const path = paths.includes(normalizePath(group.primaryPath)) ? normalizePath(group.primaryPath) : paths[0];
      const key = group.legacy === true ? `legacy:${path}` : `group:${group.id}`;
      if (result.some(project => project.key === key)) throw fail('INVALID_PROJECT_LIST');
      result.push({ key, name: group.name?.trim() || path.split('/').at(-1) || path, path, paths,
        binding: JSON.stringify([key, paths]), input: group.legacy === true ? { projectPath: path } : { groupId: group.id },
        get: group.legacy === true ? 'projectMemoryGet' : 'projectGroupMemoryGet',
        save: group.legacy === true ? 'projectMemorySave' : 'projectGroupMemorySave' });
    }
    return result.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.path.localeCompare(b.path));
  };
  const resolve = async project => {
    const current = (await projects()).find(item => item.key === project.key);
    if (!current || current.binding !== project.binding) throw fail('PROJECT_CHANGED');
    return current;
  };
  const verifySelection = async selection => {
    if (!normalizePath(selection?.projectPath)) throw fail('NO_PANEL_PROJECT');
    if (selection.sessionId) {
      const value = await call('sessionGet', { id: selection.sessionId, messageLimit: 1, contentLimit: 1 });
      const session = value?.session;
      if (!session || session.id !== selection.sessionId || session.source === 'remote' || session.remoteHostKey || session.remoteWorkspace ||
          normalizePath(session.projectPath) !== normalizePath(selection.projectPath)) throw fail('PANEL_CONTEXT_CHANGED');
    }
  };
  return {
    run, runConcurrent, projects: () => run(projects),
    resolveSession: sessionId => run(async () => {
      if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(sessionId) || sessionId.includes('..')) throw fail('PANEL_CONTEXT_UNAVAILABLE');
      const value = await call('sessionGet', { id: sessionId, messageLimit: 1, contentLimit: 1 });
      const session = value?.session;
      if (!session || session.id !== sessionId) throw fail('PANEL_CONTEXT_UNAVAILABLE');
      if (session.source === 'remote' || session.remoteHostKey || session.remoteWorkspace || session.projectPath?.startsWith('remote-project:')) throw fail('REMOTE_PROJECT');
      if (!session.projectPath) throw fail('NO_PANEL_PROJECT');
      return { sessionId, projectPath: normalizePath(session.projectPath) };
    }),
    current: selection => run(async () => {
      await verifySelection(selection);
      const all = await projects();
      const matches = all.filter(project => project.paths.includes(normalizePath(selection.projectPath)));
      if (matches.length !== 1) throw fail('PROJECT_CHANGED');
      return { projects: all, project: matches[0] };
    }),
    read: project => run(async () => {
      const target = await resolve(project);
      const value = snapshot(await call(target.get, target.input));
      await resolve(target);
      return { project: target, ...value };
    }, project.key),
    save: (basis, draft, options = {}) => {
      // Freeze the submitted payload before waiting on any other work.
      const entries = Array.isArray(draft) ? copy(draft) : null;
      return run(async () => {
        let attempted = false;
        try {
          const guard = () => { if (options.isCurrent && !options.isCurrent()) throw fail('PANEL_CONTEXT_CHANGED'); };
          guard();
          if (options.selection) await verifySelection(options.selection);
          const clean = cleanEntries(entries, basis.entries);
          const target = await resolve(basis.project);
          const current = snapshot(await call(target.get, target.input));
          if (current.stamp !== basis.stamp) throw fail('STALE_BASIS');
          await resolve(target);
          // Narrow the non-atomic whole-list save window with a second preflight read.
          if (snapshot(await call(target.get, target.input)).stamp !== basis.stamp) throw fail('STALE_BASIS');
          if (options.selection) await verifySelection(options.selection);
          guard();
          attempted = true;
          await call(target.save, { ...target.input, entries: clean });
          const after = snapshot(await call(target.get, target.input));
          await resolve(target);
          if (entryStamp(after.entries) !== entryStamp(clean)) throw fail('READ_BACK_MISMATCH');
          return { status: 'saved', basis: { project: target, ...after } };
        } catch (error) {
          return { status: attempted ? 'unverified' : 'failed', errorCode: MEMORY_ERRORS[error?.code] || HOST_CODES.has(error?.code) ? error.code : 'HOST_CALL_FAILED', errorStep: error?.step };
        }
      }, basis.project.key);
    },
    stop() { stopped = true; },
  };
}

function memoryMessage(error) {
  const code = error?.code;
  const step = ['sessionGet','projectGroupList','projectGroupMemoryGet','projectMemoryGet','projectGroupMemorySave','projectMemorySave'].includes(error?.step) ? error.step : '';
  return (MEMORY_ERRORS[code] ?? MEMORY_ERRORS.HOST_CALL_FAILED) + ((HOST_CODES.has(code) || step) ? ` [${HOST_CODES.has(code) ? code : 'HOST_CALL_FAILED'}${step ? ` · ${step}` : ''}]` : '');
}
export function createMemoryEditor(access, { context, reminder } = {}) {
  let state = { projects: [], projectKey: '', entries: [], recallIds: [], governance: {}, canGovern: false, loaded: false, busy: false, dirty: false, needsRefresh: false, error: '', message: '', following: !!context, pinned: !!reminder, highlightId: reminder?.memory?.id, listVersion: 0, governanceVersion: 0, changedIds: [], invalidCount: 0 };
  let basis = null; let selection = null; let stopped = false; let pendingFollow = false; let pendingMemoryChange = false; let checkedReminder = false;
  let baseline = new Map(), indices = new Map(), recall = new Set();
  const changed = new Set(), invalid = new Map(), deleted = new Set();
  const listeners = new Set();
  const publish = patch => { if (stopped) return; state = { ...state, changedIds: [], ...patch }; for (const listener of listeners) listener(state); };
  const validate = entry => {
    const issues = entryIssues(entry, baseline.get(entry.id));
    if (Object.keys(issues).length) invalid.set(entry.id, issues); else invalid.delete(entry.id);
  };
  const reset = entries => {
    baseline = new Map((basis?.entries ?? []).map(entry => [entry.id, entry]));
    indices = new Map(entries.map((entry, i) => [entry.id, i]));
    changed.clear(); invalid.clear(); deleted.clear();
    for (const entry of entries) validate(entry);
    return { listVersion: state.listVersion + 1, invalidCount: invalid.size, changedIds: [] };
  };
  const snapshotState = next => {
    basis = next;
    const entries = copy(next?.entries ?? []);
    const recallIds = Array.isArray(next?.recallIds) ? [...next.recallIds] : entries.filter(legacyCurrent).map(entry => entry.id);
    recall = new Set(recallIds);
    const governance = Object.fromEntries(entries.filter(entry => entry.governance).map(entry => [entry.id, entry.governance]));
    const canGovern = typeof access.govern === 'function' && (next?.backend === undefined || next.backend === 'json-file');
    return { entries, recallIds, governance, governanceVersion: state.governanceVersion + 1, canGovern, dirty: false, needsRefresh: false, ...reset(entries) };
  };
  const isCurrent = selected => {
    if (!context) return true;
    try {
      const current = context.get();
      return !!selected && current.projectPath === selected.projectPath && current.sessionId === selected.sessionId &&
        (selected.contextVersion === undefined || current.contextVersion === selected.contextVersion);
    } catch { return false; }
  };
  // 宿主 invoke 可能永不返回或失败：有界自动重试，让面板不必人工点「重新读取」才恢复内容。
  const LOAD_RETRY_DELAYS = [1500, 3000, 6000];
  let retryTimer = null, retryIndex = 0;
  const cancelRetry = () => { if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } };
  const scheduleRetry = () => {
    if (stopped || retryTimer || state.dirty || retryIndex >= LOAD_RETRY_DELAYS.length) return;
    const delay = LOAD_RETRY_DELAYS[retryIndex++];
    retryTimer = setTimeout(() => { retryTimer = null; if (!stopped && !state.dirty && !state.busy) void load(); }, delay);
    retryTimer?.unref?.();
  };
  const load = async key => {
    if (stopped || state.busy) return;
    publish({ busy: true, error: '', message: '' });
    try {
      const selected = context ? await (context.ready ? context.ready() : context.get()) : undefined;
      const current = context ? await access.current(selected) : null;
      const projects = current?.projects ?? await access.projects();
      const target = current?.project ?? projects.find(p => p.key === key) ?? (!context && !key ? projects[0] : null);
      if ((context || key) && !target) throw fail('PROJECT_CHANGED');
      if (reminder && target?.key !== reminder.projectKey) throw fail('REMINDER_CHANGED');
      const next = target ? await access.read(target) : null;
      if (stopped) return;
      if (reminder && (await access.current(selected)).project.key !== reminder.projectKey) throw fail('REMINDER_CHANGED');
      if (!isCurrent(selected)) throw fail('PANEL_CONTEXT_CHANGED');
      if (reminder && !checkedReminder) {
        const entry = next?.entries.find(e => e.id === reminder.memory.id);
        if (target?.key !== reminder.projectKey || !entry || entry.title !== reminder.memory.title || entry.content !== reminder.memory.content ||
            !(Array.isArray(next.recallIds) ? next.recallIds.includes(entry.id) : legacyCurrent(entry))) throw fail('REMINDER_CHANGED');
        checkedReminder = true;
      }
      selection = selected;
      publish({ projects, projectKey: target?.key ?? '', loaded: true, ...snapshotState(next) });
      retryIndex = 0; cancelRetry();
    } catch (error) {
      const cleared = context && !state.dirty && !isCurrent(selection) ? { loaded: false, projectKey: '', ...snapshotState(null) } : {};
      publish({ ...cleared, error: memoryMessage(error), needsRefresh: true });
      scheduleRetry();
    } finally {
      publish({ busy: false });
      if (pendingFollow) { pendingFollow = false; follow(); }
    }
  };
  function follow(hint) {
    if (stopped || !context) return;
    if (hint?.memoryChanged) pendingMemoryChange = true;
    if (state.busy) { pendingFollow = true; return; }
    const memoryChanged = pendingMemoryChange; pendingMemoryChange = false;
    if (isCurrent(selection) && state.loaded && !memoryChanged) return;
    if (state.dirty) publish({ needsRefresh: true, error: memoryChanged ? MEMORY_ERRORS.STALE_BASIS : MEMORY_ERRORS.PANEL_CONTEXT_CHANGED, message: '' });
    else { retryIndex = 0; void load(); }
  }
  const unsubscribeContext = context?.subscribe(follow);
  const editable = () => !stopped && !state.busy && state.loaded && !state.needsRefresh && !!basis;
  const writeOptions = () => ({ selection, isCurrent: () => !stopped && isCurrent(selection) });
  const edit = (entries, ids, structure = false) => {
    if (structure) indices = new Map(entries.map((entry, i) => [entry.id, i]));
    for (const id of ids) {
      const entry = entries[indices.get(id)], old = baseline.get(id);
      if (entry) validate(entry); else invalid.delete(id);
      if ((!entry && !old) || (entry && old && entry.title === old.title && entry.content === old.content)) changed.delete(id);
      else changed.add(id);
    }
    publish({ entries, recallIds: structure ? entries.filter(entry => !baseline.has(entry.id) || recall.has(entry.id)).map(entry => entry.id) : state.recallIds,
      dirty: changed.size > 0, invalidCount: invalid.size, changedIds: ids,
      listVersion: state.listVersion + (structure ? 1 : 0), message: '', error: '' });
  };
  return {
    getState: () => state,
    entry: id => state.entries[indices.get(id)],
    validation: id => invalid.get(id) ?? {},
    subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); },
    load,
    add() {
      if (!editable() || state.entries.length >= MAX_ENTRIES) return;
      const entry = { id: `knowstack-manual-${globalThis.crypto.randomUUID()}`, title: '', content: '' };
      edit([...state.entries, entry], [entry.id], true);
    },
    update(id, field, value) {
      if (!editable() || !['title', 'content'].includes(field) || typeof value !== 'string' || !indices.has(id)) return;
      const index = indices.get(id), previous = state.entries[index];
      if (baseline.has(id) && !recall.has(id)) return;
      if (previous[field] === value) return;
      const entries = state.entries.slice(); entries[index] = { ...previous, [field]: value };
      edit(entries, [id]);
    },
    remove(id) {
      if (!editable() || !indices.has(id) || !isCurrent(selection)) return;
      if (baseline.has(id)) deleted.add(id);
      edit(state.entries.filter(entry => entry.id !== id), [id], true);
    },
    async govern(action, id) {
      if (!editable() || state.dirty || !state.canGovern || !isCurrent(selection) || !indices.has(id)) return;
      const entry = state.entries[indices.get(id)];
      if (!(action === 'deprecate' && recall.has(id) || action === 'restore' && entry.governance?.status === 'deprecated')) return;
      const expected = action === 'restore' ? 'restored' : 'deprecated';
      publish({ busy: true, error: '', message: '' });
      try {
        const result = await access.govern(basis, action, id, writeOptions());
        if (result.status === expected && result.basis) {
          publish({ ...snapshotState(result.basis), message: action === 'restore' ? '已恢复记忆 · 回读验证成功' : '已弃用记忆 · 回读验证成功' });
        } else {
          const uncertain = result.status === 'unverified';
          publish({ error: `${memoryMessage({ code:result.errorCode, step:result.errorStep })}${uncertain ? ' 操作结果待确认，请重新读取并核对。' : ''}`,
            needsRefresh: true });
        }
      } catch (error) {
        publish({ error: error?.code ? memoryMessage(error) : '操作结果待确认，请重新读取并核对。', needsRefresh: true });
      } finally {
        publish({ busy: false });
        if (pendingFollow) { pendingFollow = false; follow(); }
      }
    },
    async save() {
      if (!editable() || !state.dirty || state.needsRefresh) return;
      if (invalid.size) { publish({ error: MEMORY_ERRORS.INVALID_ENTRIES }); return; }
      if (!isCurrent(selection)) { follow(); return; }
      publish({ busy: true, error: '', message: '' });
      try {
        const options = { ...writeOptions(), deletedIds: [...deleted] };
        const saveEntries = state.entries.map(({ id, title, content }) => ({ id, title, content }));
        let result = await access.save(basis, saveEntries, options);
        // 只有明确的写前拒绝才换凭证；相同修订与原文都核对成功后最多继续一次。
        if (result.status === 'failed' && ['READ_TOKEN_EXPIRED', 'STALE_BASIS'].includes(result.errorCode)) {
          const target = context ? (await access.current(selection)).project : basis.project;
          if (!isCurrent(selection) || target.key !== basis.project.key) throw fail('PANEL_CONTEXT_CHANGED');
          const fresh = await access.read(target);
          if ((fresh.revision ?? fresh.stamp) === (basis.revision ?? basis.stamp) && entryStamp(fresh.entries) === entryStamp(basis.entries)) {
            basis = fresh;
            result = await access.save(basis, saveEntries, options);
          }
        }
        if (result.status === 'saved') {
          publish({ ...snapshotState(result.basis), message: '已保存记忆 · 回读验证成功' });
        } else publish({ error: `${memoryMessage({code:result.errorCode,step:result.errorStep})}${result.status === 'unverified' ? ' 保存可能已发生，结果待确认。' : ''}`, needsRefresh: !['INVALID_ENTRIES', 'MEMORY_CAPACITY_EXCEEDED'].includes(result.errorCode) });
      } catch (error) { publish({ error: error?.code ? memoryMessage(error) : '保存结果待确认，请重新读取并核对，不要重复提交。', needsRefresh: true }); }
      finally {
        publish({ busy: false });
        if (pendingFollow) { pendingFollow = false; follow(); }
      }
    },
    stop() { stopped = true; cancelRetry(); unsubscribeContext?.(); listeners.clear(); },
  };
}
