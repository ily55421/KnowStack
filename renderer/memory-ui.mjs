import { createMemoryEditor } from './memory-editor.mjs';
import { connectPanelContext } from './panel-context.mjs';
import { MAX_ENTRIES, TITLE_LIMIT, CONTENT_LIMIT } from '../memory-rules.mjs';

export const MEMORY_CSS = `
.knowstack-memory-entry .work-panel-launcher-icon svg{display:block;width:15px;height:15px;flex:none}
.knowstack-editor-backdrop{position:fixed;inset:0;display:grid;place-items:center;padding:24px;box-sizing:border-box;background:rgba(20,46,65,.32);pointer-events:auto}
.knowstack-editor{width:min(790px,100%);max-height:calc(100dvh - 48px);display:flex;flex-direction:column;box-sizing:border-box;border:1px solid var(--border-color,#d7e6ef);border-radius:20px;background:var(--bg-elevated,#f7fbff);color:var(--text-primary,#193a51);box-shadow:0 24px 80px #102c4c33;font-family:inherit;font-size:14px;line-height:1.5;overflow:hidden}
.knowstack-editor header{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:22px 24px 14px}.knowstack-editor h2{font-size:20px;margin:0 0 8px;font-weight:650}.knowstack-editor p{margin:0;line-height:1.6;color:var(--text-secondary,#527089);font-size:13px}.knowstack-editor button,.knowstack-editor input,.knowstack-editor textarea,.knowstack-editor select{font:inherit;color:inherit;box-sizing:border-box}.knowstack-editor button{cursor:pointer}.knowstack-editor button:disabled{cursor:default;opacity:.5}.knowstack-editor :is(button,input,textarea,select):focus-visible{outline:2px solid #1689bf;outline-offset:3px}.knowstack-editor .km-close{background:transparent;border:0;padding:0 5px;font-size:24px;line-height:1.2}
.knowstack-editor .km-body{padding:0 24px;overflow-y:auto;overscroll-behavior:contain;min-height:0}.knowstack-editor .km-project{display:flex;flex-direction:column;gap:5px;margin-bottom:16px}.knowstack-editor select{width:100%;padding:8px 10px;background:var(--bg-secondary,#eaf3fb);border:1px solid var(--border-color,#d7e6ef);border-radius:8px}.knowstack-editor .km-path{font-size:12px;color:var(--text-secondary,#527089);overflow-wrap:anywhere}.knowstack-editor .km-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:14px 0}.knowstack-editor .km-tools{display:flex;gap:16px}.knowstack-editor .km-link{border:0;background:transparent;padding:4px 0;color:var(--text-secondary,#376586)}.knowstack-editor .km-list{display:flex;flex-direction:column;gap:12px;margin:0 0 18px;padding:0;list-style:none}.knowstack-editor .km-item{padding:10px 12px;background:var(--bg-secondary,#edf5fb);border:1px solid var(--border-color,#d7e6ef);border-radius:13px}.knowstack-editor .km-item-head{display:flex;align-items:center;gap:10px;margin-bottom:8px}.knowstack-editor .km-number{flex:none;color:var(--text-secondary,#376586);font-size:12px;min-width:23px;text-align:center}.knowstack-editor :is(input,textarea){width:100%;min-width:0;border:1px solid transparent;border-radius:10px;padding:10px 12px;background:var(--bg-tertiary,#dceef8);line-height:1.5}.knowstack-editor textarea{display:block;resize:vertical;min-height:100px;max-height:320px}.knowstack-editor .km-delete{flex:none;border:0;background:transparent;color:var(--text-secondary,#527089);padding:6px;font-size:18px}.knowstack-editor .km-empty{padding:22px 0}.knowstack-editor .km-error{color:var(--text-primary,#9e382d);background:var(--bg-secondary,#fff1ec);padding:10px 12px;border-left:3px solid #b75748;margin-bottom:16px;white-space:pre-wrap}.knowstack-editor footer{padding:16px 24px 22px;display:flex;flex-direction:column;gap:12px}.knowstack-editor .km-footer-row{display:flex;justify-content:space-between;align-items:center;gap:12px}.knowstack-editor .km-status{font-size:12px;color:var(--text-secondary,#527089)}.knowstack-editor .km-buttons{display:flex;gap:10px;flex:none}.knowstack-editor .km-cancel{border:0;background:transparent;padding:8px 10px}.knowstack-editor .km-save{border:0;background:#117bb4;color:white;border-radius:10px;padding:8px 16px}
.knowstack-confirm-backdrop{position:fixed;inset:0;display:grid;place-items:center;padding:20px;box-sizing:border-box;background:rgba(20,46,65,.3)}.knowstack-memory-confirm{width:min(410px,100%);max-height:calc(100dvh - 40px);overflow:auto;box-sizing:border-box;padding:22px;border:1px solid var(--border-color,#d7e6ef);border-radius:16px;background:var(--bg-elevated,#f7fbff);color:var(--text-primary,#193a51);box-shadow:0 18px 60px #102c4c33;font:inherit}.knowstack-memory-confirm h3{margin:0 0 12px;font-size:17px}.knowstack-memory-confirm p{margin:0 0 20px;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}.knowstack-memory-confirm .km-confirm-actions{display:flex;justify-content:flex-end;gap:10px}.knowstack-memory-confirm button{font:inherit;cursor:pointer;padding:8px 14px;border:1px solid var(--border-color,#d7e6ef);border-radius:9px;color:inherit;background:var(--bg-secondary,#eaf3fb)}.knowstack-memory-confirm .km-confirm-accept{border-color:transparent;background:#117bb4;color:white}.knowstack-memory-confirm button:focus-visible{outline:2px solid #1689bf;outline-offset:3px}
.knowstack-editor .km-highlight{border-color:#b78320;box-shadow:inset 3px 0 #b78320}.knowstack-editor .km-highlight::before{content:'疑似过时 · 请核对后处理';display:block;color:var(--text-primary,#735012);font-size:12px;margin-bottom:8px}.knowstack-editor .km-body{overflow-wrap:anywhere}
@media(max-width:480px){.knowstack-editor-backdrop{padding:10px}.knowstack-editor{max-height:calc(100dvh - 20px);border-radius:15px}.knowstack-editor header{padding:18px 16px 12px}.knowstack-editor .km-body{padding:0 16px}.knowstack-editor footer{padding:14px 16px 18px}.knowstack-editor .km-footer-row{align-items:flex-start;flex-direction:column}.knowstack-editor .km-buttons{align-self:flex-end}.knowstack-editor .km-item{padding:8px}.knowstack-editor .km-item-head{gap:5px}}
.knowstack-editor-backdrop.km-docked{position:relative;inset:auto;display:flex;align-items:flex-start;padding:0;background:none;height:100%;min-height:0;pointer-events:auto}.km-docked .knowstack-editor{width:100%;height:auto;max-height:100%;border:0;border-radius:0;box-shadow:none;background:var(--bg-primary,var(--bg-elevated,#f7fbff));font-size:13px}.km-docked .knowstack-editor header{padding:16px 16px 12px;flex:none}.km-docked .knowstack-editor h2{font-size:16px;margin-bottom:4px}.km-docked .km-body{padding:0 16px;flex:initial}.km-docked .km-close,.km-docked .km-cancel{display:none}.km-docked .knowstack-editor footer{padding:12px 16px;gap:8px;flex:none;border-top:1px solid var(--border-color,#d7e6ef)}.km-docked .km-footer-row{flex-direction:row;align-items:center;flex-wrap:wrap;gap:8px}.km-docked .km-buttons{margin-left:auto;align-self:center}.km-docked .km-item{border-radius:8px;padding:8px}.km-docked .km-item-head{gap:6px}.km-docked .km-number{display:none}.km-docked .km-item input{padding:6px 8px;font-weight:600;border-radius:6px}.km-docked .km-item textarea{font-size:13px;min-height:112px;border-radius:6px;padding:8px}.km-docked .km-toolbar{flex-wrap:wrap;gap:6px}.km-docked .km-tools{gap:12px}.knowstack-editor .km-delete{width:28px;height:28px;padding:6px;border-radius:5px;display:inline-flex;align-items:center;justify-content:center}.knowstack-editor .km-delete:hover{background:var(--bg-tertiary,#e0eaf2);color:var(--danger-color,#c44545)}.knowstack-editor .km-delete svg{width:16px;height:16px}.km-docked .knowstack-confirm-backdrop{position:absolute;z-index:2;padding:12px}.km-docked .knowstack-memory-confirm{max-height:100%;padding:16px}.km-mode-panel{display:grid;gap:9px;padding:12px 0;border-block:1px solid var(--border-color,#d7e6ef);margin-bottom:12px}.km-mode-row{display:flex;align-items:center;justify-content:space-between;gap:12px}.km-mode-switch{flex:none;width:36px;height:21px;padding:3px!important;border:0;border-radius:12px;background:var(--text-muted,#9baebe)}.km-mode-switch[aria-checked=true]{background:var(--accent-color,#117bb4)}.km-mode-switch span{display:block;width:15px;height:15px;background:white;border-radius:50%}.km-mode-switch[aria-checked=true] span{transform:translateX(15px)}.km-mode-hint{font-size:11px!important}.km-docked .km-project select{font-size:12px}.km-docked .km-status{overflow-wrap:anywhere;flex:1 1 160px}.km-docked .km-save{border-radius:6px}
.knowstack-editor .km-pagination{display:flex;align-items:center;justify-content:center;gap:12px;margin:12px 0}.knowstack-editor .km-pagination button{padding:5px 10px;border:1px solid var(--border-color,#d7e6ef);border-radius:6px;background:var(--bg-secondary,#edf5fb)}.knowstack-editor .km-page-info{font-size:12px;color:var(--text-secondary,#527089)}
.km-docked .km-icon-action{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:4px;border-radius:5px}.km-docked .km-icon-action svg{width:16px;height:16px}.km-docked .km-icon-action:hover{background:var(--bg-tertiary,#e0eaf2)}
.knowstack-editor .km-validation{font-size:11px;margin-top:6px;color:var(--danger-color,#a33b32)}.knowstack-editor .km-counts{font-size:11px;margin-top:5px;color:var(--text-secondary,#527089)}.knowstack-editor [aria-invalid=true]{border-color:var(--danger-color,#a33b32)}
.knowstack-editor .km-governance{font-size:11px;margin:0 0 8px;color:var(--text-secondary,#527089);overflow-wrap:anywhere}
.knowstack-editor .km-details{margin:8px 0 0;white-space:pre-wrap}.knowstack-editor .km-details summary{cursor:pointer}.knowstack-editor .km-tools{align-items:center;flex-wrap:wrap}
.knowstack-editor .km-toolbar{margin:0 0 12px}.knowstack-editor .km-toolbar .km-tools{flex:none;gap:6px}.knowstack-editor .km-filters{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3px;padding:3px;flex:1 1 200px;border:1px solid var(--ks-line,var(--border-color,#d7e6ef));border-radius:8px;background:var(--ks-secondary,var(--bg-secondary,#edf5fb))}
.knowstack-editor .km-filter{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:3px 6px;padding:5px 3px;min-width:0;min-height:32px;border:1px solid transparent;border-radius:5px;background:transparent;color:var(--ks-muted,var(--text-secondary,#527089));font-size:12px;line-height:1.25}.knowstack-editor .km-filter:hover:not(:disabled){background:var(--ks-input,var(--bg-tertiary,#e0eaf2))}.knowstack-editor .km-filter[aria-selected=true]{background:var(--ks-surface,var(--bg-elevated,#f7fbff));border-color:var(--ks-accent,var(--accent-color,#117bb4));color:var(--ks-ink,var(--text-primary,#193a51));font-weight:600}.knowstack-editor .km-filter-count{min-width:2ch;text-align:center;font-variant-numeric:tabular-nums;font-weight:400}
.knowstack-editor .km-item-meta{display:flex;align-items:center;justify-content:space-between;gap:4px 8px;flex-wrap:wrap;margin-bottom:6px}.knowstack-editor .km-item-actions{display:flex;align-items:center;gap:4px;margin-inline-start:auto}.knowstack-editor .km-state{display:inline-flex;align-items:center;gap:5px;font-size:11px;color:var(--ks-muted,var(--text-secondary,#527089))}.knowstack-editor .km-state::before{content:'';width:6px;height:6px;flex:none;border-radius:50%;background:currentColor}.knowstack-editor .km-state[data-state=active]::before{background:var(--ks-accent,var(--accent-color,#117bb4))}.knowstack-editor .km-state[data-state=deprecated]::before{background:var(--ks-warning,#b78320)}
.knowstack-editor .km-govern{min-height:28px;padding:3px 8px;border:1px solid var(--ks-line,var(--border-color,#d7e6ef));border-radius:5px;background:transparent;font-size:12px}.knowstack-editor .km-govern:hover:not(:disabled){background:var(--ks-input,var(--bg-tertiary,#e0eaf2))}
.knowstack-editor [hidden]{display:none}
`;
export const GOVERNANCE_STATUS_LABELS = { confirmed: '已确认', candidate: '已保存为候选 · 尚未生效', rejected: '已拒绝 · 保留审核记录', revoked: '已撤回', applied: '已应用的更新提案', unverified: '待核验的旧条目', deprecated: '已弃用，仅供查阅' };
export const EVIDENCE_STATUS_LABELS = { verified: '已核验', missing: '缺失', unverified: '待核验' };
const MEMORY_FILTERS = [
  { key: 'active', label: '启用', empty: '还没有记忆。点击“添加记忆”开始。' },
  { key: 'deprecated', label: '已弃用', empty: '暂无已弃用的记忆。' },
  { key: 'other', label: '其他状态', empty: '暂无其他状态的记忆。' },
];
let editorId = 0;
export function governanceSummary(governance) {
  if (!governance || typeof governance !== 'object') return '';
  const parts = [];
  if (typeof governance.status === 'string') parts.push(`治理状态：${GOVERNANCE_STATUS_LABELS[governance.status] ?? governance.status}`);
  if (typeof governance.evidenceStatus === 'string') parts.push(`证据核验：${EVIDENCE_STATUS_LABELS[governance.evidenceStatus] ?? governance.evidenceStatus}`);
  if (typeof governance.semanticKey === 'string' && governance.semanticKey) parts.push(`语义键：${governance.semanticKey}`);
  return parts.join(' · ');
}

export function mountMemoryEditor(container, controller, onClose, doc = document, { inline = false, modes, onConfirmationChange, diagnostics } = {}) {
  const previousFocus = doc.activeElement;
  let disposed = false; let signature = ''; let unsubscribe; let unsubscribeModes; let pendingConfirmation = null; let focusedReminder = false;
  const rows = new Map(); let previousEntries; let filter = 'active'; let shownProject;
  let derived, previousProjects, projectOptions = new Map(), rowFlags, pageIndex = 0;
  const PAGE_SIZE = 100;
  const count = name => { if (diagnostics) diagnostics[name] = (diagnostics[name] ?? 0) + 1; };
  const describeLink = id => derived.all.has(id) ? `${derived.all.get(id).title || '未命名记忆'}（${id}）` : `已移除（${id}）`;
  const deprecationDetails = event => [event?.reason && `原因：${event.reason}`, event?.at && `弃用时间：${event.at}`,
    event?.supersededBy && `替代记忆：${describeLink(event.supersededBy)}`].filter(Boolean);
  const formatHistory = controls => {
    if (!controls.revisions.open) return;
    const governance = controls.governanceValue, history = governance?.history ?? [];
    const key = `${governance?.revision ?? ''}:${history.length}:${history.at(-1)?.revision ?? ''}:${controls.linkVersion ?? 0}`;
    if (controls.historySource === history && controls.historyKey === key) return;
    const text = history.map(revision => [
      `修订 ${revision.revision} · ${GOVERNANCE_STATUS_LABELS[revision.status] ?? revision.status}`,
      revision.title, revision.content, ...deprecationDetails(revision.deprecation),
    ].filter(Boolean).join('\n')).join('\n\n');
    if (controls.revisionText.textContent !== text) controls.revisionText.textContent = text;
    controls.historySource = history; controls.historyKey = key; count('historyFormats');
  };
  const el = (tag, className, text) => {
    const node = doc.createElement(tag); if (className) node.className = className;
    if (text !== undefined) node.textContent = text; return node;
  };
  const button = (className, text, action, label) => {
    const node = el('button', className, text); node.type = 'button';
    if (label) node.setAttribute('aria-label', label);
    node.addEventListener('click', action); return node;
  };
  const mayDiscard = action => {
    if (controller.getState().dirty) requestConfirmation('有尚未保存的修改。放弃这些修改吗？', action, '放弃修改');
    else action();
  };
  const close = () => { if (!disposed && !pendingConfirmation && !controller.getState().busy) mayDiscard(() => { cleanup(); onClose(); }); };
  const backdrop = el('div', inline ? 'knowstack-editor-backdrop km-docked' : 'knowstack-editor-backdrop'); const dialog = el('section', 'knowstack-editor');
  dialog.setAttribute('role', inline ? 'region' : 'dialog'); if (!inline) dialog.setAttribute('aria-modal', 'true'); dialog.setAttribute('aria-label', '项目记忆'); dialog.tabIndex = -1;
  const header = el('header'); const heading = el('div');
  heading.append(el('h2', '', '项目记忆'));
  if (!inline) heading.append(el('p', '', '保存会在项目聊天之间持续使用的上下文。'));
  const dismiss = button('km-close', '×', close, '关闭项目记忆'); header.append(heading, dismiss);
  const body = el('div', 'km-body'); const following = inline && controller.getState().following;
  const projectRow = el(following ? 'div' : 'label', 'km-project', inline ? '' : controller.getState().pinned ? '提醒所属项目 · 固定定位' : controller.getState().following ? '当前面板项目 · 自动跟随' : '项目');
  const select = el('select'); select.setAttribute('aria-label', '选择记忆所属项目');
  const path = el('span', 'km-path'); if (!following) projectRow.append(select); projectRow.append(path);
  select.addEventListener('change', () => {
    if (controller.getState().following) { select.value = controller.getState().projectKey; return; }
    const key = select.value;
    mayDiscard(() => { void controller.load(key); });
    select.value = controller.getState().projectKey;
  });
  const toolbar = el('div', 'km-toolbar'); const tools = el('div', 'km-tools');
  const refresh = button('km-link km-refresh', '重新读取', () => mayDiscard(() => { void controller.load(controller.getState().projectKey); }));
  const add = button('km-link km-add', '＋ 添加记忆', () => {
    const before = controller.getState().entries.length;
    controller.add();
    if (controller.getState().entries.length > before) { pageIndex = Math.floor((derived.groups.active.length - 1) / PAGE_SIZE); render(controller.getState()); }
    list.lastElementChild?.querySelector('input')?.focus(); list.lastElementChild?.scrollIntoView({ block: 'nearest' });
  });
  if (inline) {
    for (const [node, label, paths] of [[refresh, '重新读取', ['M20 7v5h-5','M4 17v-5h5','M6 7a7 7 0 0 1 11.5-1.5L20 8','M4 16l2.5 2.5A7 7 0 0 0 18 17']], [add, '添加记忆', ['M12 5v14','M5 12h14']]]) {
      node.textContent = ''; node.classList.add('km-icon-action'); node.title = label; node.setAttribute('aria-label', label);
      const svg = doc.createElementNS('http://www.w3.org/2000/svg','svg');
      for (const [key, value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.75','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(key,value);
      for (const d of paths) { const path = doc.createElementNS('http://www.w3.org/2000/svg','path'); path.setAttribute('d',d); svg.append(path); } node.append(svg);
    }
  }
  const filterBar = el('div', 'km-filters');
  filterBar.setAttribute('role', 'tablist'); filterBar.setAttribute('aria-label', '记忆状态');
  const results = el('div', 'km-results'); results.id = `knowstack-memory-results-${++editorId}`;
  results.setAttribute('role', 'tabpanel'); results.tabIndex = 0;
  const tabs = MEMORY_FILTERS.map(({ key, label }, index) => {
    const activate = () => { filter = key; pageIndex = 0; render(controller.getState()); };
    const tab = button(`km-filter km-filter-${key}`, '', activate);
    const total = el('span', 'km-filter-count', '0');
    tab.id = `${results.id}-${key}`; tab.setAttribute('role', 'tab'); tab.setAttribute('aria-controls', results.id);
    tab.append(el('span', '', label), total); filterBar.append(tab);
    tab.addEventListener('keydown', event => {
      const last = MEMORY_FILTERS.length - 1;
      const target = { ArrowLeft: (index + last) % (last + 1), ArrowRight: (index + 1) % (last + 1), Home: 0, End: last }[event.key];
      if (!Number.isInteger(target) || tabs[target].tab.disabled) return;
      event.preventDefault(); event.stopPropagation();
      tabs[target].activate(); tabs[target].tab.focus();
    });
    return { tab, total, key, label, activate };
  });
  tools.append(refresh, add); toolbar.append(filterBar, tools);
  const list = el('ol', 'km-list'); const empty = el('p', 'km-empty');
  const pagination = el('div', 'km-pagination'); pagination.setAttribute('role', 'group'); pagination.setAttribute('aria-label', '记忆列表分页');
  const changePage = delta => { if (controller.getState().busy) return; pageIndex += delta; render(controller.getState()); results.scrollTop = 0; };
  const previousPage = button('km-page-previous', '上一页', () => changePage(-1));
  const pageInfo = el('span', 'km-page-info'), nextPage = button('km-page-next', '下一页', () => changePage(1));
  pagination.append(previousPage, pageInfo, nextPage); results.append(list, empty, pagination);
  const error = el('p', 'km-error'); error.setAttribute('role', 'alert');
  body.append(projectRow);
  if (modes) {
    const panel = el('div', 'km-mode-panel'); const switches = {};
    for (const [key, label] of [['autoSave','自动保存新记忆'],['autoDeprecate','允许模型弃用记忆'],['autoDelete','允许模型撤回记忆']]) {
      const row = el('div','km-mode-row'); const toggle = button('km-mode-switch','',() => { void modes.set(key, toggle.getAttribute('aria-checked') !== 'true'); },label);
      toggle.setAttribute('role','switch'); toggle.append(el('span')); switches[key] = toggle; row.append(el('span','',label),toggle); panel.append(row);
    }
    const modeHelp = '弃用保留历史并停止召回。撤回权限独立设置。';
    const hint = el('p','km-mode-hint',modeHelp); panel.append(hint); body.append(panel);
    unsubscribeModes = modes.subscribe(state => {
      for (const [key,toggle] of Object.entries(switches)) { toggle.setAttribute('aria-checked',String(state[key] === true)); toggle.disabled = state.busy || !state.loaded; }
      hint.textContent = state.error || modeHelp; hint.hidden = inline && !state.error;
    });
  }
  body.append(toolbar, error, results);
  const footer = el('footer'); const hint = el('p', '', '弃用保留历史，物理删除在确认并保存后生效。');
  const footerRow = el('div', 'km-footer-row'); const status = el('span', 'km-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const actions = el('div', 'km-buttons'); const cancel = button('km-cancel', '取消', close);
  const save = button('km-save', '保存记忆', () => { void controller.save(); });
  actions.append(cancel, save); footerRow.append(status, actions); if (!inline) footer.append(hint); footer.append(footerRow);
  dialog.append(header, body, footer); backdrop.append(dialog); container.append(backdrop);
  backdrop.addEventListener('click', event => { if (event.target === backdrop) close(); });

  // Keep confirmations inside the renderer: native window.confirm can leave Electron's
  // parent window without keyboard input after the OS dialog closes.
  function requestConfirmation(message, action, acceptLabel = '确认') {
    if (disposed || pendingConfirmation || controller.getState().busy) return;
    const returnFocus = doc.activeElement; const { projectKey, listVersion } = controller.getState();
    const shade = el('div', 'knowstack-confirm-backdrop'); const box = el('section', 'knowstack-memory-confirm');
    box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', '确认操作');
    const text = el('p', '', message); text.id = `knowstack-confirm-${doc.defaultView.crypto.randomUUID()}`;
    box.setAttribute('aria-describedby', text.id);
    let settled = false;
    const settle = accepted => {
      if (settled) return;
      settled = true; pendingConfirmation = null; shade.remove(); dialog.inert = false; if (!inline) dialog.setAttribute('aria-modal', 'true');
      onConfirmationChange?.(false);
      if (disposed) return;
      if (returnFocus?.isConnected && !returnFocus.disabled) returnFocus.focus(); else dialog.focus();
      const current = controller.getState();
      if (accepted && !current.busy && current.projectKey === projectKey && current.listVersion === listVersion) action();
    };
    const reject = button('km-confirm-cancel', '取消', () => settle(false));
    const accept = button('km-confirm-accept', acceptLabel, () => settle(true));
    const buttons = el('div', 'km-confirm-actions'); buttons.append(reject, accept);
    box.append(el('h3', '', '确认操作'), text, buttons); shade.append(box); backdrop.append(shade);
    pendingConfirmation = { settle }; dialog.inert = true; if (!inline) dialog.setAttribute('aria-modal', 'false');
    onConfirmationChange?.(true); reject.focus();
    shade.addEventListener('click', event => { if (event.target === shade) settle(false); });
    box.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); settle(false); }
      if (event.key === 'Tab') {
        event.preventDefault(); event.stopPropagation(); (doc.activeElement === reject ? accept : reject).focus();
      }
    });
  }
  const render = state => {
    if (previousProjects !== state.projects) {
      const optionsKey = JSON.stringify(state.projects.map(p => [p.key, p.name, p.path]));
      if (select.dataset.options !== optionsKey) {
        select.replaceChildren(...state.projects.map(p => { const option = el('option', '', `${p.name} — ${p.path}`); option.value = p.key; return option; }));
        select.dataset.options = optionsKey; count('projectOptionRebuilds');
      }
      previousProjects = state.projects; projectOptions = new Map(state.projects.map(project => [project.key, project]));
    }
    select.value = state.projectKey; select.disabled = state.following || state.busy || !state.projects.length;
    const project = projectOptions.get(state.projectKey); path.textContent = (inline ? project?.name : project?.path) ?? '';
    const projectChanged = shownProject !== state.projectKey;
    if (projectChanged) { shownProject = state.projectKey; filter = 'active'; pageIndex = 0; }
    const governanceOf = entry => entry.governance ?? state.governance?.[entry.id];
    // 结构/治理变化才派生全表；普通输入只替换 changedIds 的 Map 值。
    const rebuild = !derived || projectChanged || derived.listVersion !== state.listVersion || derived.governanceVersion !== state.governanceVersion ||
      derived.governance !== state.governance || derived.recallIds !== state.recallIds || state.listVersion === undefined && previousEntries !== state.entries;
    const touched = new Set();
    if (rebuild) {
      const all = new Map(state.entries.map(entry => [entry.id, entry])); count('idMapRebuilds');
      const recall = new Set(state.recallIds ?? state.entries.filter(entry => ['confirmed', 'unverified', undefined, null].includes(governanceOf(entry)?.status)).map(entry => entry.id)); count('recallSetRebuilds');
      const groups = { active: [], deprecated: [], other: [] }, membership = new Map(), links = new Map();
      const link = (target, id) => { if (!target) return; if (!links.has(target)) links.set(target, new Set()); links.get(target).add(id); };
      for (const entry of state.entries) {
        const governance = governanceOf(entry);
        const group = governance?.status === 'deprecated' ? 'deprecated' : recall.has(entry.id) ? 'active' : 'other';
        groups[group].push(entry.id); membership.set(entry.id, group);
        link(governance?.supersedes ?? entry.supersedes, entry.id); link(governance?.deprecation?.supersededBy, entry.id);
        for (const revision of governance?.history ?? []) link(revision.deprecation?.supersededBy, entry.id);
      }
      count('groupRebuilds');
      derived = { all, recall, groups, membership, links, serial: (derived?.serial ?? 0) + 1,
        listVersion: state.listVersion, governanceVersion: state.governanceVersion, governance: state.governance, recallIds: state.recallIds };
    } else if (previousEntries !== state.entries) {
      const ids = state.changedIds ?? state.entries.map(entry => entry.id);
      for (const id of ids) {
        const previous = derived.all.get(id), entry = controller.entry?.(id) ?? state.entries.find(item => item.id === id);
        if (!entry) continue;
        derived.all.set(id, entry); touched.add(id);
        if (previous?.title !== entry.title) for (const linkedId of derived.links.get(id) ?? []) {
          touched.add(linkedId);
          const linked = rows.get(linkedId); if (linked) linked.linkVersion = (linked.linkVersion ?? 0) + 1;
        }
      }
    }
    const { all, recall, groups, membership } = derived;
    const activeTab = tabs.find(tab => tab.key === filter).tab;
    for (const { tab, total, key, label } of tabs) {
      const length = groups[key].length;
      if (total.textContent !== String(length)) total.textContent = String(length);
      tab.setAttribute('aria-label', `${label}，${length} 条记忆`);
      tab.setAttribute('aria-selected', String(key === filter)); tab.tabIndex = key === filter ? 0 : -1;
      tab.disabled = state.busy || !state.loaded || !state.projectKey;
    }
    results.setAttribute('aria-labelledby', activeTab.id);
    const matching = groups[filter], pageCount = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
    if (!focusedReminder && state.highlightId && matching.includes(state.highlightId)) pageIndex = Math.floor(matching.indexOf(state.highlightId) / PAGE_SIZE);
    pageIndex = Math.min(Math.max(0, pageIndex), pageCount - 1);
    const pageStart = pageIndex * PAGE_SIZE, visible = matching.slice(pageStart, pageStart + PAGE_SIZE);
    pagination.hidden = pageCount === 1; previousPage.disabled = state.busy || pageIndex === 0; nextPage.disabled = state.busy || pageIndex + 1 >= pageCount;
    pageInfo.textContent = `第 ${pageIndex + 1} / ${pageCount} 页 · 共 ${matching.length} 条`;
    const next = `${state.projectKey}:${filter}:${derived.serial}:${pageIndex}`;
    const structure = signature !== next;
    const sync = (entry, controls) => {
      count('rowSyncs');
      const issues = controller.validation?.(entry.id) ?? {};
      if (!controls.titleComposing && controls.title.value !== entry.title) controls.title.value = entry.title;
      if (!controls.contentComposing && controls.content.value !== entry.content) controls.content.value = entry.content;
      const governance = governanceOf(entry), group = membership.get(entry.id);
      controls.governanceValue = governance;
      controls.badge.dataset.state = group;
      controls.badge.textContent = group === 'active' ? '启用' : group === 'deprecated' ? '已弃用' : ['confirmed', 'unverified'].includes(governance?.status) ? '未启用' : GOVERNANCE_STATUS_LABELS[governance?.status] ?? '未启用';
      controls.governance.textContent = governanceSummary(governance); controls.governance.hidden = !controls.governance.textContent;
      const details = deprecationDetails(governance?.deprecation), predecessor = governance?.supersedes ?? entry.supersedes;
      if (predecessor) details.push(`前序记忆：${describeLink(predecessor)}`);
      const successor = governance?.deprecation?.supersededBy;
      if (recall.has(successor)) details.push('替代记忆仍为当前结论，处理后才能恢复。');
      controls.deprecation.textContent = details.join('\n'); controls.deprecation.hidden = details.length === 0;
      controls.revisions.hidden = !governance?.history?.length;
      formatHistory(controls);
      const current = group === 'active';
      controls.title.readOnly = controls.content.readOnly = !current;
      const action = current ? 'deprecate' : governance?.status === 'deprecated' ? 'restore' : null;
      controls.action = action; controls.restoreBlocked = action === 'restore' && recall.has(successor);
      controls.govern.hidden = !state.canGovern || !action;
      const label = action === 'restore' ? '恢复启用' : '弃用'; controls.govern.textContent = label;
      controls.govern.setAttribute('aria-label', `${label}记忆：${entry.title || '未命名记忆'}`);
      controls.title.setCustomValidity(issues.title ?? ''); controls.content.setCustomValidity(issues.content ?? '');
      controls.title.setAttribute('aria-invalid', String(!!issues.title)); controls.content.setAttribute('aria-invalid', String(!!issues.content));
      controls.validation.textContent = Object.values(issues).join(' '); controls.validation.hidden = !Object.keys(issues).length;
      controls.counts.textContent = `标题 ${entry.title.trim().length}/${TITLE_LIMIT} · 正文 ${entry.content.trim().length}/${CONTENT_LIMIT}`;
    };
    if (structure) {
      const active = doc.activeElement, focused = [...rows.values()].find(controls => controls.row.contains(active));
      signature = next;
      const ids = new Set(visible);
      for (const [id, controls] of rows) if (!ids.has(id)) { controls.row.remove(); rows.delete(id); }
      visible.forEach((id, i) => {
        const entry = all.get(id); let controls = rows.get(id);
        if (!controls) {
          const row = el('li', id === state.highlightId ? 'km-item km-highlight' : 'km-item'); row.dataset.id = id;
          const head = el('div', 'km-item-head'), title = el('input'); title.type = 'text'; title.placeholder = '记忆标题';
          title.addEventListener('input', () => controller.update(id, 'title', title.value));
          title.addEventListener('compositionstart', () => { controls.titleComposing = true; });
          title.addEventListener('compositionend', () => { controls.titleComposing = false; controller.update(id, 'title', title.value); });
          const remove = button('km-delete', '', () => requestConfirmation(`从草稿中删除“${title.value || '未命名记忆'}”？点击“保存记忆”后将从项目记忆中物理删除。`, () => controller.remove(id), '物理删除记忆'));
          const trash = doc.createElementNS('http://www.w3.org/2000/svg','svg');
          for (const [key, value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.75','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) trash.setAttribute(key,value);
          for (const d of ['M3 6h18','M19 6l-1 14H6L5 6','M9 6V3h6v3','M10 10v7','M14 10v7']) { const p = doc.createElementNS('http://www.w3.org/2000/svg','path'); p.setAttribute('d',d); trash.append(p); } remove.append(trash);
          const number = el('span', 'km-number'), content = el('textarea'); content.placeholder = '需要此项目记住的内容';
          content.addEventListener('input', () => controller.update(id, 'content', content.value));
          content.addEventListener('compositionstart', () => { controls.contentComposing = true; });
          content.addEventListener('compositionend', () => { controls.contentComposing = false; controller.update(id, 'content', content.value); });
          const counts = el('p', 'km-counts'), validation = el('p', 'km-validation'); validation.setAttribute('aria-live','polite');
          const meta = el('div', 'km-item-meta'), badge = el('span', 'km-state'), rowActions = el('div', 'km-item-actions');
          const governance = el('p', 'km-governance'), deprecation = el('p', 'km-details');
          const revisions = el('details', 'km-details'), revisionText = el('p'); revisions.append(el('summary', '', '修订历史'), revisionText);
          revisions.addEventListener('toggle', () => formatHistory(controls));
          const govern = button('km-govern', '', () => {
            const action = controls.action, label = govern.textContent;
            if (govern.disabled || !action || controller.getState().dirty || controller.getState().busy || controller.getState().needsRefresh) return;
            const outcome = action === 'restore' ? '恢复后，这条记忆将重新参与项目召回。' : '弃用后，这条记忆将退出项目召回，历史会保留。';
            requestConfirmation(`${label}“${title.value || '未命名记忆'}”？${outcome}`, () => { void controller.govern(action, id); }, label);
          });
          rowActions.append(govern, remove); meta.append(badge, rowActions); head.append(number, title);
          row.append(meta, head, governance, content, counts, validation, deprecation, revisions);
          controls = { row, title, content, remove, number, counts, validation, governance, deprecation, revisions, revisionText, govern, badge, index: i }; rows.set(id, controls);
        }
        if (projectChanged) { controls.titleComposing = false; controls.contentComposing = false; }
        controls.index = i; controls.number.textContent = String(pageStart + i + 1);
        controls.title.setAttribute('aria-label', `第 ${pageStart + i + 1} 条记忆标题`); controls.content.setAttribute('aria-label', `第 ${pageStart + i + 1} 条记忆正文`);
        controls.remove.setAttribute('aria-label', `物理删除第 ${pageStart + i + 1} 条记忆`); controls.remove.title = `物理删除第 ${pageStart + i + 1} 条记忆`;
        if (list.children[i] !== controls.row) list.insertBefore(controls.row, list.children[i] ?? null);
        sync(entry, controls);
      });
      if (focused && !active.isConnected) (list.children[Math.min(focused.index, list.children.length - 1)]?.querySelector('input') ?? activeTab).focus();
    } else for (const id of touched) { const controls = rows.get(id); if (controls) sync(all.get(id), controls); }
    const flags = `${!!state.busy}:${!!state.dirty}:${!!state.needsRefresh}`;
    if (structure || rowFlags !== flags) {
      count('disabledPasses');
      const disabled = state.busy || state.needsRefresh;
      const fieldFlags = `${!!state.busy}:${!!state.needsRefresh}`;
      const fieldsChanged = structure || rowFlags?.split(':').filter((_, index) => index !== 1).join(':') !== fieldFlags;
      const apply = controls => {
        count('disabledRows');
        if (fieldsChanged) {
          if (controls.title.disabled !== disabled) controls.title.disabled = disabled;
          if (controls.content.disabled !== disabled) controls.content.disabled = disabled;
          if (controls.remove.disabled !== disabled) controls.remove.disabled = disabled;
        }
        if (!controls.govern.hidden) {
          const governDisabled = disabled || state.dirty || controls.restoreBlocked;
          if (controls.govern.disabled !== governDisabled) controls.govern.disabled = governDisabled;
          const title = controls.restoreBlocked ? '替代记忆仍启用，暂不能恢复' : state.dirty ? '请先保存或放弃草稿' : controls.govern.textContent;
          if (controls.govern.title !== title) controls.govern.title = title;
        }
      };
      for (const control of rows.values()) apply(control);
      rowFlags = flags;
    }
    previousEntries = state.entries;
    empty.hidden = state.loaded && state.projects.length > 0 && visible.length > 0;
    empty.textContent = state.busy && !state.loaded ? '正在读取项目记忆…' : !state.loaded ? '未能读取记忆。请点击“重新读取”。' : !state.projects.length ? '暂无本地项目。创建项目后点击“重新读取”。' : MEMORY_FILTERS.find(tab => tab.key === filter).empty;
    error.hidden = !state.error; error.textContent = state.error;
    add.hidden = filter !== 'active';
    add.disabled = filter !== 'active' || state.busy || !state.loaded || !state.projectKey || state.needsRefresh || state.entries.length >= MAX_ENTRIES;
    refresh.disabled = dismiss.disabled = cancel.disabled = state.busy;
    save.disabled = state.busy || !state.dirty || state.needsRefresh || (state.invalidCount ?? 0) > 0;
    save.textContent = state.busy ? '处理中…' : '保存记忆';
    status.textContent = state.busy ? '正在处理，请勿关闭或重载插件…' : state.message || (state.dirty ? '有未保存的修改' : inline ? '' : state.following ? '自动跟随当前面板项目 · 不会自动保存' : '只读取，不会自动保存');
    if (state.pinned && !state.dirty && !state.busy && !state.message && !state.error) status.textContent = '已定位提醒所属项目';
    if (!focusedReminder && state.loaded && !state.busy && state.highlightId) {
      const row = rows.get(state.highlightId)?.row;
      if (row) { focusedReminder = true; row.scrollIntoView({ block: 'center' }); row.querySelector('input')?.focus(); }
    }
  };
  dialog.addEventListener('keydown', event => {
    if (inline) return; // A docked region must not trap the host's keyboard focus.
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key !== 'Tab') return;
    const focusable = [...dialog.querySelectorAll('button:not(:disabled):not([hidden]):not([tabindex="-1"]),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),details:not([hidden]) > summary,.km-results')];
    const first = focusable[0]; const last = focusable.at(-1);
    if (event.shiftKey && (doc.activeElement === first || doc.activeElement === dialog)) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && (doc.activeElement === last || doc.activeElement === dialog)) { event.preventDefault(); first?.focus(); }
  });
  function cleanup() {
    if (disposed) return;
    disposed = true; pendingConfirmation?.settle(false); unsubscribe?.(); unsubscribeModes?.(); backdrop.remove();
    if (previousFocus?.isConnected) previousFocus.focus();
  }
  unsubscribe = controller.subscribe(render); if (!inline) dialog.focus();
  return cleanup;
}

// Keep the existing Renderer editor; adapt only our own row in the right work-panel launcher.
export function installMemoryEntry(pi, access, doc = document, { connectContext = connectPanelContext } = {}) {
  let opened = null; let stopped = false; let opening = false;
  const open = async () => {
    if (opened || stopped || opening) return;
    opening = true;
    let context;
    try { context = await connectContext(doc, { resolveSession: id => access.resolveSession(id) }); }
    catch { context = { get() { throw Object.assign(new Error('PANEL_CONTEXT_UNAVAILABLE'), { code: 'PANEL_CONTEXT_UNAVAILABLE' }); }, subscribe: () => () => {} }; }
    opening = false;
    if (stopped) { context.stop?.(); return; }
    const controller = createMemoryEditor(access, { context });
    const layer = pi.ui.openLayer(); let dispose;
    const cleanup = () => { dispose?.(); controller.stop(); context.stop?.(); layer.close(); opened = null; };
    try { dispose = mountMemoryEditor(layer.element, controller, cleanup, doc); }
    catch (error) { cleanup(); throw error; }
    opened = cleanup; void controller.load();
  };
  const button = doc.createElement('button'); button.type = 'button'; button.className = 'work-panel-launcher-row knowstack-memory-entry';
  button.title = '项目记忆 · 知栈'; button.setAttribute('aria-label', '项目记忆 · 知栈');
  const icon = doc.createElement('span'); icon.className = 'work-panel-launcher-icon'; icon.setAttribute('aria-hidden', 'true');
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '15'); svg.setAttribute('height', '15'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', 'M12 7v14M3 3h6a3 3 0 0 1 3 3 3 3 0 0 1 3-3h6v16h-6a3 3 0 0 0-3 2 3 3 0 0 0-3-2H3Z'); svg.append(path); icon.append(svg);
  const label = doc.createElement('span'); label.className = 'work-panel-launcher-label'; label.textContent = '项目记忆'; button.append(icon, label);
  button.addEventListener('click', open);
  const mount = () => {
    if (stopped) return;
    const list = doc.querySelector('.work-panel-launcher-list');
    if (list && button.parentNode !== list) list.append(button);
  };
  const observer = new doc.defaultView.MutationObserver(mount);
  observer.observe(doc.body, { childList: true, subtree: true }); mount();
  return () => { stopped = true; observer.disconnect(); button.remove(); opened?.(); };
}
