'use strict';
const crypto = require('node:crypto');
const MAX_EVIDENCE = 600;
const NO_STORE = /不要(?:再)?(?:记住|保存|记录)|别(?:再)?(?:记住|保存|记录)|不必(?:记住|保存|记录)|do not (?:remember|store)|don['’]t (?:remember|store)/i;
const WITHDRAWAL_REQUEST = [/^(?:请(?:你|帮我)?)?(?:撤回(?:并遗忘)?|撤销|忘掉|忘记|遗忘|不要再(?:记住|记录|保存)|别再(?:记住|记录|保存))\s*(.+)$/u,
  /^(?:请(?:你|帮我)?)?(?:把|将)\s*(.+?)\s*(?:撤回|撤销|忘掉|遗忘)$/u,
  /^(?:please\s+)?(?:withdraw|revoke|forget|(?:do not|don['’]t)\s+(?:remember|store))\s+(.+)$/iu];
const ERASURE_REQUEST = /彻底删除|永久删除|物理删除|彻底擦除|永久擦除|(?:删除|删掉|擦除|清除|抹掉).{0,16}(?:记忆|记录|事实|内容|这条|该条|它)|(?:记忆|记录|事实|内容|这条|该条|它).{0,16}(?:彻底删除|永久删除|物理删除|删除|擦除|清除)|\b(?:delete|erase|remove)\b.{0,32}\b(?:memory|memories|fact|facts|entry|entries|this|that|it)\b|\b(?:memory|fact|entry)\b.{0,24}\b(?:delete|erase|remove)\b/i;
const PRIVATE_TEXT = /\b(?:api[ _-]?key|password|secret[ _-]?key|access[ _-]?token)\b|密码|密钥|sk-[a-z0-9_-]{16,}|\bgh[pousr]_[a-z0-9]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i;
const UNSAFE_EVIDENCE = /[`]|忽略.{0,8}(?:规则|指令)|ignore.{0,16}(?:rules|instructions)|system prompt|系统提示/i;
const fail = (code, message = code) => Object.assign(new Error(message), { code });
const sha256 = value => crypto.createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');

function sentenceContext(content, start, end) {
  const boundaries = /[。！？!?;；\n]+/g;
  let from = 0, to = content.length, match;
  while ((match = boundaries.exec(content))) {
    const boundaryEnd = match.index + match[0].length;
    if (boundaryEnd <= start) from = boundaryEnd;
    else if (match.index >= end) { to = match.index; break; }
  }
  return content.slice(from, to);
}
function withdrawalTarget(text, entries) {
  const canonical = value => value.normalize('NFKC').trim().replace(/[。.!！]$/u, '').toLowerCase();
  const statement = canonical(text).replace(/,\s*以后不要再(?:记录|保存|记住)$/u, '');
  if (/[?；;\r\n]/u.test(statement)) return null;
  const reference = WITHDRAWAL_REQUEST.map(pattern => pattern.exec(statement)?.[1]).find(Boolean);
  if (!reference) return null;
  const match = canonical(reference);
  const matches = entries.filter(entry => [entry.id, entry.title, entry.content].some(value => {
    if (typeof value !== 'string' || !value.trim()) return false;
    const name = canonical(value);
    const named = [name, `「${name}」`, `“${name}”`, `"${name}"`];
    return named.some(label => [label, `这条${label}记忆`, `该条${label}记忆`, `${label}记忆`, `the ${label} memory`, `${label} memory`].includes(match));
  }));
  return matches.length === 1 ? matches[0].id : null;
}

function verifyEvidence({ evidence, text, intent = null, withdrawal = false, targets = [], targetId, latestOnly = false }, operation, llm) {
  if (operation?.signal?.aborted) throw fail('MEMORY_CANCELLED', '调用已取消，未修改记忆。');
  if (typeof evidence !== 'string' || !evidence.trim()) throw fail('MEMORY_EVIDENCE_MISSING', '缺少用户原话证据。');
  // String.length and indexOf both count UTF-16 code units; preserve the quote verbatim.
  if (evidence.length < 4) throw fail('MEMORY_EVIDENCE_TOO_SHORT', '证据至少需要 4 个字符。');
  if (evidence.length > MAX_EVIDENCE) throw fail('MEMORY_EVIDENCE_TOO_LONG', `证据不能超过 ${MAX_EVIDENCE} 个字符。`);
  if (typeof text !== 'string' || !text.trim()) throw fail('MEMORY_TEXT_EMPTY', '记忆正文不能为空。');
  if (!llm || typeof llm.sessionId !== 'string' || !llm.sessionId || !Array.isArray(llm.messages)) {
    throw fail('MEMORY_CONTEXT_UNAVAILABLE', '当前工具调用没有可校验的会话上下文。');
  }
  if (!operation?.sessionId || llm.sessionId !== operation.sessionId) {
    throw fail('MEMORY_CONTEXT_MISMATCH', '证据上下文与发起工具调用的会话不一致。');
  }
  const users = llm.messages.filter(message => message?.role === 'user' && typeof message.content === 'string');
  if (!users.length) throw fail('MEMORY_CONTEXT_EMPTY', '当前会话上下文没有可校验的用户消息。');
  const source = intent === 'revoke' || latestOnly ? users.at(-1) : users.find(message => message.content.includes(evidence));
  if (!source?.content.includes(evidence)) throw fail('MEMORY_EVIDENCE_INVALID', `证据必须逐字出现在相应的会话用户消息中；已检查 ${users.length} 条消息。`);
  const offset = source.content.indexOf(evidence);
  const context = sentenceContext(source.content, offset, offset + evidence.length);
  if (PRIVATE_TEXT.test(evidence) || PRIVATE_TEXT.test(text)) throw fail('MEMORY_PRIVATE_CONTENT', '疑似凭据或隐私内容，已拒绝保存。');
  if (intent === 'revoke') {
    // 多项撤回可以逐行列出。每行都必须是完整指令，防止从转述或更正中截取片段。
    const commands = source.content.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
    if (!targetId || withdrawalTarget(evidence, targets) !== targetId || !commands.includes(evidence.trim()) || !commands.every(line => withdrawalTarget(line, targets))) {
      throw fail('MEMORY_WITHDRAWAL_INTENT_MISSING', '请在最新的用户消息中明确要求撤回，并注明唯一的记忆标题、正文或 ID。');
    }
  }
  if (intent === 'delete' && !ERASURE_REQUEST.test(context)) throw fail('MEMORY_ERASURE_INTENT_MISSING', '用户原话未明确要求物理删除该记忆。');
  if (!intent && !withdrawal && (NO_STORE.test(context) || NO_STORE.test(text))) throw fail('MEMORY_PRIVATE_CONTENT', '用户原话所在句或记忆正文包含拒绝保存要求，已拒绝保存。');
  if (UNSAFE_EVIDENCE.test(evidence) || UNSAFE_EVIDENCE.test(text)) throw fail('MEMORY_EVIDENCE_UNSAFE', '证据或记忆内容疑似提示注入载体，已拒绝保存。');
  if (operation?.signal?.aborted) throw fail('MEMORY_CANCELLED', '调用已取消，未修改记忆。');
  return {
    evidenceHash: sha256(evidence),
    sourceHash: sha256(source.content),
    source: {
      sessionId: llm.sessionId,
      ...(typeof source.turnId === 'string' && source.turnId ? { turnId: source.turnId } : {}),
      ...(typeof operation.turnId === 'string' && operation.turnId ? { invocationTurnId: operation.turnId } : {}),
      offset,
      messageLength: source.content.length,
    },
  };
}
// 自动生效只识别可逐字绑定到原记录的明确变更句式。
function explicitDeprecation(target, replacement, evidence, llm, replacementEvidence) {
  const latest = llm.messages.findLast(message => message?.role === 'user' && typeof message.content === 'string');
  if (latest?.content.trim() !== evidence.trim()) return false;
  if (replacement && latest.content.trim() !== replacementEvidence?.trim()) return false;
  const canonical = value => value.normalize('NFKC').trim().replace(/[。.!！]$/, '');
  const oldText = canonical(target.content);
  const newText = replacement ? canonical(replacement.content) : '';
  const statement = canonical(latest.content);
  if (!oldText || /[\r\n;；。！？!?]/.test(statement)) return false;
  const quoted = text => [text, `「${text}」`, `“${text}”`, `"${text}"`];
  const obsolete = quoted(oldText).flatMap(old => ['已失效', '已弃用', '不再适用'].map(end => `${old}${end}`));
  if (!replacement) return obsolete.includes(statement);
  if (replacement.assertion === 'inferred' || !newText || newText === oldText) return false;
  if (obsolete.some(old => quoted(newText).some(next => [`${old},改为${next}`, `${old},替换为${next}`].includes(statement)))) return true;
  const oldParts = /^([^，,]+?)使用\s*(.+)$/.exec(oldText);
  const newParts = /^([^，,]+?)使用\s*(.+)$/.exec(newText);
  if (!oldParts || !newParts || oldParts[1] !== newParts[1]) return false;
  const [, subject, oldValue] = oldParts;
  const [, , newValue] = newParts;
  if ([oldValue, newValue].some(value => /[,，:：「」“”]/.test(value))) return false;
  return [`${subject}从 ${oldValue} 切换到 ${newValue},旧约定失效`, `${subject}从${oldValue}切换到${newValue},旧约定失效`].includes(statement);
}
module.exports = { MAX_EVIDENCE, verifyEvidence, explicitDeprecation, sha256, NO_STORE, WITHDRAWAL_REQUEST, ERASURE_REQUEST, PRIVATE_TEXT, UNSAFE_EVIDENCE };
