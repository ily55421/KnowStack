'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const modules = import('../renderer/settings-ui.mjs');

// 只模拟 DOM 生命周期与焦点；实际布局由 settings-cdp.cjs 的 Chromium 用例验证。
class Element {
  constructor(doc, tag) {
    this.doc = doc; this.tagName = tag; this.children = []; this.parentNode = null;
    this.dataset = {}; this.attributes = new Map(); this.events = new Map();
    this.className = ''; this.scrollTop = 0; this._text = ''; this._disabled = false;
  }
  get isConnected() { return this.doc.body.contains(this); }
  get firstElementChild() { return this.children[0] ?? null; }
  get nextElementSibling() {
    const siblings = this.parentNode?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get textContent() { return this._text + this.children.map(node => node.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this._text = String(value); }
  get disabled() { return this._disabled; }
  set disabled(value) {
    this._disabled = Boolean(value);
    if (this._disabled && this.doc.activeElement === this) this.doc.activeElement = this.doc.body;
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  insertBefore(node, reference) {
    node.remove();
    const index = reference === null ? this.children.length : this.children.indexOf(reference);
    assert.ok(index >= 0, '插入位置必须仍在父节点中');
    this.children.splice(index, 0, node); node.parentNode = this;
  }
  remove() {
    if (!this.parentNode) return;
    if (this.contains(this.doc.activeElement)) this.doc.activeElement = this.doc.body;
    const siblings = this.parentNode.children; siblings.splice(siblings.indexOf(this), 1); this.parentNode = null;
  }
  replaceChildren(...nodes) {
    for (const child of [...this.children]) child.remove();
    this._text = ''; this.append(...nodes);
  }
  addEventListener(name, listener) {
    if (!this.events.has(name)) this.events.set(name, []);
    this.events.get(name).push(listener);
  }
  fire(name, event = {}) { for (const listener of this.events.get(name) ?? []) listener({target: this, ...event}); }
  click() { if (!this.disabled) this.fire('click'); }
  focus() { if (!this.disabled && this.isConnected) this.doc.activeElement = this; }
  querySelectorAll(selector) {
    const matches = node => selector === '[data-ks-key]' ? Object.hasOwn(node.dataset, 'ksKey')
      : selector === 'input:not(:disabled)' ? node.tagName === 'input' && !node.disabled
      : selector === 'button:not(:disabled), select:not(:disabled), input:not(:disabled)' ? ['button', 'select', 'input'].includes(node.tagName) && !node.disabled
      : selector === 'button:not(:disabled), select:not(:disabled)' ? ['button', 'select'].includes(node.tagName) && !node.disabled
      : selector.startsWith('.') ? node.className.split(' ').includes(selector.slice(1)) : node.tagName === selector;
    return this.children.flatMap(node => [...(matches(node) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

async function rig(t, patch = {}, version = '') {
  const {mountSettings} = await modules;
  const doc = {created: 0, createElement(tag) { this.created++; return new Element(this, tag); }};
  doc.body = new Element(doc, 'body'); doc.activeElement = doc.body;
  const entry = doc.createElement('button'), container = doc.createElement('div'); doc.body.append(entry, container); entry.focus();
  let state = {backend: 'native', powerContextBaseUrl: 'http://127.0.0.1:18473', autoSave: true, autoDelete: false, nativeConcurrency: 2, nativeReadTimeout: 30000, projects: [
    {path: 'd:/a', name: '项目甲', autoSave: true, autoDelete: false},
    {path: 'd:/b', name: '项目乙', autoSave: false, autoDelete: true},
  ], loaded: true, busy: false, error: '', message: '', syncResult: null, ...patch};
  let render, closed = 0, unsubscribed = 0, failNativeOptions = false; const calls = [];
  const controller = {
    subscribe(listener) { render = listener; listener(state); return () => { render = null; unsubscribed++; }; },
    setBackend: (...args) => { calls.push(['backend', ...args]); },
    setDefault: (...args) => { calls.push(['default', ...args]); },
    setProject: (...args) => { calls.push(['project', ...args]); },
    refresh: async () => { calls.push(['refresh']); },
    setServerUrl: async (...args) => { calls.push(['server', ...args]); },
    setNativeOptions: async (...args) => { calls.push(['native-options', ...args]); if (failNativeOptions) throw new Error('refused'); },
    sync: async (...args) => { calls.push(['sync', ...args]); },
  };
  const cleanup = mountSettings(container, controller, () => { closed++; }, doc, version); t.after(cleanup);
  const dialog = container.querySelector('.knowstack-settings');
  return {doc, entry, dialog, calls, body: dialog.querySelector('.ks-body'), getState: () => state,
    key: key => dialog.querySelectorAll('[data-ks-key]').find(node => node.dataset.ksKey === key),
    emit(patch) { state = {...state, ...patch}; render(state); }, closed: () => closed, unsubscribed: () => unsubscribed,
    failNativeOptions: value => { failNativeOptions = value; }};
}

test('settings reuse project rows and controls through unchanged state, live mode changes and renames', async t => {
  const r = await rig(t), rows = r.dialog.querySelectorAll('.ks-project');
  const save = r.key('d:/a'), del = r.key('d:/a:delete'), defaults = r.key('default');
  const created = r.doc.created; save.focus(); r.body.scrollTop = 360;
  for (let i = 0; i < 3; i++) r.emit({projects: structuredClone(r.getState().projects)});
  assert.strictEqual(r.dialog.querySelector('.ks-body'), r.body);
  assert.deepEqual(r.dialog.querySelectorAll('.ks-project'), rows); assert.equal(r.doc.created, created);
  assert.strictEqual(r.doc.activeElement, save); assert.equal(r.body.scrollTop, 360);
  r.emit({autoSave: false, projects: [{...r.getState().projects[0], name: '<新项目名>', autoSave: false, autoDelete: true}, r.getState().projects[1]]});
  assert.strictEqual(r.key('d:/a'), save); assert.strictEqual(r.key('d:/a:delete'), del); assert.strictEqual(r.key('default'), defaults);
  assert.equal(rows[0].querySelector('strong').textContent, '<新项目名>');
  assert.equal(save.getAttribute('aria-label'), '<新项目名> 自动保存（d:/a）');
  assert.equal(save.getAttribute('aria-checked'), 'false'); assert.equal(del.getAttribute('aria-checked'), 'true');
  assert.equal(defaults.getAttribute('aria-checked'), 'false'); assert.equal(r.doc.created, created);
  save.click(); del.click(); defaults.click();
  assert.deepEqual(r.calls, [['project', 'd:/a', true, 'autoSave'], ['project', 'd:/a', false, 'autoDelete'], ['default', true, 'autoSave']]);
});

test('settings reconcile added, removed and reordered project paths without rebuilding retained rows', async t => {
  const r = await rig(t), [a, b] = r.getState().projects;
  const rows = r.dialog.querySelectorAll('.ks-project'), bSwitch = r.key('d:/b'); bSwitch.focus(); r.body.scrollTop = 180;
  r.emit({projects: [b, a]}); assert.deepEqual(r.dialog.querySelectorAll('.ks-project'), [rows[1], rows[0]]);
  assert.strictEqual(r.doc.activeElement, bSwitch); assert.equal(r.body.scrollTop, 180);
  const added = {path: 'd:/c', name: '新项目', autoSave: true, autoDelete: false};
  r.emit({projects: [b, added, a]});
  assert.strictEqual(r.dialog.querySelectorAll('.ks-project')[0], rows[1]);
  assert.strictEqual(r.dialog.querySelectorAll('.ks-project')[2], rows[0]);
  assert.match(r.dialog.querySelector('h3').textContent, /3/);
  r.emit({projects: [b, added]}); assert.equal(rows[0].isConnected, false); assert.equal(r.key('d:/a'), undefined);
  assert.strictEqual(r.key('d:/b'), bSwitch); assert.equal(r.body.scrollTop, 180);
  r.emit({projects: []}); assert.equal(r.dialog.querySelectorAll('.ks-project').length, 0);
  assert.equal(r.dialog.querySelector('.ks-empty').hidden, false); assert.match(r.dialog.querySelector('.ks-empty').textContent, /暂无本地项目/);
});

test('settings retain focus, scroll and pending disabled controls across errors and recovery', async t => {
  const r = await rig(t), save = r.key('d:/a'), status = r.dialog.querySelector('.ks-status'), error = r.dialog.querySelector('.ks-error');
  save.focus(); r.body.scrollTop = 260; r.emit({busy: true});
  assert.ok(r.dialog.querySelectorAll('.ks-switch').every(node => node.disabled)); assert.equal(r.key('refresh').disabled, true);
  assert.equal(status.textContent, '正在保存…'); save.click(); assert.deepEqual(r.calls, []);
  r.emit({error: '保存尚未确认'}); assert.equal(error.hidden, false); assert.equal(error.textContent, '保存尚未确认');
  assert.strictEqual(r.key('d:/a'), save); assert.equal(r.body.scrollTop, 260);
  r.emit({busy: false}); assert.strictEqual(r.doc.activeElement, save); assert.equal(save.disabled, false); assert.equal(r.key('refresh').disabled, false);
  r.emit({error: '', message: '已保存'}); assert.equal(error.hidden, true); assert.equal(status.textContent, '已保存');
  assert.equal(r.body.scrollTop, 260); assert.strictEqual(r.doc.activeElement, save);
  r.key('done').focus(); let prevented = false;
  r.dialog.fire('keydown', {key: 'Tab', preventDefault() { prevented = true; }});
  assert.equal(prevented, true); assert.strictEqual(r.doc.activeElement, r.key('close'));
  r.dialog.fire('keydown', {key: 'Escape', preventDefault() {}, stopPropagation() {}});
  assert.equal(r.closed(), 1); assert.equal(r.unsubscribed(), 1); assert.strictEqual(r.doc.activeElement, r.entry);
});

test('settings keep unloaded switches disabled while showing loading and scan failures', async t => {
  const r = await rig(t, {loaded: false, projects: []});
  assert.ok(r.dialog.querySelectorAll('.ks-switch').every(node => node.disabled));
  assert.equal(r.key('backend').disabled, true);
  assert.equal(r.key('native-concurrency').disabled, true); assert.equal(r.key('native-timeout').disabled, true); assert.equal(r.key('native-options-save').disabled, true);
  assert.match(r.dialog.querySelector('.ks-empty').textContent, /正在扫描/);
  r.emit({error: '宿主离线'}); assert.match(r.dialog.querySelector('.ks-empty').textContent, /尚未加载/);
  assert.equal(r.dialog.querySelector('.ks-error').textContent, '宿主离线');
  r.emit({loaded: true, error: '', projects: [{path: 'd:/a', name: '项目甲', autoSave: false, autoDelete: true}]});
  assert.equal(r.key('d:/a').disabled, false); assert.equal(r.dialog.querySelector('.ks-empty').hidden, true);
  assert.equal(r.dialog.querySelector('.ks-error').hidden, true);
  assert.equal(r.key('backend').disabled, false);
  assert.equal(r.key('native-concurrency').disabled, false); assert.equal(r.key('native-timeout').disabled, false); assert.equal(r.key('native-options-save').disabled, false);
});

test('settings offer an accessible backend choice and show the current read-only Local Server URL', async t => {
  const r = await rig(t), backend = r.key('backend'), box = r.dialog.querySelector('.ks-backend');
  assert.equal(backend.tagName, 'select'); assert.equal(backend.disabled, false); assert.equal(backend.value, 'native');
  assert.equal(box.querySelector('label').htmlFor, backend.id); assert.equal(box.querySelector('label').textContent, '记忆后端');
  assert.deepEqual(backend.children.map(node => [node.value, node.textContent]),
    [['native', 'PI 原生'], ['powercontext', 'PowerContext'], ['auto', '自动（优先 PowerContext）']]);
  const descriptions = backend.getAttribute('aria-describedby').split(' ').map(id => box.children.find(node => node.id === id));
  assert.ok(descriptions.every(Boolean));
  assert.match(descriptions[0].textContent, /切换后端不会迁移已有记忆/);
  assert.match(descriptions[1].textContent, /每个项目目录单独使用 pi-desktop\/workspace binding/);
  assert.match(descriptions[1].textContent, /缺失时自动建立独立 Scope/);
  assert.equal(box.querySelector('.ks-backend-url-input').value, 'http://127.0.0.1:18473');
  assert.equal(box.querySelectorAll('input').length, 1);
  backend.value = 'powercontext'; backend.fire('change'); assert.deepEqual(r.calls, [['backend', 'powercontext']]);
  r.emit({backend: 'powercontext', powerContextBaseUrl: 'http://127.0.0.1:19473'});
  assert.equal(backend.value, 'powercontext'); assert.equal(box.querySelector('.ks-backend-url-input').value, 'http://127.0.0.1:19473');
  backend.value = 'native'; backend.fire('change'); assert.deepEqual(r.calls.at(-1), ['backend', 'native']);
});

test('backend updates reuse controls and retain focus and scroll through saving, errors and recovery', async t => {
  const r = await rig(t), backend = r.key('backend'), rows = r.dialog.querySelectorAll('.ks-project');
  const created = r.doc.created; backend.focus(); r.body.scrollTop = 320;
  r.emit({}); r.emit({backend: 'powercontext'});
  assert.strictEqual(r.key('backend'), backend); assert.equal(r.doc.created, created);
  assert.deepEqual(r.dialog.querySelectorAll('.ks-project'), rows); assert.strictEqual(r.doc.activeElement, backend);
  r.emit({busy: true}); assert.equal(backend.disabled, true);
  backend.fire('change'); assert.deepEqual(r.calls, []); assert.equal(r.dialog.querySelector('.ks-status').textContent, '正在保存…');
  r.emit({error: '后端设置未能确认保存'});
  assert.equal(r.dialog.querySelector('.ks-error').textContent, '后端设置未能确认保存'); assert.equal(r.body.scrollTop, 320);
  r.emit({busy: false}); assert.strictEqual(r.doc.activeElement, backend); assert.equal(backend.disabled, false);
  r.emit({error: '', message: '已保存', backend: 'native'});
  assert.equal(backend.value, 'native'); assert.equal(r.dialog.querySelector('.ks-error').hidden, true);
  assert.equal(r.dialog.querySelector('.ks-status').textContent, '已保存');
  assert.equal(r.body.scrollTop, 320); assert.strictEqual(r.doc.activeElement, backend); assert.equal(r.doc.created, created);
  let prevented = false; r.dialog.fire('keydown', {key: 'Tab', preventDefault() { prevented = true; }});
  assert.equal(prevented, false); assert.strictEqual(r.doc.activeElement, backend);
  const focusable = r.dialog.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled)');
  assert.ok(focusable.includes(backend)); assert.strictEqual(focusable[1], backend);
  r.key('close').focus(); r.dialog.fire('keydown', {key: 'Tab', shiftKey: true, preventDefault() { prevented = true; }});
  assert.equal(prevented, true); assert.strictEqual(r.doc.activeElement, r.key('done'));
});
test('settings expose one-click sync that stays off until PowerContext is selected', async t => {
  const r = await rig(t), sync = r.key('sync');
  const status = r.dialog.querySelectorAll('p').find(node => node.id === 'knowstack-sync-status');
  assert.ok(status, '设置页必须有同步状态行');
  assert.equal(sync.textContent, '同步当前项目到 PowerContext');
  assert.equal(sync.disabled, true);
  assert.match(status.textContent, /切换到 PowerContext 后可把当前项目的 PI 原生记忆同步过去/);
  r.emit({backend: 'powercontext'});
  assert.equal(sync.disabled, false);
  assert.match(status.textContent, /只新增缺失条目/);
  sync.click(); await Promise.resolve();
  assert.deepEqual(r.calls, [['sync']]);
  r.emit({syncResult: {status: 'synced', added: 2, duplicates: 3, conflicts: 0, failed: 0, remaining: 0}});
  assert.equal(status.textContent, '已同步：新增 2，已存在 3，同名冲突 0，失败 0');
  r.emit({syncResult: {status: 'unverified', errorCode: 'BRIDGE_TIMEOUT', added: 20}});
  assert.equal(status.textContent, '同步未完成：BRIDGE_TIMEOUT（已新增 20）');
  r.emit({busy: true});
  assert.equal(sync.disabled, true);
  sync.click();
  assert.deepEqual(r.calls, [['sync']]);
});
test('settings show the effective route for automatic mode and keep the chosen backend selected', async t => {
  const r = await rig(t, {backend: 'auto'});
  const backend = r.key('backend');
  const route = r.dialog.querySelectorAll('p').find(node => node.id === 'knowstack-backend-route');
  assert.ok(route, '设置页必须显示当前实际路由');
  assert.equal(backend.value, 'auto');
  assert.equal(route.textContent, '当前使用：PI 原生（PowerContext 不可达，已自动降级：POWERCONTEXT_UNAVAILABLE）。');
  r.emit({route: 'powercontext'});
  assert.equal(route.textContent, '当前使用：PowerContext（自动检测正常）。');
  assert.equal(r.key('sync').disabled, false);
  r.emit({route: 'auto-fallback', fallbackReason: 'POWERCONTEXT_TIMEOUT'});
  assert.equal(route.textContent, '当前使用：PI 原生（PowerContext 不可达，已自动降级：POWERCONTEXT_TIMEOUT）。');
  assert.equal(r.key('sync').disabled, true);
  assert.match(r.dialog.querySelectorAll('p').find(node => node.id === 'knowstack-sync-status').textContent, /已降级到 PI 原生/);
  r.emit({busy: true}); backend.fire('change');
  assert.deepEqual(r.calls, []);
});

// 地址可编辑，保存时交由主进程做回环地址校验；输入过程中刷新不得覆盖正在编辑的值。
test('settings allow correcting the Local Server URL and save it explicitly', async t => {
  const r = await rig(t), input = r.key('server'), save = r.key('server-save');
  const {SETTINGS_CSS} = await modules;
  assert.match(SETTINGS_CSS, /ks-backend-url-input[^}]*var\(--ds-bg-elevated-opaque/);
  assert.match(SETTINGS_CSS, /ks-backend-url-input[^}]*var\(--ds-text-primary/);
  assert.match(SETTINGS_CSS, /ks-backend-select\{[^}]*var\(--ds-bg-elevated-opaque/);
  assert.match(SETTINGS_CSS, /ks-backend-select option\{[^}]*var\(--ds-text-primary/);
  assert.ok(input && save);
  assert.equal(input.value, 'http://127.0.0.1:18473');
  input.focus(); input.value = 'http://127.0.0.1:18481';
  r.emit({backend: 'auto', route: 'auto-fallback'});
  assert.equal(input.value, 'http://127.0.0.1:18481', '定时刷新不能覆盖正在输入的地址');
  save.click(); await Promise.resolve();
  assert.deepEqual(r.calls, [['server', 'http://127.0.0.1:18481']]);
  r.emit({busy: true}); assert.equal(save.disabled, true); save.click();
  assert.deepEqual(r.calls, [['server', 'http://127.0.0.1:18481']]);
});

test('settings show native scheduling defaults and save seconds as milliseconds without losing edit focus', async t => {
  const r = await rig(t), concurrency = r.key('native-concurrency'), timeout = r.key('native-timeout'), save = r.key('native-options-save');
  const {SETTINGS_CSS} = await modules, box = r.dialog.querySelector('.ks-native-options');
  assert.ok(box); assert.equal(box.querySelector('.ks-native-heading').textContent, '原生记忆调度');
  assert.equal(concurrency.type, 'number'); assert.equal(concurrency.getAttribute('min'), '1'); assert.equal(concurrency.getAttribute('max'), '4'); assert.equal(concurrency.getAttribute('step'), '1');
  assert.equal(timeout.type, 'number'); assert.equal(timeout.getAttribute('min'), '5'); assert.equal(timeout.getAttribute('max'), '60'); assert.equal(timeout.readOnly, true);
  assert.equal(concurrency.value, '2'); assert.equal(timeout.value, '30'); assert.equal(save.textContent, '保存');
  assert.match(SETTINGS_CSS, /ks-native-input[^}]*var\(--ds-bg-elevated-opaque/);
  assert.match(SETTINGS_CSS, /ks-native-input:focus-visible/);
  const focusable = r.dialog.querySelectorAll('button:not(:disabled), select:not(:disabled), input:not(:disabled)');
  assert.ok(focusable.includes(concurrency)); assert.ok(focusable.includes(timeout));
  concurrency.focus(); concurrency.value = '4'; timeout.focus(); timeout.value = '45'; r.body.scrollTop = 240;
  r.emit({nativeConcurrency: 3, nativeReadTimeout: 20000});
  assert.equal(concurrency.value, '3', '定时刷新应将未编辑的并发数恢复为已保存值'); assert.equal(timeout.value, '45', '定时刷新不能覆盖正在编辑的超时');
  assert.strictEqual(r.doc.activeElement, timeout); assert.equal(r.body.scrollTop, 240);
  save.focus(); save.click(); await Promise.resolve();
  assert.deepEqual(r.calls.at(-1), ['native-options', {nativeConcurrency: 3, nativeReadTimeout: 45000}]);
  const count = r.calls.length; r.emit({busy: true});
  assert.equal(concurrency.disabled, true); assert.equal(timeout.disabled, true); assert.equal(save.disabled, true);
  save.click(); assert.equal(r.calls.length, count);
  r.emit({busy: false, nativeConcurrency: 4, nativeReadTimeout: 45000, message: '已保存'});
  assert.strictEqual(r.doc.activeElement, save); assert.equal(r.body.scrollTop, 240);
  assert.equal(concurrency.value, '4'); assert.equal(timeout.value, '45');
});

test('settings pass invalid native option values to the server and never claim local success', async t => {
  const r = await rig(t), concurrency = r.key('native-concurrency'), timeout = r.key('native-timeout'), save = r.key('native-options-save');
  const status = r.dialog.querySelector('.ks-status'), error = r.dialog.querySelector('.ks-error');
  r.failNativeOptions(true); concurrency.value = '9'; timeout.value = '61'; save.focus(); save.click(); await Promise.resolve();
  assert.deepEqual(r.calls, [['native-options', {nativeConcurrency: 9, nativeReadTimeout: 61000}]]);
  assert.notEqual(status.textContent, '已保存');
  r.emit({busy: true, error: '', message: ''}); assert.equal(status.textContent, '正在保存…');
  r.emit({busy: false, error: '设置未能确认保存。请刷新核对后再操作。', message: ''});
  assert.equal(error.textContent, '设置未能确认保存。请刷新核对后再操作。');
  assert.equal(status.textContent, '设置即时保存 · 项目列表自动同步');
  assert.equal(concurrency.value, '2'); assert.equal(timeout.value, '30');
});
test('settings display the loaded plugin version so stale UI is identifiable', async t => {
  const r = await rig(t, {}, '0.9.8');
  const badge = r.dialog.querySelector('.ks-version');
  assert.ok(badge);
  assert.equal(badge.textContent, '0.9.8');
});
