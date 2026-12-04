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
  const deprecate = r.key('d:/a:deprecate');
  assert.equal(deprecate.getAttribute('aria-checked'), 'false');
  assert.match(deprecate.getAttribute('aria-label'), /允许模型弃用记忆/);
  assert.match(del.getAttribute('aria-label'), /允许模型撤回记忆/);
  assert.equal(r.key('default-deprecate'), undefined);
  save.click(); deprecate.click(); del.click(); defaults.click();
  assert.deepEqual(r.calls, [['project', 'd:/a', true, 'autoSave'], ['project', 'd:/a', true, 'autoDeprecate'], ['project', 'd:/a', false, 'autoDelete'], ['default', true, 'autoSave']]);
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
  assert.match(r.dialog.querySelector('.ks-empty').textContent, /正在扫描/);
  const storage = r.dialog.querySelectorAll('p').find(node => node.id === 'knowstack-storage-path');
  assert.ok(storage); assert.match(storage.textContent, /正在读取项目绑定/);
  r.emit({error: '宿主离线'});
  assert.match(r.dialog.querySelector('.ks-empty').textContent, /尚未加载/);
  assert.match(storage.textContent, /存储位置未确认/);
  assert.equal(r.dialog.querySelector('.ks-error').textContent, '宿主离线');
  r.emit({loaded: true, error: '', projects: [{path: 'd:/a', name: '项目甲', autoSave: false, autoDelete: true}]});
  assert.equal(r.key('d:/a').disabled, false); assert.equal(r.dialog.querySelector('.ks-empty').hidden, true);
  assert.equal(r.dialog.querySelector('.ks-error').hidden, true);
  assert.match(storage.textContent, /memory\.json/);
});

test('settings describe the per-project JSON file and expose no backend, server, sync or native controls', async t => {
  const r = await rig(t);
  const box = r.dialog.querySelector('.ks-storage');
  assert.ok(box, '设置页必须有存储位置区块');
  assert.equal(box.querySelector('.ks-native-heading').textContent, '记忆存储位置');
  assert.match(box.textContent, /一个项目一个文件/);
  assert.match(box.textContent, /不使用宿主数据库/);
  const storage = r.dialog.querySelectorAll('p').find(node => node.id === 'knowstack-storage-path');
  assert.equal(storage.getAttribute('role'), 'status');
  assert.match(storage.textContent, /memory\.json/);
  // 旧后端控件必须彻底消失，避免用户在已移除的后端之间切换。
  for (const key of ['backend', 'server', 'server-save', 'sync', 'native-concurrency', 'native-timeout', 'native-options-save']) {
    assert.equal(r.key(key), undefined, `不应再渲染 ${key} 控件`);
  }
  assert.equal(r.dialog.querySelectorAll('select').length, 0);
  assert.equal(r.dialog.querySelectorAll('input').length, 0);
  // 只保留项目开关与默认开关，点击仍然只触发项目/默认动作。
  assert.ok(r.dialog.querySelectorAll('.ks-switch').length >= 3);
  r.key('d:/a').click(); r.key('default').click();
  assert.deepEqual(r.calls, [['project', 'd:/a', false, 'autoSave'], ['default', false, 'autoSave']]);
});

test('settings display the loaded plugin version so stale UI is identifiable', async t => {
  const r = await rig(t, {}, '0.9.18');
  const badge = r.dialog.querySelector('.ks-version');
  assert.ok(badge);
  assert.equal(badge.textContent, '0.9.18');
});
