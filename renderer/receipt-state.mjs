export function unwrapResult(value, depth = 0) {
  if (depth > 3 || !value || typeof value !== 'object') return null;
  if (typeof value.status === 'string') return value;
  if (value.details) { const result = unwrapResult(value.details, depth + 1); if (result) return result; }
  for (const block of value.content ?? []) {
    if (block?.type === 'text') { try { const result = unwrapResult(JSON.parse(block.text), depth + 1); if (result) return result; } catch {} }
  }
  return null;
}
// 操作回执表示本次调用结果；条目治理状态由 memory-ui 单独解释。
export const STATUS_LABELS = {
  read: '已完整读取项目记忆', searched: '已检索相关记忆', saved: '已保存 · 回读验证成功', awaiting_review: '已保存为候选 · 尚未生效',
  updated: '已修改 · 回读验证成功', deleted: '已删除 · 回读验证成功',
  deprecated: '已弃用 · 回读验证成功', superseded: '已弃用并替代 · 回读验证成功',
  saving: '正在保存，请勿重载', skipped: '已跳过重复内容', confirmed: '治理状态：已确认',
  candidate: '已保存为候选 · 尚未生效', rejected: '候选已拒绝 · 保留审核记录', revoked: '已撤回 · 不等于物理删除',
  failed: '操作未完成', unverified: '操作结果待确认 · 请核对项目记忆，不要重复提交', expired: '审核已过期 · 尚未启用',
};
export const OPERATION_ERRORS = {
  JSON_FILE_TIMEOUT: '记忆文件操作超时。请重新读取核对；结果待确认时不要重复提交。',
  JSON_FILE_BUSY: '记忆文件仍有操作未结束，请稍后重新读取；不要重复提交写入。',
  MEMORY_QUEUE_TIMEOUT: '等待记忆操作超时，请稍后重新读取后再操作。',
  MEMORY_CANCELLED: '记忆操作已取消，请重新读取核对当前内容。',
  PLUGIN_UNLOADED: '插件已卸载，请重新打开项目记忆。',
  MEMORY_STORAGE_LIMIT: '记忆文件超过容量限制，请先备份并整理 .knowstack/memory.json 后重新读取。',
};
