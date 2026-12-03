const PLUGIN_ID = 'local.project-memory-api-probe';

export const SETTINGS_CSS = `
.knowstack-settings .ks-version{margin-left:8px;font-size:11px;font-weight:500;color:var(--ds-text-secondary,var(--text-secondary,#527089))}
.knowstack-settings .ks-server-row{display:grid;grid-template-columns:1fr auto;gap:6px 10px;align-items:center;margin:10px 0}
.knowstack-settings .ks-server-row .ks-backend-label{grid-column:1/-1;margin:0;font-size:13px}
.knowstack-settings .ks-backend-url-input{min-width:0;width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--ds-border-default,var(--border-color,#d7e6ef));border-radius:8px;background:var(--ds-bg-elevated-opaque,var(--bg-elevated,#f7fbff));color:var(--ds-text-primary,var(--text-primary,#193a51));caret-color:currentColor;color-scheme:light dark;font:inherit}
.knowstack-settings .ks-server-save{white-space:nowrap;border:1px solid var(--ds-border-default,var(--border-color,#d7e6ef));border-radius:8px;background:var(--ds-bg-elevated-opaque,var(--bg-elevated,#f7fbff));color:var(--ds-text-primary,var(--text-primary,#193a51));padding:7px 10px}
.knowstack-settings .ks-backend-url-input:focus-visible,.knowstack-settings .ks-server-save:focus-visible{outline:3px solid #1689bf;outline-offset:2px}
.knowstack-settings .ks-native-heading{display:block;font-size:14px;font-weight:650}
.knowstack-settings .ks-native-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:10px;align-items:end;margin-top:10px}
.knowstack-settings .ks-native-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.knowstack-settings .ks-native-field label{font-size:12px;font-weight:600;color:var(--ds-text-secondary,var(--text-secondary,#527089))}
.knowstack-settings .ks-native-input{min-width:0;width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--ds-border-default,var(--border-color,#d7e6ef));border-radius:8px;background:var(--ds-bg-elevated-opaque,var(--bg-elevated,#f7fbff));color:var(--ds-text-primary,var(--text-primary,#193a51));caret-color:currentColor;color-scheme:light dark;font:inherit}
.knowstack-settings .ks-native-input:disabled{cursor:wait;opacity:.55}
.knowstack-settings .ks-native-input:focus-visible,.knowstack-settings .ks-native-save:focus-visible{outline:3px solid #1689bf;outline-offset:2px}
.knowstack-settings-backdrop{position:fixed;inset:0;display:grid;place-items:center;box-sizing:border-box;padding:24px;background:rgba(20,46,65,.32);pointer-events:auto}
.knowstack-settings{width:min(600px,100%);max-height:calc(100dvh - 64px);display:flex;flex-direction:column;box-sizing:border-box;background:var(--bg-elevated,#f7fbff);color:var(--text-primary,#193a51);border:1px solid var(--border-color,#d7e6ef);border-radius:22px;box-shadow:0 24px 80px #102c4c33;font-family:inherit;font-size:14px;line-height:1.5;overflow:hidden}
.knowstack-settings header{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:24px 24px 16px}.knowstack-settings h2{font-size:19px;margin:0 0 4px;font-weight:650}.knowstack-settings p{margin:0;color:var(--text-secondary,#527089);font-size:13px;line-height:1.6}
.knowstack-settings button{font:inherit;cursor:pointer}.knowstack-settings button:disabled{cursor:wait;opacity:.55}.knowstack-settings button:focus-visible{outline:3px solid #1689bf;outline-offset:4px}.knowstack-settings .ks-close{border:0;background:transparent;color:inherit;padding:0 6px;font-size:24px;line-height:1.2}
.knowstack-settings .ks-body{overflow-y:auto;padding:0 24px;overscroll-behavior:contain}.knowstack-settings .ks-default{background:var(--bg-secondary,#eaf3fb);border-radius:12px;padding:16px;margin-bottom:20px}.knowstack-settings .ks-default-item+.ks-default-item{margin-top:14px;padding-top:14px;border-top:1px solid var(--border-color,#dfeaf2)}
.knowstack-settings .ks-backend-label{display:block;font-weight:600}.knowstack-settings .ks-backend-select{display:block;width:100%;box-sizing:border-box;margin:8px 0;padding:8px 10px;border:1px solid var(--ds-border-default,var(--border-color,#d7e6ef));border-radius:8px;background:var(--ds-bg-elevated-opaque,var(--bg-elevated,#f7fbff));color:var(--ds-text-primary,var(--text-primary,#193a51));color-scheme:light dark;font:inherit}.knowstack-settings .ks-backend-select option{background:var(--ds-bg-elevated-opaque,var(--bg-elevated,#f7fbff));color:var(--ds-text-primary,var(--text-primary,#193a51))}.knowstack-settings .ks-backend-select:disabled{cursor:wait;opacity:.55}.knowstack-settings .ks-backend-select:focus-visible{outline:3px solid #1689bf;outline-offset:3px}.knowstack-settings .ks-backend .ks-hint{margin:8px 0 0}
.knowstack-settings .ks-row{display:flex;align-items:center;justify-content:space-between;gap:16px}.knowstack-settings .ks-copy{min-width:0;flex:1 1 auto}.knowstack-settings .ks-copy strong{display:block;font-size:14px;font-weight:600;overflow-wrap:anywhere}.knowstack-settings .ks-path{font-size:12px;overflow-wrap:anywhere;display:block;color:var(--text-secondary,#527089);margin-top:3px}
.knowstack-settings .ks-list-heading{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:2px}.knowstack-settings h3{font-size:14px;margin:0;font-weight:650}.knowstack-settings .ks-hint{font-size:12px;color:var(--text-secondary,#527089);margin:2px 0 10px;line-height:1.4}
.knowstack-settings .ks-list{list-style:none;padding:0;margin:0}.knowstack-settings .ks-project{padding:14px 0;border-bottom:1px solid var(--border-color,#dfeaf2)}.knowstack-settings .ks-project:last-child{border-bottom:0}
.knowstack-settings .ks-switches{display:flex;align-items:center;gap:14px;flex:none}
.knowstack-settings .ks-switch-col{display:flex;flex-direction:column;align-items:center;gap:3px;flex:none}
.knowstack-settings .ks-switch-tag{font-size:11px;color:var(--text-secondary,#527089);font-weight:600;line-height:1}
.knowstack-settings .ks-switch{flex:none;position:relative;width:40px;height:24px;border:0;border-radius:20px;background:#afc2d1;padding:3px;transition:background .15s}.knowstack-settings .ks-switch[aria-checked=true]{background:#117bb4}.knowstack-settings .ks-switch span{display:block;width:18px;height:18px;border-radius:50%;background:white;box-shadow:0 1px 3px #173d5226;transition:transform .15s}.knowstack-settings .ks-switch[aria-checked=true] span{transform:translateX(16px)}
.knowstack-settings .ks-empty{padding:22px 0}.knowstack-settings footer{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:16px 24px 22px;border-top:1px solid var(--border-color,#dfeaf2)}.knowstack-settings .ks-status{font-size:12px;color:var(--text-secondary,#527089)}.knowstack-settings .ks-error{margin:12px 0;color:#b23c32;font-size:13px}.knowstack-settings .ks-refresh{background:transparent;border:0;color:var(--text-primary,#17618d);padding:4px 0;font-size:12px}.knowstack-settings .ks-done{background:#117bb4;color:white;border:0;border-radius:9px;padding:8px 20px}
@media(max-width:480px){.knowstack-settings-backdrop{padding:12px}.knowstack-settings header{padding:20px 18px 14px}.knowstack-settings .ks-body{padding:0 18px}.knowstack-settings footer{padding:14px 18px 18px}.knowstack-settings .ks-native-row{grid-template-columns:1fr 1fr}.knowstack-settings .ks-native-save{grid-column:1/-1;justify-self:end}}
@media(prefers-reduced-motion:reduce){.knowstack-settings .ks-switch,.knowstack-settings .ks-switch span{transition:none}}
`;

export function mountSettings(container, controller, onClose, doc = document, version = '') {
  const previousFocus = doc.activeElement;
  let disposed = false; let lastFocusKey;
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const backdrop = el('div', 'knowstack-settings-backdrop');
  const dialog = el('section', 'knowstack-settings');
  dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', '知栈 · KnowStack 设置'); dialog.tabIndex = -1;
  backdrop.append(dialog); container.append(backdrop);
  const close = () => { if (!disposed) { cleanup(); onClose(); } };
  backdrop.addEventListener('click', event => { if (event.target === backdrop) close(); });
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const switchFor = (label, key, change) => {
    const button = el('button', 'ks-switch'); button.type = 'button';
    button.dataset.ksKey = key; button.setAttribute('role', 'switch'); button.setAttribute('aria-label', label);
    button.append(el('span'));
    button.addEventListener('click', () => { if (!button.disabled) void change(button.getAttribute('aria-checked') !== 'true'); });
    return button;
  };
  const updateSwitch = (button, checked, state, label) => {
    const value = String(checked);
    if (button.getAttribute('aria-checked') !== value) button.setAttribute('aria-checked', value);
    if (label && button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
    button.disabled = state.busy || !state.loaded;
  };
  const header = el('header'); const heading = el('div');
  const title = el('h2', '', '知栈 · KnowStack 设置');
  if (version) { const badge = el('span', 'ks-version', version); badge.title = '当前加载的插件版本'; title.append(badge); }
  heading.append(title, el('p', '', '管理项目记忆保存与清理。删除开关仅限模型自主删除，手动删除不受限，修改功能始终开启无开关。'));
  const dismiss = el('button', 'ks-close', '×'); dismiss.type = 'button'; dismiss.dataset.ksKey = 'close'; dismiss.setAttribute('aria-label', '关闭设置'); dismiss.addEventListener('click', close);
  header.append(heading, dismiss);
  const body = el('div', 'ks-body');
  const backendBox = el('div', 'ks-default ks-backend');
  const backendLabel = el('label', 'ks-backend-label', '记忆后端'); backendLabel.htmlFor = 'knowstack-memory-backend';
  const backend = el('select', 'ks-backend-select'); backend.id = 'knowstack-memory-backend'; backend.dataset.ksKey = 'backend';
  backend.setAttribute('aria-describedby', 'knowstack-backend-hint knowstack-backend-scope knowstack-backend-route knowstack-backend-auto');
  for (const [value, label] of [['native', 'PI 原生'], ['powercontext', 'PowerContext'], ['auto', '自动（优先 PowerContext）']]) {
    const option = el('option', '', label); option.value = value; backend.append(option);
  }
  backend.addEventListener('change', () => { if (!backend.disabled) void controller.setBackend(backend.value); });
  const server = el('div', 'ks-server-row');
  const serverLabel = el('label', 'ks-backend-label', 'Local Server'); serverLabel.htmlFor = 'knowstack-powercontext-url';
  const serverUrl = el('input', 'ks-backend-url-input'); serverUrl.id = 'knowstack-powercontext-url'; serverUrl.type = 'url';
  serverUrl.dataset.ksKey = 'server'; serverUrl.spellcheck = false;
  const saveServer = el('button', 'ks-server-save', '保存地址'); saveServer.type = 'button'; saveServer.dataset.ksKey = 'server-save';
  saveServer.addEventListener('click', () => { if (!saveServer.disabled) void controller.setServerUrl(serverUrl.value.trim()).catch(() => {}); });
  server.append(serverLabel, serverUrl, saveServer);
  const backendHint = el('p', 'ks-hint', 'KnowStack 统一管理记忆入口；切换后端不会迁移已有记忆，需要时可手动同步当前项目。'); backendHint.id = 'knowstack-backend-hint';
  const backendScope = el('p', 'ks-hint', 'PowerContext 为当前会话匹配到的每个项目目录单独使用 pi-desktop/workspace binding；缺失时自动建立独立 Scope，同组其他目录不共享，不回退到 Default Scope。'); backendScope.id = 'knowstack-backend-scope';
  const backendToken = el('p', 'ks-hint', '若 PowerContext 已开启访问控制，请在启动 PI-Desktop 前设置 KNOWSTACK_POWERCONTEXT_TOKEN 环境变量；令牌不写入插件设置。'); backendToken.id = 'knowstack-backend-token';
  const routeLine = el('p', 'ks-hint'); routeLine.id = 'knowstack-backend-route'; routeLine.setAttribute('role', 'status');
  const backendAuto = el('p', 'ks-hint', '「自动」（默认）优先使用 PowerContext：插件每 10 秒在后台探测一次，服务不可达（连接失败、5xx、未授权）时自动改用 PI 原生并在上一行标注原因；降级期间的新记忆只写入原生，服务恢复后需手动同步。'); backendAuto.id = 'knowstack-backend-auto';
  const sync = el('button', 'ks-sync', '同步当前项目到 PowerContext'); sync.type = 'button'; sync.dataset.ksKey = 'sync';
  sync.addEventListener('click', () => { if (!sync.disabled) void controller.sync().catch(() => {}); });
  const syncStatus = el('p', 'ks-hint'); syncStatus.id = 'knowstack-sync-status'; syncStatus.setAttribute('role', 'status');
  const syncBox = el('div', 'ks-sync-box'); syncBox.append(sync, syncStatus);
  backendBox.append(backendLabel, backend, server, routeLine, backendHint, backendScope, backendAuto, backendToken, syncBox);
  const nativeBox = el('div', 'ks-default ks-native-options');
  const nativeHeading = el('strong', 'ks-native-heading', '原生记忆调度');
  const nativeHint = el('p', 'ks-hint', '仅 PI 原生记忆生效：并发数为 1–4 的整数，执行超时为 5–60 秒。'); nativeHint.id = 'knowstack-native-options-hint';
  const nativeRow = el('div', 'ks-native-row');
  const nativeConcurrencyField = el('div', 'ks-native-field');
  const nativeConcurrencyLabel = el('label', '', '并发数（1–4）'); nativeConcurrencyLabel.htmlFor = 'knowstack-native-concurrency';
  const nativeConcurrencyInput = el('input', 'ks-native-input'); nativeConcurrencyInput.id = 'knowstack-native-concurrency'; nativeConcurrencyInput.type = 'number';
  nativeConcurrencyInput.dataset.ksKey = 'native-concurrency'; nativeConcurrencyInput.inputMode = 'numeric';
  nativeConcurrencyInput.setAttribute('min', '1'); nativeConcurrencyInput.setAttribute('max', '4'); nativeConcurrencyInput.setAttribute('step', '1');
  nativeConcurrencyInput.setAttribute('aria-describedby', nativeHint.id);
  const nativeTimeoutField = el('div', 'ks-native-field');
  const nativeTimeoutLabel = el('label', '', '执行超时（秒，5–60）'); nativeTimeoutLabel.htmlFor = 'knowstack-native-timeout';
  const nativeTimeoutInput = el('input', 'ks-native-input'); nativeTimeoutInput.id = 'knowstack-native-timeout'; nativeTimeoutInput.type = 'number';
  nativeTimeoutInput.dataset.ksKey = 'native-timeout'; nativeTimeoutInput.inputMode = 'numeric'; nativeTimeoutInput.readOnly = true; nativeTimeoutInput.setAttribute('readonly', '');
  nativeTimeoutInput.setAttribute('min', '5'); nativeTimeoutInput.setAttribute('max', '60'); nativeTimeoutInput.setAttribute('step', '1'); nativeTimeoutInput.setAttribute('aria-readonly', 'true');
  nativeTimeoutInput.setAttribute('aria-describedby', nativeHint.id);
  const saveNativeOptions = el('button', 'ks-server-save ks-native-save', '保存'); saveNativeOptions.type = 'button'; saveNativeOptions.dataset.ksKey = 'native-options-save';
  saveNativeOptions.addEventListener('click', () => {
    if (saveNativeOptions.disabled) return;
    void controller.setNativeOptions({
      nativeConcurrency: Number(nativeConcurrencyInput.value),
      nativeReadTimeout: Number(nativeTimeoutInput.value) * 1000,
    }).catch(() => {});
  });
  nativeConcurrencyField.append(nativeConcurrencyLabel, nativeConcurrencyInput);
  nativeTimeoutField.append(nativeTimeoutLabel, nativeTimeoutInput);
  nativeRow.append(nativeConcurrencyField, nativeTimeoutField, saveNativeOptions);
  nativeBox.append(nativeHeading, nativeHint, nativeRow);
  const defaultBox = el('div', 'ks-default');
  const defaultSaveRow = el('div', 'ks-row ks-default-item');
  const defaultSaveCopy = el('div', 'ks-copy');
  defaultSaveCopy.append(el('strong', '', '默认自动保存项目记忆'), el('p', '', '新项目按此开关初始化自动保存，已有项目的选择保持不变。'));
  const defaultSave = switchFor('默认自动保存项目记忆', 'default', value => controller.setDefault(value, 'autoSave'));
  defaultSaveRow.append(defaultSaveCopy, defaultSave);
  const defaultDeleteRow = el('div', 'ks-row ks-default-item');
  const defaultDeleteCopy = el('div', 'ks-copy');
  defaultDeleteCopy.append(el('strong', '', '默认允许模型自主删除'), el('p', '', '新项目按此开关初始化自主删除（仅限模型自主清理，手动删除不受限）。'));
  const defaultDelete = switchFor('默认允许模型自主删除', 'default-delete', value => controller.setDefault(value, 'autoDelete'));
  defaultDeleteRow.append(defaultDeleteCopy, defaultDelete);
  defaultBox.append(defaultSaveRow, defaultDeleteRow);
  const listHeading = el('div', 'ks-list-heading'); const count = el('h3'); listHeading.append(count);
  const refresh = el('button', 'ks-refresh', '刷新'); refresh.type = 'button'; refresh.dataset.ksKey = 'refresh';
  refresh.addEventListener('click', () => { void controller.refresh().catch(() => {}); }); listHeading.append(refresh);
  const hint = el('p', 'ks-hint', '说明：删除开关仅控制模型自主清理，手动删除随时可用；修改功能始终可用且不设开关。');
  const list = el('ul', 'ks-list'); const rows = new Map();
  const empty = el('p', 'ks-empty'); const error = el('p', 'ks-error'); error.setAttribute('role', 'alert');
  body.append(backendBox, defaultBox, nativeBox, listHeading, hint, list, empty, error);
  const footer = el('footer'); const status = el('span', 'ks-status');
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const done = el('button', 'ks-done', '完成'); done.type = 'button'; done.dataset.ksKey = 'done'; done.addEventListener('click', close);
  footer.append(status, done); dialog.append(header, body, footer);
  const render = state => {
    const focusKey = dialog.contains(doc.activeElement) ? doc.activeElement?.dataset?.ksKey : lastFocusKey;
    lastFocusKey = focusKey;
    const scroll = body.scrollTop;
    const configured = state.backend || 'auto';
    if (backend.value !== configured) backend.value = configured;
    backend.disabled = state.busy || !state.loaded;
    const serverAddress = state.powerContextBaseUrl || (state.loaded || state.error ? '暂不可用' : '读取中…');
    if (doc.activeElement !== serverUrl) serverUrl.value = serverAddress;
    serverUrl.disabled = saveServer.disabled = state.busy || !state.loaded;
    const nativeConcurrency = Number.isInteger(state.nativeConcurrency) ? state.nativeConcurrency : 2;
    const nativeReadTimeout = Number.isInteger(state.nativeReadTimeout) ? state.nativeReadTimeout : 30000;
    if (doc.activeElement !== nativeConcurrencyInput) nativeConcurrencyInput.value = String(nativeConcurrency);
    if (doc.activeElement !== nativeTimeoutInput) nativeTimeoutInput.value = String(nativeReadTimeout / 1000);
    nativeConcurrencyInput.disabled = nativeTimeoutInput.disabled = saveNativeOptions.disabled = state.busy || !state.loaded;
    const route = state.route || configured;
    const reason = state.fallbackReason ? `：${state.fallbackReason}` : '：POWERCONTEXT_UNAVAILABLE';
    setText(routeLine, !state.loaded ? '当前使用：读取中…'
      : configured === 'native' ? '当前使用：PI 原生。'
      : route === 'powercontext' ? (configured === 'auto' ? '当前使用：PowerContext（自动检测正常）。' : '当前使用：PowerContext。')
      : configured === 'auto' ? `当前使用：PI 原生（PowerContext 不可达，已自动降级${reason}）。`
      : '当前使用：PowerContext（本轮尚未确认可用性）。');
    const syncReady = route === 'powercontext';
    sync.disabled = state.busy || !state.loaded || !syncReady;
    const result = state.syncResult;
    setText(syncStatus, !syncReady
      ? (configured === 'auto' ? 'PowerContext 当前不可达（已降级到 PI 原生），恢复后才能同步。' : '切换到 PowerContext 后可把当前项目的 PI 原生记忆同步过去。')
      : !result ? '只新增缺失条目，不改写、不删除；可重复点击。'
      : result.status === 'synced'
        ? `已同步：新增 ${result.added}，已存在 ${result.duplicates}，同名冲突 ${result.conflicts}，失败 ${result.failed}${result.remaining ? `，待续 ${result.remaining}` : ''}`
        : `同步未完成：${result.errorCode || result.status}${result.added ? `（已新增 ${result.added}）` : ''}`);
    updateSwitch(defaultSave, state.autoSave, state);
    updateSwitch(defaultDelete, state.autoDelete, state);
    setText(count, `项目记忆控制${state.loaded ? ` · ${state.projects.length}` : ''}`);
    refresh.disabled = state.busy;
    const paths = new Set(state.projects.map(project => project.path));
    for (const [path, item] of rows) if (!paths.has(path)) { item.row.remove(); rows.delete(path); }
    let cursor = list.firstElementChild;
    for (const project of state.projects) {
      let item = rows.get(project.path);
      if (!item) {
        const row = el('li', 'ks-row ks-project'); const copy = el('div', 'ks-copy');
        const name = el('strong'); const path = el('span', 'ks-path'); copy.append(name, path);
        const switches = el('div', 'ks-switches');
        const save = switchFor('', project.path, value => controller.setProject(project.path, value, 'autoSave'));
        const del = switchFor('', `${project.path}:delete`, value => controller.setProject(project.path, value, 'autoDelete'));
        const saveCol = el('div', 'ks-switch-col'); saveCol.append(el('span', 'ks-switch-tag', '保存'), save);
        const deleteCol = el('div', 'ks-switch-col'); deleteCol.append(el('span', 'ks-switch-tag', '删除'), del);
        switches.append(saveCol, deleteCol); row.append(copy, switches);
        item = { row, name, path, save, del }; rows.set(project.path, item);
      }
      setText(item.name, project.name); setText(item.path, project.path);
      updateSwitch(item.save, project.autoSave, state, `${project.name} 自动保存（${project.path}）`);
      updateSwitch(item.del, project.autoDelete, state, `${project.name} 模型自主删除（${project.path}）`);
      if (item.row !== cursor) list.insertBefore(item.row, cursor);
      cursor = item.row.nextElementSibling;
    }
    const emptyText = !state.loaded ? (state.error ? '项目列表尚未加载。' : '正在扫描项目…') : !state.projects.length ? '暂无本地项目。新建项目后会自动出现在这里。' : '';
    empty.hidden = !emptyText; setText(empty, emptyText);
    error.hidden = !state.error; setText(error, state.error);
    setText(status, state.busy ? '正在保存…' : state.message || '设置即时保存 · 项目列表自动同步');
    body.scrollTop = scroll;
    const target = focusKey && [...dialog.querySelectorAll('[data-ks-key]')].find(node => node.dataset.ksKey === focusKey);
    if (target && !target.disabled && target !== doc.activeElement) target.focus({ preventScroll: true });
    if (!target) lastFocusKey = undefined;
  };
  const keydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled)')];
    const first = controls[0]; const last = controls.at(-1);
    if (event.shiftKey && (doc.activeElement === first || doc.activeElement === dialog)) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && (doc.activeElement === last || doc.activeElement === dialog)) { event.preventDefault(); first?.focus(); }
  };
  dialog.addEventListener('keydown', keydown);
  const unsubscribe = controller.subscribe(render);
  function cleanup() {
    if (disposed) return;
    disposed = true; unsubscribe(); backdrop.remove();
    if (previousFocus?.isConnected) previousFocus.focus();
  }
  dialog.focus();
  return cleanup;
}

// The host has no custom settings slot. Scope the capture adapter to our exact plugin row.
export function installSettingsEntry(pi, controller, doc = document, version = '') {
  let opened = null;
  const open = () => {
    if (opened) return;
    const layer = pi.ui.openLayer();
    let dispose;
    const close = () => { dispose?.(); layer.close(); opened = null; };
    try { dispose = mountSettings(layer.element, controller, close, doc, version); }
    catch (error) { layer.close(); throw error; }
    opened = close;
    void controller.refresh().catch(() => {});
  };
  const capture = event => {
    const button = event.target?.closest?.('button');
    const row = button?.closest('.plugins-row');
    if (!row || row.querySelector('.plugins-row-id')?.textContent?.trim() !== PLUGIN_ID) return;
    // Current hosts use controls; retain actions for older plugin-list layouts.
    const candidates = row.querySelectorAll('.plugins-row-controls > button.plugins-icon-btn:not([aria-haspopup]), .plugins-row-actions > button.plugins-icon-btn:not([aria-haspopup])');
    // KnowStack has no panel, so the sole direct icon action is its settings button.
    if (candidates.length !== 1 || candidates[0] !== button) return;
    event.preventDefault(); event.stopImmediatePropagation(); open();
  };
  doc.addEventListener('click', capture, true);
  return () => { doc.removeEventListener('click', capture, true); opened?.(); };
}
