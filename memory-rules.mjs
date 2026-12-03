// 三条写入入口共用规则；读取历史条目时不强行迁移内容。
export const MAX_ENTRIES = 2000;
export const TITLE_LIMIT = 24;
export const CONTENT_LIMIT = 300;
const credential = /-----BEGIN .*PRIVATE KEY-----|\bsk-[a-zA-Z0-9]{20,}|\b(?:api[_-]?key|password|token)\s*[:=]\s*["']?[^\s"']{12,}/i;
const fail = (code, message) => Object.assign(new Error(message), { code });

export function entryIssues(entry, baseline) {
  const issues = {};
  for (const [field, limit, name] of [['title', TITLE_LIMIT, '标题'], ['content', CONTENT_LIMIT, '正文']]) {
    const value = entry?.[field];
    if (typeof value !== 'string') { issues[field] = `${name}必须是文本。`; continue; }
    // 保留未改动的历史字段，修正其他条目或删除时不被旧数据阻断。
    if (baseline && value === baseline[field]) continue;
    const clean = value.trim();
    if (!clean || clean.length > limit || (field === 'title' && /[\r\n]/.test(clean))) {
      issues[field] = `${name}须为 1–${limit} 字${field === 'title' ? '，且不能换行' : ''}。`;
    } else if (credential.test(clean)) issues[field] = `${name}含疑似凭据，请移除后再保存。`;
  }
  return issues;
}

export function cleanEntry(entry, baseline) {
  const issues = entryIssues(entry, baseline);
  if (Object.keys(issues).length) throw fail('INVALID_ENTRIES', Object.values(issues).join(' '));
  return { title: entry.title.trim(), content: entry.content.trim() };
}

export function checkCapacity(count) {
  if (count > MAX_ENTRIES) throw fail('MEMORY_CAPACITY_EXCEEDED', `项目记忆最多 ${MAX_ENTRIES} 条，请先整理已有条目。`);
}

export function cleanEntries(entries, baselineEntries = []) {
  if (!Array.isArray(entries)) throw fail('INVALID_ENTRIES', '记忆条目必须是列表。');
  checkCapacity(entries.length);
  const baseline = new Map(baselineEntries.map(entry => [entry.id, entry]));
  const seen = new Set();
  return entries.map(entry => {
    if (!entry || Object.keys(entry).some(key => !['id', 'title', 'content'].includes(key)) || typeof entry.id !== 'string' || !entry.id.trim()) {
      throw fail('INVALID_ENTRIES', '每条记忆须有有效 ID、标题和正文。');
    }
    const id = entry.id.trim();
    if (seen.has(id)) throw fail('INVALID_ENTRIES', '条目 ID 不能重复。');
    seen.add(id);
    return { id, ...cleanEntry(entry, baseline.get(id)) };
  });
}

// 一键同步：把原生条目并入目标后端。按「标题 + 正文」完全一致视为已存在；
// 同名但正文不同不覆盖、记为冲突（同步只新增，从不改写或删除目标端已有内容）。
export function planSync(nativeEntries, targetEntries) {
  const norm = value => String(value ?? '').normalize('NFKC').trim();
  const seen = new Set();
  const titles = new Set();
  for (const entry of targetEntries ?? []) {
    seen.add(`${norm(entry?.title)}\u0000${norm(entry?.content)}`);
    titles.add(norm(entry?.title));
  }
  const additions = [], duplicates = [], conflicts = [];
  for (const entry of nativeEntries ?? []) {
    const title = String(entry?.title ?? ''), content = String(entry?.content ?? '');
    if (!content.trim()) continue;
    const key = `${norm(title)}\u0000${norm(content)}`;
    if (seen.has(key)) { duplicates.push(title); continue; }
    if (titles.has(norm(title))) { conflicts.push(title); continue; }
    seen.add(key); titles.add(norm(title));
    additions.push({ title, content });
  }
  return { additions, duplicates, conflicts };
}
