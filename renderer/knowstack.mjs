import React from 'react';
import { runNativeJob } from './native-memory.mjs';
import { unwrapResult, STATUS_LABELS } from './receipt-state.mjs';
import { createProjectController } from './project-controls.mjs';
import { installSettingsEntry, SETTINGS_CSS } from './settings-ui.mjs';
import { createMemoryAccess } from './memory-editor.mjs';
import { createServiceMemoryAccess } from './service-memory-access.mjs';
import { installMemoryEntry, MEMORY_CSS } from './memory-ui.mjs';
import { makeOutdatedCard, makeOutdatedEntry, createReminderEditor, OUTDATED_CSS } from './outdated-ui.mjs';
import { THEME_CSS } from './theme.mjs';
const VERSION = '0.9.20';
// 领取失败后稍作等待；正常空队列由 next 的长轮询控制节奏。
const POLL_RETRY_MS = 300;
const h = React.createElement;
let runtime;

export function makeCard(pi, call, projectController) {
  return function MemoryCard(props) {
    const initial = unwrapResult(props.toolResult);
    const [state, setState] = React.useState(initial);
    const [mode, setMode] = React.useState(null);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const [modeError, setModeError] = React.useState('');
    const [reviewError, setReviewError] = React.useState('');
    const review = React.useRef(null);
    const batchId = initial?.batchId;
    React.useEffect(() => { setState(initial); }, [props.toolResult]);
    React.useEffect(() => {
      let cancelled = false;
      setMode(null); setModeError('');
      if (initial?.status === 'searched' || props.toolStatus !== 'success' || !props.sessionId || (initial?.sessionId && initial.sessionId !== props.sessionId)) return () => { cancelled = true; };
      const refresh = () => call('mode', { sessionId: props.sessionId, action: 'get' }).then(v => {
        if (!cancelled) { setMode(typeof v?.autoSave === 'boolean' ? v.autoSave : null); setModeError(typeof v?.autoSave === 'boolean' ? '' : '无法核对项目开关，请重新读取。'); }
      }).catch(() => { if (!cancelled) { setMode(null); setModeError('无法读取项目开关，请检查会话归属和权限。'); } });
      void refresh();
      let signature;
      const unsubscribe = projectController?.subscribe(value => {
        const next = JSON.stringify([value.autoSave, value.projects]);
        if (signature !== undefined && signature !== next) void refresh();
        signature = next;
      });
      return () => { cancelled = true; unsubscribe?.(); };
    }, [props.sessionId, props.toolStatus, initial?.sessionId]);
    React.useEffect(() => {
      if (!batchId || props.toolStatus !== 'success' || !props.sessionId || (initial?.sessionId && initial.sessionId !== props.sessionId)) return;
      const scope = { cancelled: false, version: 0, status: state?.status, timer: null, pending: null, writing: false };
      review.current = scope;
      setBusy(false); setReviewError('');
      const waiting = () => ['awaiting_review', 'saving'].includes(scope.status);
      const clearTimer = () => { clearTimeout(scope.timer); scope.timer = null; };
      const schedule = () => {
        if (scope.cancelled || scope.pending || scope.writing || scope.timer !== null || !waiting()) return;
        scope.timer = setTimeout(() => { scope.timer = null; void refresh(); }, 1000);
        scope.timer.unref?.();
      };
      const refresh = () => {
        if (scope.cancelled || scope.writing || !waiting()) return;
        if (scope.pending) return scope.pending;
        clearTimer();
        const version = scope.version;
        scope.pending = Promise.resolve().then(() => call('review', { batchId, sessionId: props.sessionId, action: 'get' })).then(value => {
          if (!value || typeof value.status !== 'string') throw new Error('Review status unavailable');
          if (!scope.cancelled && version === scope.version) {
            scope.status = value.status; setState(value); setReviewError('');
          }
        }).catch(() => {
          if (!scope.cancelled && version === scope.version) setReviewError('审核状态暂时无法查询，将继续重试；也可重试查询。');
        }).finally(() => { scope.pending = null; schedule(); });
        return scope.pending;
      };
      Object.assign(scope, { schedule, refresh, clearTimer });
      schedule();
      return () => {
        scope.cancelled = true; scope.version++; clearTimer();
        if (review.current === scope) review.current = null;
      };
    }, [batchId, props.sessionId, props.toolStatus, initial?.sessionId]);
    React.useEffect(() => {
      const scope = review.current;
      if (!scope) return;
      scope.status = state?.status;
      if (['awaiting_review', 'saving'].includes(scope.status)) scope.schedule();
      else scope.clearTimer();
    }, [batchId, props.sessionId, props.toolStatus, state?.status]);
    const act = async action => {
      const scope = review.current;
      if (busy || !scope || scope.cancelled || scope.writing) return;
      // 使审批前发出的查询失效，迟到的回执不能覆盖审批结果。
      scope.writing = true; scope.version++; scope.clearTimer();
      setBusy(true); setError(''); setReviewError('');
      try {
        const value = await call('review', { batchId, sessionId: props.sessionId, action });
        if (!scope.cancelled) { scope.status = value?.status; setState(value); }
      } catch { if (!scope.cancelled) setError('操作未确认，请检查原生记忆后再决定；不要重复提交。'); }
      finally {
        scope.writing = false;
        if (!scope.cancelled) { setBusy(false); scope.schedule(); }
      }
    };
    const toggle = async () => {
      if (busy || mode === null) return;
      setBusy(true); setError('');
      try { setMode((await call('mode', { sessionId: props.sessionId, action: 'set', autoSave: !mode })).autoSave); }
      catch { setError('开关未能保存；当前模式没有确认改变。'); }
      finally { setBusy(false); }
    };
    if (initial?.sessionId && initial.sessionId !== props.sessionId) return h('p', { role: 'alert' }, '记忆结果与当前会话不匹配。');
    if (props.toolStatus === 'running') return h('div', { className: 'knowstack-memory', role: 'status' }, '知栈：正在核对原生项目记忆…');
    if (props.toolStatus === 'error') return h('div', { className: 'knowstack-memory', role: 'alert' }, '知栈：操作未完成；没有成功回执，请勿重复写入。');
    const data = state ?? initial;
    if (!data || (data.status === 'skipped' && !(data.skipped ?? []).some(x => x.reason === 'existing_topic'))) return null;
    const items = data.status === 'awaiting_review' ? data.items : data.status === 'searched' ? data.entries ?? [] : data.saved ?? [];
    return h('section', { className: 'knowstack-memory', 'aria-label': '知栈项目记忆' },
      h('div', { className: 'knowstack-head' },
        h('strong', null, '知栈'),
        h('span', { role: 'status', 'data-state': data.status }, STATUS_LABELS[data.status] ?? '操作状态待确认')),
      data.status === 'read' ? h('p', null, `已完整读取 ${data.entries?.length ?? 0} 条；只提炼尚未被覆盖的新结论。`) : null,
      data.status === 'searched' ? h('p', null, `匹配 ${data.matchedCount ?? 0} 条 / 项目共 ${data.totalEntries ?? 0} 条；当前展示 ${data.returnedCount ?? 0} 条${data.hasMore ? '，还有更多匹配，可提高 limit 或缩小查询范围' : ''}。未命中不代表项目记忆为空。`) : null,
      ...items.map((item, index) => h('div', { className: 'knowstack-item', key: item.id ?? index }, h('strong', null, item.title), h('p', null, `${item.content}${item.contentTruncated ? '（内容已截断；需要完整内容时请调用 read_memory）' : ''}`))),
      data.status === 'searched' && data.hasMore ? h('p', null, '还有更多匹配结果；可提高 limit 或缩小查询范围。') : null,
      data.status === 'searched' && data.truncatedResults ? h('p', null, '结果因单条目或响应大小限制被省略/裁剪；需要完整清单或正文时请调用 read_memory。') : null,
      (data.skipped ?? []).some(x => x.reason === 'existing_topic') ? h('p', null, '已有同主题记忆。事实变化请按原 ID 修改，不要追加冲突条目。') : null,
      data.status === 'updated' ? h('p', null, `已更新 ${data.updated?.length ?? 0} 条原有记忆，ID 保持不变。`) : null,
      data.status === 'deleted' ? h('p', null, `已删除 ${data.deleted?.length ?? 0} 条经证据确认的旧记忆。`) : null,
      data.errorCode ? h('p', { role: 'alert' }, `状态码：${data.errorCode}${data.errorStep ? ` · ${data.errorStep}` : ''}。${data.status === 'read' || initial?.entries ? '读取未确认。' : '操作未完成或结果待确认。'}请核对原生记忆。`) : null,
      data.status === 'awaiting_review' ? h('div', { className: 'knowstack-actions' },
        h('button', { type: 'button', disabled: busy, onClick: () => act('approve') }, busy ? '处理中…' : '保存这些记忆'),
        h('button', { type: 'button', disabled: busy, onClick: () => act('reject') }, '不保存')) : null,
      data.status !== 'searched' ? h('label', { className: 'knowstack-mode' },
        h('input', { type: 'checkbox', checked: mode === true, disabled: busy || mode === null, onChange: toggle }), '本项目自动保存') : null,
      data.status !== 'searched' ? h('small', null, mode === null ? (modeError ? '自动保存状态未确认，未判定为关闭。' : '正在核对项目自动保存状态…') : mode === true ? '已开启：只自动保存长期有效的新知识；修改始终可用，模型删除由独立开关控制。' : '已关闭：新记忆需确认；修改始终可用，模型删除由独立开关控制。') : null,
      error || modeError ? h('p', { role: 'alert' }, error || modeError) : null,
      reviewError && ['awaiting_review', 'saving'].includes(data.status) ? h('div', null,
        h('p', { role: 'alert' }, reviewError),
        h('button', { type: 'button', disabled: busy, onClick: () => review.current?.refresh() }, '重试查询')) : null);
  };
}

export async function onLoad(pi) {
  onUnload();
  const state = { stopped: false, polling: false, activeJobs: 0, disposers: [], timer: null };
  runtime = state;
  const dispatch = (method, args) => pi.dispatch('plugin.call', { method, args });
  const { lease } = await dispatch('connect', { version: VERSION });
  if (state.stopped) return;
  const call = (method, args = {}) => {
    if (state.stopped) return Promise.reject(new Error('Plugin unloaded'));
    return dispatch(method, { ...args, lease });
  };
  let projectController;
  const memoryAccess = createMemoryAccess(globalThis.piDesktop);
  state.disposers.push(() => memoryAccess.stop());
  const reminderEditor = globalThis.document ? createReminderEditor(pi, createServiceMemoryAccess(call)) : null;
  state.disposers.push(() => reminderEditor?.stop());
  if (globalThis.document) {
    projectController = createProjectController({ bridge: globalThis.piDesktop, call });
    state.disposers.push(() => projectController.stop());
    state.disposers.push(installSettingsEntry(pi, projectController, document, VERSION));
  }
  const component = makeCard(pi, call, projectController);
  state.disposers.push(pi.ui.injectStyle(`
.knowstack-memory{border-left:3px solid #315dab;padding:10px 14px;margin:8px 0;font:inherit;color:inherit;max-width:72ch;overflow-wrap:anywhere}
.knowstack-head{display:flex;gap:12px;align-items:baseline;flex-wrap:wrap}.knowstack-head span{font-size:.85em;opacity:.85}
.knowstack-item{margin-top:12px}.knowstack-item p{white-space:pre-wrap;margin:4px 0 10px;line-height:1.6}
.knowstack-actions{display:flex;gap:10px;margin:12px 0}.knowstack-actions button{font:inherit;padding:5px 12px;cursor:pointer}
.knowstack-actions button:focus-visible,.knowstack-mode input:focus-visible{outline:2px solid #315dab;outline-offset:3px}
.knowstack-mode{display:flex;align-items:center;gap:6px;margin-top:12px}.knowstack-memory small{display:block;opacity:.75;margin-top:5px}
.knowstack-head [data-state=saved]{color:#25745a}.knowstack-head [data-state=unverified]{color:#9b6a16}
${SETTINGS_CSS}
${MEMORY_CSS}
${OUTDATED_CSS}
${THEME_CSS}
`));
  for (const toolName of ['read_memory', 'search_memory', 'remember', 'update_memory', 'delete_memory']) state.disposers.push(pi.slots.register({ slot: 'toolCard', toolName, component }));
  const openReminder = (target, onClose) => {
    if (!reminderEditor) throw new Error('Renderer document unavailable');
    return reminderEditor.open(target, onClose);
  };
  state.disposers.push(pi.slots.register({ slot: 'toolCard', toolName: 'report_outdated_memory', component: makeOutdatedCard(React, call, openReminder) }));
  state.disposers.push(pi.slots.register({ slot: 'entryExtra', component: makeOutdatedEntry(React, call, openReminder) }));
  const lanePath = value => {
    const path = String(value ?? '').replaceAll('\\\\', '/').replace(/\/+$/, '');
    return /^[a-z]:\//i.test(path) ? path.toLowerCase() : path;
  };
  const jobLane = job => {
    if (job.operation === 'session') return `session:${job.sessionId}`;
    if (job.binding?.identity) return `${job.binding.kind}:${lanePath(job.binding.identity)}`;
    if (job.projectGroupId) return `${job.projectGroupLegacy === true ? 'legacy' : 'group'}:${lanePath(job.projectGroupId)}`;
    return `path:${lanePath(job.projectPath)}`;
  };
  const schedule = delay => {
    if (state.stopped || state.polling || state.timer !== null) return;
    state.timer = setTimeout(() => { state.timer = null; void poll(); }, delay);
    state.timer.unref?.();
  };
  const poll = async () => {
    if (state.stopped || state.polling) return;
    state.polling = true;
    state.timer = null;
    let failed = false;
    try {
      while (!state.stopped) {
        const job = await call('next', { waitMs: 1000 });
        if (!job || state.stopped) break;
        state.activeJobs += 1;
        void (async () => {
          let result;
          try {
            const task = () => runNativeJob(globalThis.piDesktop, job, { isStopped: () => state.stopped, authorize: async job => {
              const auth = await call('authorize', { id: job.id });
              if (!auth?.allowed) throw Object.assign(new Error(auth?.errorCode || 'AUTHORIZATION_FAILED'), { code: auth?.errorCode || 'AUTHORIZATION_FAILED' });
              return true;
            } });
            const readOnly = ['session', 'read'].includes(job.operation);
            result = readOnly && !job.serial
              ? await memoryAccess.runConcurrent(task)
              : await memoryAccess.run(task, jobLane(job));
          } catch (error) {
            // 读取没有副作用：保留真实错误码回报，避免主服务空等到 30 秒才判超时。
            // 写入既不重放也不伪造结果；但无论哪种作业都必须走到下面的 finally 释放名额。
            if (['session', 'read'].includes(job.operation)) {
              const code = /^[A-Z_]{1,64}$/.test(error?.code) ? error.code : 'RENDERER_JOB_FAILED';
              result = { status: 'failed', saved: [], skipped: [], errorCode: code };
            }
          } finally {
            state.activeJobs -= 1;
            schedule(0);
          }
          // 回报放在 finally 之后：失败回执也必须送达，否则该作业会占着在途名额直到超时。
          if (result && !state.stopped) await call('report', { id: job.id, result }).catch(() => {});
        })();
      }
    } catch { failed = true; /* 领取失败只重试领取，不重放作业。 */ }
    finally {
      state.polling = false;
      if (!state.stopped) schedule(failed ? POLL_RETRY_MS : 0);
    }
  };
  void poll();
}
export function onUnload() {
  if (!runtime) return;
  runtime.stopped = true; clearTimeout(runtime.timer);
  for (const dispose of runtime.disposers) if (typeof dispose === 'function') dispose();
  runtime = null;
}
