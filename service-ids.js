'use strict';
// 项目目录身份：.knowstack/service-ids.json
//   { "id": "<uuid32>", "paths": { "<规范化路径>": "<uuid32>" } }
// - paths 按规范化路径分键，保证多根项目组里每个根目录各自独立；
// - id 是“工作区自身”的身份：主根目录（session 目录 == 项目主目录）在没有自身键时继承它，
//   因此把目录连同 .knowstack/service-ids.json 一起复制/搬走后，仍会沿用同一身份。
const crypto = require('node:crypto');

const SERVICE_IDS_FILE = '.knowstack/service-ids.json';
const MAX_ENTRIES = 4096;
const VALID_ID = /^[0-9a-f]{32}$/;
const fail = code => Object.assign(new Error(code), { code });
const newId = () => crypto.randomUUID().replace(/-/g, '');

function normalize(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('POWERCONTEXT_IDENTITY_INVALID');
  const paths = value.paths === undefined ? {} : value.paths;
  if (value.id !== undefined && (typeof value.id !== 'string' || !VALID_ID.test(value.id))) throw fail('POWERCONTEXT_IDENTITY_INVALID');
  if (!paths || typeof paths !== 'object' || Array.isArray(paths)) throw fail('POWERCONTEXT_IDENTITY_INVALID');
  const entries = Object.entries(paths);
  if (entries.length > MAX_ENTRIES) throw fail('POWERCONTEXT_IDENTITY_INVALID');
  for (const [key, id] of entries) {
    // 文件被人工改坏时失败关闭，绝不覆盖后重新发号（否则记忆会被静默拆走）。
    if (!key || key !== key.trim() || typeof id !== 'string' || !VALID_ID.test(id)) throw fail('POWERCONTEXT_IDENTITY_INVALID');
  }
  return { ...(value.id ? { id: value.id } : {}), paths: { ...paths } };
}

function createServiceIds({ readText, writeText }) {
  if (typeof readText !== 'function' || typeof writeText !== 'function') {
    throw new TypeError('service-ids requires readText and writeText');
  }
  const missing = error => ['ENOENT', 'NOT_FOUND', 'ENOTDIR'].includes(error?.code);

  async function load() {
    let body;
    try { body = await readText(SERVICE_IDS_FILE); }
    catch (error) {
      if (missing(error)) return { paths: {} };
      throw fail('POWERCONTEXT_IDENTITY_UNAVAILABLE');
    }
    if (body === null || body === undefined || String(body).trim() === '') return { paths: {} };
    let parsed;
    try { parsed = JSON.parse(String(body)); } catch { throw fail('POWERCONTEXT_IDENTITY_INVALID'); }
    return normalize(parsed);
  }

  async function save(doc) {
    try { await writeText(SERVICE_IDS_FILE, `${JSON.stringify(doc, null, 2)}\n`); }
    catch { throw fail('POWERCONTEXT_IDENTITY_UNAVAILABLE'); }
  }

  // followDirectory: 该目录是工作区主根（session 目录 == 项目主目录）时，允许继承 doc.id，
  // 使目录连同文件被搬走/复制后仍绑定同一份记忆；次级根目录只用 paths，保持隔离。
  async function idFor(canonicalPath, { followDirectory = false } = {}) {
    const key = typeof canonicalPath === 'string' ? canonicalPath.trim() : '';
    if (!key) throw fail('POWERCONTEXT_PROJECT_REQUIRED');
    const doc = await load();
    if (doc.paths[key]) return doc.paths[key];
    if (followDirectory && doc.id) {
      const inherited = { ...doc, paths: { ...doc.paths, [key]: doc.id } };
      await save(inherited);
      const confirmed = await load();
      return confirmed.paths[key] ?? doc.id;
    }
    const id = newId();
    const next = { ...doc, ...(followDirectory && !doc.id ? { id } : {}), paths: { ...doc.paths, [key]: id } };
    await save(next);
    // 读回：并发初始化可能互相覆盖，缺键则合并重写一次再确认。
    const second = await load();
    if (second.paths[key]) return second.paths[key];
    await save({ ...second, paths: { ...second.paths, [key]: id } });
    const third = await load();
    if (third.paths[key]) return third.paths[key];
    throw fail('POWERCONTEXT_IDENTITY_UNAVAILABLE');
  }

  return { file: SERVICE_IDS_FILE, idFor, load };
}

module.exports = { createServiceIds, SERVICE_IDS_FILE, VALID_ID };