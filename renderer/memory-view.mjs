import { createMemoryEditor } from './memory-editor.mjs';
import { mountMemoryEditor, MEMORY_CSS } from './memory-ui.mjs';
import { createViewClient } from './view-client.mjs';
import { THEME_CSS } from './theme.mjs';
import { mergeSnapshots, mergeWaits } from './ipc-stats.mjs';

// Timing diagnostics for the native-memory bridge. Collapsed by default and fetched lazily so an
// unused panel adds no bridge call and no layout shift; a host without the channel simply hides it.
const STATS_CSS = `.ks-stats{margin:12px 0 0;border:1px solid var(--border-color);border-radius:8px;background:var(--bg-elevated)}
.ks-stats>summary{cursor:pointer;padding:9px 12px;font-weight:600;color:var(--text-primary);list-style:none}
.ks-stats>summary::-webkit-details-marker{display:none}
.ks-stats>summary::before{content:'▸';display:inline-block;margin-right:6px;color:var(--text-secondary)}
.ks-stats[open]>summary::before{content:'▾'}
.ks-stats-body{padding:0 12px 12px;overflow-x:auto}
.ks-stats-note{margin:0 0 8px;color:var(--text-secondary);white-space:pre-wrap}
.ks-stats-actions{display:flex;gap:8px;margin:0 0 10px;flex-wrap:wrap}
.ks-stats-actions button{font:inherit;padding:4px 10px;cursor:pointer;border:1px solid var(--border-color);border-radius:6px;background:var(--bg-secondary);color:var(--text-primary)}
.ks-stats table{width:100%;border-collapse:collapse;font-size:12px;margin-bottom:10px}
.ks-stats caption{text-align:left;font-weight:600;padding:4px 0;color:var(--text-primary)}
.ks-stats th,.ks-stats td{padding:3px 6px;text-align:right;border-bottom:1px solid var(--border-color);white-space:nowrap}
.ks-stats th:first-child,.ks-stats td:first-child{text-align:left;white-space:normal;word-break:break-all}
.ks-stats thead th{color:var(--text-secondary);font-weight:500}
.ks-stats-json{width:100%;min-height:88px;font:11px/1.4 ui-monospace,monospace;color:var(--text-primary);background:var(--bg-secondary);border:1px solid var(--border-color);border-radius:6px;padding:6px;box-sizing:border-box}`;
const num = value => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : '—');
const int = value => (typeof value === 'number' && Number.isFinite(value) ? String(value) : '—');
const span = (since, until) => (typeof since === 'number' && typeof until === 'number' ? `${num(until - since)} ms` : '—');
const table = (doc, caption, columns, rows) => {
  const el = doc.createElement('table');
  const cap = doc.createElement('caption'); cap.textContent = caption; el.append(cap);
  const head = doc.createElement('thead'); const tr = doc.createElement('tr');
  for (const label of columns) { const th = doc.createElement('th'); th.textContent = label; tr.append(th); }
  head.append(tr); el.append(head);
  const body = doc.createElement('tbody');
  for (const row of rows) {
    const line = doc.createElement('tr');
    for (const cell of row) { const td = doc.createElement('td'); td.textContent = cell; line.append(td); }
    body.append(line);
  }
  el.append(body);
  return el;
};
function mountStats(bridge, doc) {
  const details = doc.createElement('details');
  details.className = 'ks-stats';
  const summary = doc.createElement('summary');
  summary.textContent = '调用耗时统计';
  const body = doc.createElement('div'); body.className = 'ks-stats-body';
  details.append(summary, body);
  let loaded = false; let busy = false;
  // 空态与错误态同样给出刷新入口，否则首次失败后即使折叠重开也无法重试。
  const note = (text, retryable = false) => {
    body.replaceChildren();
    const p = doc.createElement('p'); p.className = 'ks-stats-note'; p.textContent = text;
    body.append(p);
    if (!retryable) return;
    const actions = doc.createElement('div'); actions.className = 'ks-stats-actions';
    const refresh = doc.createElement('button'); refresh.type = 'button'; refresh.textContent = '刷新';
    refresh.onclick = () => { if (!busy) void load(); };
    actions.append(refresh); body.append(actions);
  };
  const render = data => {
    const merged = mergeSnapshots(data?.timings);
    const waits = mergeWaits(data?.waits);
    const poll = data?.poll ?? null;
    const readState = data?.readState ?? null;
    const log = data?.log ?? null;
    const logText = !log ? '未启用'
      : log.enabled ? `${log.path}（保留 ${int(log.lines)} 行）`
      : `${log.path}（写入不可用：${log.reason ?? 'unknown'}，仅保留内存）`;
    body.replaceChildren();
    if (!merged.count && !waits.count) { note('本次插件加载内还没有记录到原生记忆调用。等 Agent 调用记忆工具或手动保存后再展开查看。', true); return; }
    const actions = doc.createElement('div'); actions.className = 'ks-stats-actions';
    const refresh = doc.createElement('button'); refresh.type = 'button'; refresh.textContent = '刷新';
    const copy = doc.createElement('button'); copy.type = 'button'; copy.textContent = '复制 JSON';
    const json = doc.createElement('textarea'); json.className = 'ks-stats-json'; json.readOnly = true; json.setAttribute('aria-label', '调用耗时统计 JSON');
    const build = () => JSON.stringify({ ipc: merged, queueWaits: waits, timeoutStages: Object.fromEntries(timeoutStages), poll, readState, log, jobs: data?.jobs ?? null, blocked: data?.blocked ?? null }, null, 2);
    refresh.onclick = () => { if (!busy) void load(); };
    copy.onclick = async () => {
      try { await bridge.invoke('clipboard.writeText', { text: json.value }); copy.textContent = '已复制'; }
      catch { json.select(); copy.textContent = '请手动复制'; }
      setTimeout(() => { copy.textContent = '复制 JSON'; }, 2000);
    };
    actions.append(refresh, copy);
    const timeoutStages = new Map();
    for (const wait of data?.waits ?? []) if (wait.errorCode === 'BRIDGE_TIMEOUT' && ['queue_timeout', 'claimed_timeout'].includes(wait.phase)) {
      timeoutStages.set(wait.phase, (timeoutStages.get(wait.phase) ?? 0) + 1);
    }
    const timeoutRows = [...timeoutStages].map(([phase, count]) => ['timeoutStage', phase, int(count)]);
    json.value = build();
    body.append(actions,
      table(doc, '宿主桥调用（按通道）', ['通道', '次数', '总耗时 ms', '平均 ms', '最大 ms', '失败'],
        merged.byKey.map(a => [a.key, int(a.count), num(a.totalMs), num(a.avgMs), num(a.maxMs), int(a.failures)])),
      table(doc, '作业等待（排队 = 入队到被领取；执行 = 领取到结果返回）', ['操作', '次数', '排队平均 ms', '执行平均 ms', '总平均 ms', '排队最大 ms', '失败'],
        waits.byOperation.map(a => [a.operation, int(a.count), num(a.avgQueueMs), num(a.avgRunMs), num(a.avgMs), num(a.maxQueueMs), int(a.failures)])),
      waits.byStatus.length || waits.byErrorCode.length || timeoutRows.length
        ? table(doc, '失败明细（状态、安全错误码及超时阶段；不含正文）', ['类别', '值', '次数'],
            [...waits.byStatus.map(s => ['status', s.status, int(s.count)]), ...waits.byErrorCode.map(e => ['errorCode', e.errorCode, int(e.count)]), ...timeoutRows])
        : doc.createElement('p'),
      doc.createElement('hr'),
      table(doc, '汇总', ['指标', '值'], [
        ['桥调用次数 / 失败', `${int(merged.count)} / ${int(merged.failures)}`],
        ['桥调用总耗时 / 平均', `${num(merged.totalMs)} / ${num(merged.avgMs)} ms`],
        ['作业等待次数 / 失败', `${int(waits.count)} / ${int(waits.failures)}`],
        ['排队平均 / 最大', `${num(waits.avgQueueMs)} / ${num(waits.maxQueueMs)} ms`],
        ['执行平均 / 最大', `${num(waits.avgRunMs)} / ${num(waits.maxRunMs)} ms`],
        ['轮询（调用 / 空转 / 领取）', poll ? `${int(poll.calls)} / ${int(poll.idle)} / ${int(poll.claimed)}` : '—'],
        ['最近一次 Renderer 领取', poll?.lastClaimAt ? new Date(poll.lastClaimAt).toLocaleString() : '—'],
        ['最近读作业快照（未决 / 最近启动）', readState?.pendingReadJobs == null ? '—' : `${readState.pendingReadJobs} / ${readState.lastReadStartedAt ? new Date(readState.lastReadStartedAt).toLocaleString() : '—'}`],
        ['统计时间跨度', span(merged.since, merged.until)],
        ['当前排队作业 / 已阻断目标', `${int(data?.jobs)} / ${int(data?.blocked)}`],
        ['计时日志', logText],
      ]),
      json);
  };

  async function load() {
    if (busy) return; busy = true;
    note('正在读取调用统计…');
    try { render(await bridge.invoke('memory.stats')); }
    catch { note('当前宿主不支持调用统计通道，或插件未加载完成。这不影响记忆读写。', true); }
    finally { busy = false; }
  }
  details.addEventListener('toggle', () => { if (details.open && !loaded) { loaded = true; void load(); } });
  return details;
}
export async function bootMemoryView(bridge = globalThis.pluginBridge, doc = document) {
  const style=doc.createElement('style');style.textContent=MEMORY_CSS+THEME_CSS+STATS_CSS;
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
  const unmount=mountMemoryEditor(doc.getElementById('memory-root'),editor,()=>{},doc,{inline:true,modes:client.modes});
  const stats=mountStats(bridge,doc);
  // The editor owns the scroll region; diagnostics live below it so a long log never hides entries.
  (doc.getElementById('memory-root')??doc.body).append(stats);
  void editor.load();
  return {client,editor,stats,stop(){stopped=true;unmount();editor.stop();client.stop();stats.remove();unsubscribe?.();style.remove();themeStyle.remove();}};
}
if(globalThis.document?.getElementById('memory-root') && globalThis.pluginBridge){
  void bootMemoryView().then(view=>{globalThis.addEventListener('pagehide',()=>view.stop(),{once:true});}).catch(error=>{
    const text=document.createElement('p');text.id='boot-error';
    text.textContent=`项目记忆未能加载（${error?.code || 'BOOT_FAILED'}）。请重载插件并确认侧栏视图权限。`;
    document.getElementById('memory-root').append(text);
  });
}
