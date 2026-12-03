'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServiceIds, SERVICE_IDS_FILE } = require('../service-ids.js');

const ID_A = 'a'.repeat(32);
const ID_B = 'b'.repeat(32);

function memoryFs(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    readText: async file => {
      if (!files.has(file)) { const error = new Error('missing'); error.code = 'ENOENT'; throw error; }
      return files.get(file);
    },
    writeText: async (file, body) => { files.set(file, body); },
  };
}
const doc = (value) => JSON.parse(value);

test('首次访问生成 32 位 id，写入 id 与路径键', async () => {
  const fs = memoryFs();
  const id = await createServiceIds(fs).idFor('c:\\proj\\a', { followDirectory: true });
  assert.match(id, /^[0-9a-f]{32}$/);
  const saved = doc(fs.files.get(SERVICE_IDS_FILE));
  assert.equal(saved.id, id);
  assert.equal(saved.paths['c:\\proj\\a'], id);
});

test('同一路径复用同一 id，不同路径各自独立', async () => {
  const fs = memoryFs();
  const store = createServiceIds(fs);
  const a = await store.idFor('c:\\proj\\a', { followDirectory: true });
  assert.equal(await store.idFor('c:\\proj\\a', { followDirectory: true }), a);
  const b = await store.idFor('c:\\proj\\b', { followDirectory: false });
  assert.notEqual(b, a);
  const saved = doc(fs.files.get(SERVICE_IDS_FILE));
  assert.deepEqual(Object.keys(saved.paths).sort(), ['c:\\proj\\a', 'c:\\proj\\b']);
});

test('主根目录搬走/复制后继承工作区 id（记忆跟随目录）', async () => {
  const fs = memoryFs({ [SERVICE_IDS_FILE]: JSON.stringify({ id: ID_A, paths: { 'd:\\old': ID_A } }) });
  const id = await createServiceIds(fs).idFor('e:\\moved', { followDirectory: true });
  assert.equal(id, ID_A);
  const saved = doc(fs.files.get(SERVICE_IDS_FILE));
  assert.equal(saved.paths['e:\\moved'], ID_A);
  assert.equal(saved.paths['d:\\old'], ID_A, '已有路径键被破坏');
});

test('次级根目录不继承工作区 id，保持隔离', async () => {
  const fs = memoryFs({ [SERVICE_IDS_FILE]: JSON.stringify({ id: ID_A, paths: { 'd:\\a': ID_A } }) });
  const id = await createServiceIds(fs).idFor('d:\\sibling', { followDirectory: false });
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.notEqual(id, ID_A, '次级目录复用了主目录身份，隔离会塌');
  const saved = doc(fs.files.get(SERVICE_IDS_FILE));
  assert.equal(saved.id, ID_A, '工作区 id 被改写');
  assert.equal(saved.paths['d:\\sibling'], id);
});

test('文件损坏或值非法时失败关闭，且不覆盖原文件', async () => {
  for (const body of ['{not json', '[]', JSON.stringify({ id: 'NOT-AN-ID' }), JSON.stringify({ paths: { 'd:\\x': 42 } }), JSON.stringify({ paths: [] })]) {
    const fs = memoryFs({ [SERVICE_IDS_FILE]: body });
    await assert.rejects(() => createServiceIds(fs).idFor('d:\\x'), error => error.code === 'POWERCONTEXT_IDENTITY_INVALID');
    assert.equal(fs.files.get(SERVICE_IDS_FILE), body, '损坏文件被覆盖');
  }
});

test('读取或写入不可用时抛出明确错误码', async () => {
  const readFailure = { readText: async () => { const error = new Error('denied'); error.code = 'PERMISSION_DENIED'; throw error; }, writeText: async () => {} };
  await assert.rejects(() => createServiceIds(readFailure).idFor('d:\\x'), error => error.code === 'POWERCONTEXT_IDENTITY_UNAVAILABLE');
  const fs = memoryFs();
  const writeFailure = { readText: fs.readText, writeText: async () => { throw new Error('denied'); } };
  await assert.rejects(() => createServiceIds(writeFailure).idFor('d:\\x'), error => error.code === 'POWERCONTEXT_IDENTITY_UNAVAILABLE');
});

test('并发初始化最终两个键都在且各自稳定', async () => {
  const fs = memoryFs();
  const store = createServiceIds(fs);
  const [a, b] = await Promise.all([
    store.idFor('d:\\a', { followDirectory: true }),
    store.idFor('d:\\b', { followDirectory: false }),
  ]);
  assert.match(a, /^[0-9a-f]{32}$/); assert.match(b, /^[0-9a-f]{32}$/); assert.notEqual(a, b);
  // 再各访问一次，确保缺键会被补齐而不是分叉
  assert.equal(await store.idFor('d:\\a', { followDirectory: true }), a);
  const second = await store.idFor('d:\\b', { followDirectory: false });
  assert.match(second, /^[0-9a-f]{32}$/);
  const final = doc(fs.files.get(SERVICE_IDS_FILE));
  assert.equal(final.paths['d:\\a'], a);
  assert.ok(final.paths['d:\\b']);
});

test('空文件视为尚未初始化', async () => {
  for (const body of ['', '   ', null]) {
    const fs = memoryFs({ [SERVICE_IDS_FILE]: body });
    const id = await createServiceIds(fs).idFor('d:\\x', { followDirectory: true });
    assert.match(id, /^[0-9a-f]{32}$/);
  }
});

test('已有文件里的其他路径条目保持不变', async () => {
  const fs = memoryFs({ [SERVICE_IDS_FILE]: JSON.stringify({ id: ID_A, paths: { 'd:\\keep': ID_B } }) });
  const id = await createServiceIds(fs).idFor('d:\\new', { followDirectory: false });
  const saved = doc(fs.files.get(SERVICE_IDS_FILE));
  assert.equal(saved.paths['d:\\keep'], ID_B);
  assert.equal(saved.paths['d:\\new'], id);
  assert.equal(saved.id, ID_A);
});