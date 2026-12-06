import { createMemoryEditor } from './memory-editor.mjs';
import { mountMemoryEditor, MEMORY_CSS } from './memory-ui.mjs';
import { createViewClient } from './view-client.mjs';
import { THEME_CSS } from './theme.mjs';
import { mergeSnapshots, mergeWaits, mergeOperations } from './ipc-stats.mjs';

const VIEW_CSS = `
.ks-dock{display:grid;grid-template-rows:auto minmax(0,1fr);height:100%;min-height:0;min-width:0;overflow:hidden}
.ks-dock-tabs{display:flex;gap:16px;padding:0 16px;border-bottom:1px solid var(--border-color);background:var(--bg-primary)}
.ks-dock-tab{position:relative;min-height:42px;padding:0 10px;border:0;background:transparent;color:var(--text-secondary);font:inherit;font-weight:600;cursor:pointer}
.ks-dock-tab:hover{color:var(--text-primary)}.ks-dock-tab[aria-selected=true]{color:var(--text-primary)}
.ks-dock-tab[aria-selected=true]::after{content:'';position:absolute;inset:auto 6px 0;height:2px;border-radius:2px 2px 0 0;background:var(--accent-color)}
.ks-dock :is(button,[tabindex]):focus-visible{outline:2px solid var(--accent-color);outline-offset:-2px}
.ks-dock-page{min-height:0;min-width:0;overflow:hidden}.ks-dock-page[hidden],.ks-stats [hidden]{display:none}
.ks-memory-page .km-docked .knowstack-editor header{padding:14px 16px 5px}.ks-memory-page .km-docked .knowstack-editor h2{margin:0;font-size:16px}
.ks-memory-page .km-project{margin-bottom:10px}.ks-memory-page .km-mode-panel{padding:9px 10px;margin-bottom:12px;gap:7px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-elevated)}
.ks-memory-page .km-docked .km-item{padding:10px;border-radius:10px}.ks-memory-page .km-docked .km-item input{padding:6px 8px}.ks-memory-page .km-docked .km-item textarea{min-height:90px}
.ks-memory-page .km-docked footer{background:var(--bg-primary)}
.ks-stats{height:100%;min-height:0;display:flex;flex-direction:column;color:var(--text-primary);font-size:13px;line-height:1.5}
.ks-stats-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 12px;padding:12px 16px;border-bottom:1px solid var(--border-color)}
.ks-stats-head h2{margin:0;font-size:16px;line-height:1.4}.ks-stats-actions{display:flex;gap:6px;flex-wrap:wrap}
.ks-stats-actions button{min-height:28px;padding:4px 8px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-elevated);color:inherit;font:inherit;cursor:pointer}
.ks-stats-actions button:hover:not(:disabled){background:var(--bg-tertiary)}.ks-stats-actions button:disabled{opacity:.5;cursor:default}
.ks-stats-body{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:12px 16px 16px}
.ks-stats-note{margin:0 0 10px;color:var(--text-secondary);overflow-wrap:anywhere}.ks-stats-note:empty{display:none}
.ks-stats-title{margin:4px 0 10px;font-size:14px;font-weight:600}
.ks-stats-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(110px,100%),1fr));gap:8px;margin:0 0 12px}
.ks-stats-metric{padding:8px 10px;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-elevated);overflow-wrap:anywhere}
.ks-stats-metric dt{font-size:11px;color:var(--text-secondary)}.ks-stats-metric dd{margin:3px 0 0;font-size:18px;font-weight:600;font-variant-numeric:tabular-nums}
.ks-stats-block{margin:0 0 10px;min-width:0;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-elevated)}
.ks-stats-block h3,.ks-stats-block summary{margin:0;padding:8px 10px;font-size:13px;font-weight:600;overflow-wrap:anywhere}.ks-stats-block summary{cursor:pointer}
.ks-stats-table{overflow:auto;overscroll-behavior-inline:contain;border-top:1px solid var(--border-color)}
.ks-stats table{width:100%;border-collapse:collapse;font-size:12px;font-variant-numeric:tabular-nums}.ks-stats table[data-wide]{min-width:420px}
.ks-stats th,.ks-stats td{padding:5px 8px;border-bottom:1px solid var(--border-color);text-align:right;overflow-wrap:anywhere}
.ks-stats th:first-child,.ks-stats td:first-child{text-align:left}.ks-stats thead th{color:var(--text-secondary);background:var(--bg-secondary);font-weight:500}
.ks-stats tr:last-child td{border-bottom:0}.ks-stats-json{display:block;width:calc(100% - 20px);min-height:110px;margin:0 10px 10px;padding:8px;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-secondary);color:inherit;font:11px/1.5 ui-monospace,monospace}
`;
function element(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const num = value => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—');
const int = value => (typeof value === 'number' && Number.isFinite(value) ? String(value) : '—');
const span = (since, until) => (typeof since === 'number' && typeof until === 'number' ? `${num(until - since)} ms` : '—');
const table = (doc, title, columns, rows) => {
  const section = element(doc, 'section', 'ks-stats-block');
  const viewport = element(doc, 'div', 'ks-stats-table');
  const el = doc.createElement('table'); el.setAttribute('aria-label', title);
  if (columns.length > 3) {
    el.dataset.wide = '';
    viewport.tabIndex = 0; viewport.setAttribute('role', 'region'); viewport.setAttribute('aria-label', title);
  }
  section.append(element(doc, 'h3', '', title), viewport); viewport.append(el);
  const head = doc.createElement('thead'); const tr = doc.createElement('tr');
  for (const label of columns) {
    const cell = element(doc, 'th', '', label); cell.scope = 'col'; tr.append(cell);
  }
  head.append(tr); el.append(head);
  const body = doc.createElement('tbody');
  for (const row of rows) {
    const line = doc.createElement('tr');
    for (const cell of row) { const td = doc.createElement('td'); td.textContent = cell; line.append(td); }
    body.append(line);
  }
  el.append(body);
  return section;
};

function mountStats(bridge, doc, page) {
  const stats = element(doc, 'div', 'ks-stats');
  const head = element(doc, 'div', 'ks-stats-head');
  const actions = element(doc, 'div', 'ks-stats-actions');
  const refresh = element(doc, 'button', '', '刷新'); refresh.type = 'button';
  const copy = element(doc, 'button', '', '复制 JSON'); copy.type = 'button'; copy.disabled = true;
  actions.append(refresh, copy); head.append(element(doc, 'h2', '', '调用耗时'), actions);
  const body = element(doc, 'div', 'ks-stats-body');
  const message = element(doc, 'p', 'ks-stats-note'); message.setAttribute('role', 'status');
  const content = element(doc, 'div'); body.append(message, content);
  stats.append(head, body); page.append(stats);
  let started = false, busy = false, disposed = false, copyTimer, exportPanel, json;
  refresh.onclick = () => { void load(); };
  copy.onclick = async () => {
    const field = json;
    if (!field || copy.disabled) return;
    clearTimeout(copyTimer);
    try {
      await bridge.invoke('clipboard.writeText', { text: field.value });
      if (!disposed && field === json) copy.textContent = '已复制';
    } catch {
      if (disposed || field !== json || page.hidden) return;
      exportPanel.open = true; field.select(); copy.textContent = '请手动复制';
    }
    if (!disposed && field === json) copyTimer = setTimeout(() => { copy.textContent = '复制 JSON'; }, 2000);
  };
  const render = data => {
    const merged = mergeSnapshots(Array.isArray(data?.timings) ? data.timings : []);
    const waits = mergeWaits(Array.isArray(data?.waits) ? data.waits : []);
    const { records: operations, ...operationStats } = mergeOperations(data?.operations);
    const poll = data?.poll ?? null;
    const readState = data?.readState ?? null;
    const log = data?.log ?? null;
    const logText = !log ? '未启用'
      : log.enabled ? `${log.path}（保留 ${int(log.lines)} 行）`
      : `${log.path}（写入不可用：${log.reason ?? 'unknown'}，仅保留内存）`;
    content.replaceChildren();
    json = null; exportPanel = null; copy.textContent = '复制 JSON'; clearTimeout(copyTimer);
    message.textContent = '';
    content.append(element(doc, 'h3', 'ks-stats-title', '当前 JSON 文件操作'));
    const metrics = element(doc, 'dl', 'ks-stats-metrics');
    for (const [label, value] of [['完整操作', int(operationStats.count)], ['成功', int(operationStats.successes)],
      ['成功 P50', `${num(operationStats.p50Ms)} ms`], ['成功 P95', `${num(operationStats.p95Ms)} ms`],
      ['明确失败', int(operationStats.failed)], ['明确失败率', `${num(operationStats.failureRate * 100)}%`],
      ['结果不明', int(operationStats.unverified)], ['已取消', int(operationStats.cancelled)]]) {
      const metric = element(doc, 'div', 'ks-stats-metric');
      metric.append(element(doc, 'dt', '', label), element(doc, 'dd', '', value)); metrics.append(metric);
    }
    content.append(metrics);
    if (!operations.length) content.append(element(doc, 'p', 'ks-stats-note', '暂无文件操作记录。产生 JSON 文件操作后可点击刷新。'));
    content.append(element(doc, 'p', 'ks-stats-note', '成功 P50/P95 仅统计成功的 total 记录。明确失败率为 failed / 全部 total；结果不明与取消单列。阶段可能重叠，不与 total 或其他阶段直接相加。'));
    if (operationStats.byOperation.length) content.append(table(doc, 'JSON 文件操作概览',
      ['操作 / 后端', '次数', '成功', '成功 P50 ms', '成功 P95 ms', '失败', '结果不明', '取消'],
      operationStats.byOperation.map(a => [`${a.operation} / ${a.backend}`, int(a.count), int(a.successes), num(a.p50Ms), num(a.p95Ms), int(a.failed), int(a.unverified), int(a.cancelled)])));
    if (operationStats.byPhase.length) content.append(table(doc, 'JSON 文件阶段',
      ['操作 / 阶段 / 后端', '次数', '成功平均 ms', '成功最大 ms', '失败', '结果不明', '取消'],
      operationStats.byPhase.map(a => [`${a.operation} / ${a.phase} / ${a.backend}`, int(a.count), num(a.avgMs), num(a.maxMs), int(a.failed), int(a.unverified), int(a.cancelled)])));
    if (operationStats.byStatus.length || operationStats.byErrorCode.length) content.append(table(doc, 'JSON 文件操作结果', ['类别', '值', '次数'],
      [...operationStats.byStatus.map(s => ['status', s.status, int(s.count)]), ...operationStats.byErrorCode.map(e => ['errorCode', e.errorCode, int(e.count)])]));
    content.append(element(doc, 'h3', 'ks-stats-title', '旧原生 IPC 历史'));
    content.append(element(doc, 'p', 'ks-stats-note', '以下为旧原生作业与宿主桥调用聚合，不能用于推算当前 JSON 文件操作的单次时延。'));
    if (!merged.count && !waits.count) content.append(element(doc, 'p', 'ks-stats-note', '暂无原生 IPC 历史记录。'));
    json = element(doc, 'textarea', 'ks-stats-json'); json.readOnly = true; json.setAttribute('aria-label', '调用耗时统计 JSON');
    const timeoutStages = new Map();
    for (const wait of Array.isArray(data?.waits) ? data.waits : []) if (wait?.errorCode === 'BRIDGE_TIMEOUT' && ['queue_timeout', 'claimed_timeout'].includes(wait.phase)) {
      timeoutStages.set(wait.phase, (timeoutStages.get(wait.phase) ?? 0) + 1);
    }
    const timeoutRows = [...timeoutStages].map(([phase, count]) => ['timeoutStage', phase, int(count)]);
    json.value = JSON.stringify({ operations, operationStats, ipc: merged, queueWaits: waits,
      timeoutStages: Object.fromEntries(timeoutStages), poll, readState, log,
      jobs: data?.jobs ?? null, blocked: data?.blocked ?? null }, null, 2);
    if (merged.byKey.length) content.append(table(doc, '原生 IPC 历史宿主桥调用', ['通道', '次数', '总耗时 ms', '平均 ms', '最大 ms', '失败'],
      merged.byKey.map(a => [a.key, int(a.count), num(a.totalMs), num(a.avgMs), num(a.maxMs), int(a.failures)])));
    if (waits.byOperation.length) content.append(table(doc, '原生 IPC 历史作业等待', ['操作', '次数', '排队平均 ms', '执行平均 ms', '总平均 ms', '排队最大 ms', '失败'],
      waits.byOperation.map(a => [a.operation, int(a.count), num(a.avgQueueMs), num(a.avgRunMs), num(a.avgMs), num(a.maxQueueMs), int(a.failures)])));
    if (waits.byStatus.length || waits.byErrorCode.length || timeoutRows.length) content.append(table(doc, '原生 IPC 历史状态与失败明细', ['类别', '值', '次数'],
      [...waits.byStatus.map(s => ['status', s.status, int(s.count)]), ...waits.byErrorCode.map(e => ['errorCode', e.errorCode, int(e.count)]), ...timeoutRows]));
    content.append(table(doc, '诊断汇总', ['指标', '值'], [
      ['JSON 文件阶段 / 完整操作', `${int(operationStats.recordCount - operationStats.count)} / ${int(operationStats.count)}`],
      ['JSON 统计时间跨度', span(operationStats.since, operationStats.until)],
      ['桥调用次数 / 失败', `${int(merged.count)} / ${int(merged.failures)}`],
      ['桥调用总耗时 / 平均', `${num(merged.totalMs)} / ${num(merged.avgMs)} ms`],
      ['作业等待次数 / 失败', `${int(waits.count)} / ${int(waits.failures)}`],
      ['排队平均 / 最大', `${num(waits.avgQueueMs)} / ${num(waits.maxQueueMs)} ms`],
      ['执行平均 / 最大', `${num(waits.avgRunMs)} / ${num(waits.maxRunMs)} ms`],
      ['轮询（调用 / 空转 / 领取）', `${int(poll?.calls)} / ${int(poll?.idle)} / ${int(poll?.claimed)}`],
      ['最近一次 Renderer 领取', poll?.lastClaimAt ? new Date(poll.lastClaimAt).toLocaleString() : '—'],
      ['当前排队作业 / 已阻断目标', `${int(data?.jobs)} / ${int(data?.blocked)}`],
      ['最近读作业快照（未决 / 最近启动）', readState?.pendingReadJobs == null ? '—' : `${int(readState.pendingReadJobs)} / ${span(readState.lastReadStartedAt, readState.observedAt)}`],
      ['原生 IPC 历史时间跨度', span(merged.since, merged.until)],
      ['计时日志', logText],
    ]));
    exportPanel = element(doc, 'details', 'ks-stats-block');
    exportPanel.append(element(doc, 'summary', '', '查看 JSON'), json); content.append(exportPanel);
  };

  async function load() {
    if (busy || disposed) return;
    busy = true; refresh.disabled = copy.disabled = true; message.textContent = '正在读取调用统计…';
    try {
      const data = await bridge.invoke('memory.stats');
      if (!disposed) render(data);
    } catch {
      if (!disposed) message.textContent = json ? '刷新失败，仍显示上次读取的数据。' : '无法读取调用统计，请刷新重试。';
    } finally {
      if (!disposed) { busy = false; refresh.disabled = false; copy.disabled = !json; }
    }
  }
  return {
    show() { if (!started) { started = true; void load(); } },
    stop() { disposed = true; clearTimeout(copyTimer); },
  };
}
export async function bootMemoryView(bridge = globalThis.pluginBridge, doc = document) {
  const style=doc.createElement('style');style.textContent=MEMORY_CSS+THEME_CSS+VIEW_CSS;
  const themeStyle=doc.createElement('style');themeStyle.id='knowstack-host-theme';doc.head.append(style,themeStyle);
  let stopped=false,appearanceChanged=false,unsubscribe;
  const apply=appearance=>{
    if(stopped)return;
    const base=appearance?.base==='dark'?'dark':'light';
    doc.documentElement.dataset.base=base;doc.documentElement.dataset.theme=base;
    doc.documentElement.lang=appearance?.locale || 'zh-CN';
    themeStyle.textContent=typeof appearance?.pluginTheme?.css==='string'?appearance.pluginTheme.css:'';
  };
  apply({base:doc.defaultView?.matchMedia?.('(prefers-color-scheme: dark)').matches?'dark':'light'});
  try { unsubscribe=bridge.on?.('appearance:changed',value=>{appearanceChanged=true;apply(value);}); } catch {}
  // Appearance is independent of memory data: do not keep the page blank for it.
  void Promise.resolve().then(()=>bridge.invoke('app.getAppearance')).then(value=>{if(!appearanceChanged)apply(value);}).catch(()=>{});
  const client=createViewClient(bridge);
  const editor=createMemoryEditor(client.access,{context:client.context});
  const dock = element(doc, 'div', 'ks-dock');
  const tabList = element(doc, 'div', 'ks-dock-tabs');
  tabList.setAttribute('role', 'tablist'); tabList.setAttribute('aria-label', '项目记忆面板');
  const pages = [['memory', '记忆'], ['stats', '耗时']].map(([key, label]) => {
    const tab = element(doc, 'button', 'ks-dock-tab', label); tab.type = 'button';
    tab.id = `ks-dock-tab-${key}`; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', `ks-dock-page-${key}`);
    const page = element(doc, 'section', `ks-dock-page ks-${key}-page`);
    page.id = `ks-dock-page-${key}`; page.setAttribute('role', 'tabpanel'); page.setAttribute('aria-labelledby', tab.id);
    tabList.append(tab); return { tab, page };
  });
  const memoryPage = pages[0].page;
  const statsPage = pages[1].page; statsPage.tabIndex = 0;
  dock.append(tabList, memoryPage, statsPage);
  (doc.getElementById('memory-root') ?? doc.body).append(dock);
  const unmount = mountMemoryEditor(memoryPage, editor, () => {}, doc, {
    inline: true, modes: client.modes, onConfirmationChange: open => { tabList.inert = open; },
  });
  const stats = mountStats(bridge,doc,statsPage);
  const select = index => {
    if (memoryPage.querySelector('.knowstack-confirm-backdrop')) return false;
    pages.forEach(({ tab, page }, position) => {
      const selected = index === position;
      page.hidden = !selected;
      tab.setAttribute('aria-selected', String(selected)); tab.tabIndex = selected ? 0 : -1;
    });
    client.setActive(index === 0);
    if (index === 1) stats.show();
    return true;
  };
  pages.forEach(({ tab }, index) => {
    tab.addEventListener('click', () => select(index));
    tab.addEventListener('keydown', event => {
      const target = { ArrowLeft: 1-index, ArrowRight: 1-index, Home: 0, End: 1 }[event.key];
      if (!Number.isInteger(target)) return;
      event.preventDefault();
      if (select(target)) pages[target].tab.focus();
    });
  });
  select(0);
  void editor.load();
  return {client,editor,stop(){stopped=true;stats.stop();unmount();editor.stop();client.stop();dock.remove();unsubscribe?.();style.remove();themeStyle.remove();}};
}
if(globalThis.document?.getElementById('memory-root') && globalThis.pluginBridge){
  void bootMemoryView().then(view=>{globalThis.addEventListener('pagehide',()=>view.stop(),{once:true});}).catch(error=>{
    const text=document.createElement('p');text.id='boot-error';
    text.textContent=`项目记忆未能加载（${error?.code || 'BOOT_FAILED'}）。请重载插件并确认侧栏视图权限。`;
    document.getElementById('memory-root').append(text);
  });
}
