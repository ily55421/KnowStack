'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

// 只模拟节点、输入与焦点；真实布局和时延由 memory-performance-cdp.cjs 验证。
class Element {
  constructor(doc, tag) {
    Object.assign(this, { doc, tagName: tag, children: [], parentNode: null, dataset: {}, attributes: new Map(), events: new Map(),
      className: '', value: '', _text: '', disabled: false, hidden: false, open: false });
  }
  get textContent() { return this._text + this.children.map(node => node.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this._text = String(value); }
  get isConnected() { return this.doc.body.contains(this); }
  get lastElementChild() { return this.children.at(-1); }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  insertBefore(node, reference) {
    node.remove(); const index = reference === null ? this.children.length : this.children.indexOf(reference);
    assert.ok(index >= 0); this.children.splice(index, 0, node); node.parentNode = this;
  }
  remove() { if (this.parentNode) { const nodes = this.parentNode.children; nodes.splice(nodes.indexOf(this), 1); this.parentNode = null; } }
  replaceChildren(...nodes) { for (const node of [...this.children]) node.remove(); this._text = ''; this.append(...nodes); }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
  addEventListener(name, listener) { if (!this.events.has(name)) this.events.set(name, []); this.events.get(name).push(listener); }
  fire(name) { for (const listener of this.events.get(name) ?? []) listener({ target: this }); }
  focus() { this.doc.activeElement = this; }
  querySelectorAll(selector) {
    const match = node => selector.startsWith('.') ? node.className.split(' ').includes(selector.slice(1)) : node.tagName === selector;
    return this.children.flatMap(node => [...(match(node) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  setCustomValidity(value) { this.validityMessage = value; }
  scrollIntoView() {}
}
async function rig(t, entries) {
  const {createMemoryEditor} = await import('../renderer/memory-editor.mjs');
  const {mountMemoryEditor} = await import('../renderer/memory-ui.mjs');
  const project = {key: 'fixture', name: '模拟项目', path: 'd:/mock'};
  let source = entries, reads = 0;
  const controller = createMemoryEditor({projects: async () => [project], async read() {
    reads++; return {project, backend: 'json-file', stamp: 'mock-' + reads, entries: source,
      recallIds: source.filter(entry => ['confirmed', 'unverified', undefined].includes(entry.governance?.status)).map(entry => entry.id)};
  }, govern: async () => { throw Error('测试不执行写入'); }});
  await controller.load();
  const doc = {createElement(tag) { return new Element(doc, tag); }, createElementNS(_ns, tag) { return new Element(doc, tag); },
    defaultView: {crypto: {randomUUID: () => 'mock-confirm'}}};
  doc.body = new Element(doc, 'body'); doc.activeElement = doc.body;
  const diagnostics = {}, dispose = mountMemoryEditor(doc.body, controller, () => {}, doc, {diagnostics});
  t.after(() => { dispose(); controller.stop(); });
  return {doc, controller, diagnostics, setEntries: value => { source = value; }, row: id => doc.body.querySelectorAll('.km-item').find(node => node.dataset.id === id)};
}
const history = () => Array.from({length: 5}, (_, index) => ({revision: index + 1, status: 'confirmed', title: '旧标题' + index, content: '模拟历史正文' + index}));

test('普通输入只更新本行，不重建全表派生、不格式化收起历史、不重复传播 disabled', async t => {
  const entries = Array.from({length: 200}, (_, index) => ({id: 'item-' + index, title: '模拟规则' + index, content: '模拟记忆正文', governance: {status: 'confirmed', revision: 6, history: history()}}));
  entries.push({id: 'candidate', title: '待审候选', content: '模拟候选', governance: {status: 'candidate'}});
  const r = await rig(t, entries), row = r.row('item-0'), field = row.querySelector('textarea');
  const initial = {...r.diagnostics}; field.focus();
  field.value = '第一次修改'; field.fire('input');
  const dirty = {...r.diagnostics};
  for (let index = 0; index < 20; index++) { field.value = '中文输入' + index; field.fire('input'); }
  for (const key of ['idMapRebuilds', 'recallSetRebuilds', 'groupRebuilds', 'projectOptionRebuilds']) assert.equal(r.diagnostics[key], initial[key], key);
  assert.equal(r.diagnostics.rowSyncs - initial.rowSyncs, 21);
  assert.equal(r.diagnostics.disabledPasses - initial.disabledPasses, 1, '仅 dirty 从 false 变 true 时批量传播');
  assert.equal(r.diagnostics.disabledRows, dirty.disabledRows);
  assert.equal(r.diagnostics.historyFormats ?? 0, 0);
  assert.strictEqual(r.row('item-0'), row); assert.strictEqual(r.doc.activeElement, field);
  assert.equal(r.controller.entry('item-0').content, '中文输入19');
  assert.equal(r.doc.body.querySelector('.km-filter-active').querySelector('.km-filter-count').textContent, '200');
  assert.equal(r.doc.body.querySelector('.km-filter-other').querySelector('.km-filter-count').textContent, '1');
  field.value = ''; field.fire('input');
  assert.equal(field.getAttribute('aria-invalid'), 'true'); assert.ok(field.validityMessage); assert.equal(r.doc.body.querySelector('.km-save').disabled, true);
});

test('历史首次展开才格式化，重复展开及普通输入复用缓存，治理修订后更新', async t => {
  const entry = {id: 'one', title: '规则', content: '正文', governance: {status: 'confirmed', revision: 6, history: history()}};
  const r = await rig(t, [entry]), details = r.row('one').querySelector('details');
  assert.equal(details.querySelector('p').textContent, '');
  details.open = true; details.fire('toggle');
  assert.match(details.textContent, /修订 1.*已确认/); assert.equal(r.diagnostics.historyFormats, 1);
  details.open = false; details.fire('toggle'); details.open = true; details.fire('toggle');
  r.controller.update('one', 'content', '新正文'); assert.equal(r.diagnostics.historyFormats, 1);
  r.setEntries([{...entry, governance: {...entry.governance, revision: 7, history: [...entry.governance.history, {revision: 6, status: 'confirmed', title: '第六版', content: '第六版正文'}]}}]);
  await r.controller.load();
  assert.strictEqual(r.row('one').querySelector('details'), details); assert.equal(r.diagnostics.historyFormats, 2); assert.match(details.textContent, /第六版正文/);
});

test('标题引用仅同步关联行，中文组合输入不回写输入值，结构变化重建计数正确', async t => {
  const r = await rig(t, [
    {id: 'one', title: '原标题', content: '正文', governance: {status: 'confirmed'}},
    {id: 'two', title: '替代规则', content: '正文二', governance: {status: 'confirmed', supersedes: 'one'}},
    {id: 'three', title: '无关联', content: '正文三', governance: {status: 'confirmed'}},
  ]);
  const field = r.row('one').querySelector('input'); field.focus();
  let writes = 0, value = field.value;
  Object.defineProperty(field, 'value', {configurable: true, get: () => value, set: next => {writes++; value = next;}});
  field.fire('compositionstart'); field.value = '组合中的中文'; const before = writes, syncs = r.diagnostics.rowSyncs;
  field.fire('input'); field.fire('compositionend');
  assert.equal(writes, before, '同步校验不能覆盖输入法正在组合的值'); assert.strictEqual(r.doc.activeElement, field);
  assert.equal(r.diagnostics.rowSyncs - syncs, 2); assert.match(r.row('two').textContent, /前序记忆：组合中的中文/);
  const groups = r.diagnostics.groupRebuilds; r.controller.remove('three'); assert.equal(r.diagnostics.groupRebuilds, groups + 1);
  assert.equal(r.doc.body.querySelector('.km-filter-active').querySelector('.km-filter-count').textContent, '2');
});

test('稳定文件错误码在编辑器读取失败时保留可操作说明', async t => {
  const {createMemoryEditor, MEMORY_ERRORS} = await import('../renderer/memory-editor.mjs');
  for (const code of ['JSON_FILE_TIMEOUT', 'JSON_FILE_BUSY', 'MEMORY_QUEUE_TIMEOUT', 'MEMORY_CANCELLED', 'PLUGIN_UNLOADED', 'MEMORY_STORAGE_LIMIT']) {
    const editor = createMemoryEditor({projects: async () => { throw Object.assign(Error(code), {code}); }});
    try { await editor.load(); assert.equal(editor.getState().error, MEMORY_ERRORS[code]); assert.equal(editor.getState().loaded, false); }
    finally { editor.stop(); }
  }
});

test('大列表每页最多100条，跨页保留草稿、全量计数及新增定位', async t => {
  const entries = Array.from({length:201},(_,index)=>({id:'page-'+index,title:'规则'+index,content:'完整正文'+index,governance:{status:'unverified'}}));
  const r = await rig(t, entries);
  assert.equal(r.doc.body.querySelectorAll('.km-item').length,100);
  assert.match(r.doc.body.querySelector('.km-page-info').textContent,/1 \/ 3.*201/);
  r.controller.update('page-0','content','第一页草稿');
  r.doc.body.querySelector('.km-page-next').fire('click');
  assert.equal(r.doc.body.querySelectorAll('.km-item').length,100);assert.ok(r.row('page-100'));assert.equal(r.row('page-0'),undefined);
  r.controller.update('page-100','content','第二页草稿');
  r.doc.body.querySelector('.km-page-previous').fire('click');
  assert.equal(r.row('page-0').querySelector('textarea').value,'第一页草稿');
  assert.equal(r.controller.getState().entries.length,201);assert.equal(r.controller.entry('page-100').content,'第二页草稿');
  r.doc.body.querySelector('.km-add').fire('click');
  assert.match(r.doc.body.querySelector('.km-page-info').textContent,/3 \/ 3.*202/);
  assert.equal(r.doc.body.querySelectorAll('.km-item').length,2);
  assert.equal(r.doc.activeElement,r.doc.body.querySelectorAll('.km-item').at(-1).querySelector('input'));
});
