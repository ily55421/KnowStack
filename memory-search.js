'use strict';

const MAX_QUERY_LENGTH = 512;
const MAX_QUERY_TERMS = 64;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 8;
const MAX_RESPONSE_BYTES = 12 * 1024;

function normalize(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
}
function tokenize(value) {
  const terms = new Set();
  const text = normalize(value);
  for (const match of text.matchAll(/[a-z0-9][a-z0-9_./:+#-]*/g)) terms.add(match[0]);
  for (const match of text.matchAll(/\p{Script=Han}+/gu)) {
    const chars = Array.from(match[0]);
    if (chars.length === 1) terms.add(chars[0]);
    for (const width of [2, 3]) {
      for (let index = 0; index + width <= chars.length; index++) terms.add(chars.slice(index, index + width).join(''));
    }
  }
  return [...terms];
}
function searchError(code) { return Object.assign(new Error(code), { code }); }
function validateSearch(query, limit = DEFAULT_LIMIT) {
  if (typeof query !== 'string') throw searchError('MEMORY_QUERY_INVALID');
  const normalizedQuery = normalize(query);
  if (!normalizedQuery) throw searchError('MEMORY_QUERY_EMPTY');
  if (Array.from(query).length > MAX_QUERY_LENGTH) throw searchError('MEMORY_QUERY_TOO_LONG');
  const terms = tokenize(normalizedQuery);
  if (!terms.length) throw searchError('MEMORY_QUERY_UNSEARCHABLE');
  if (terms.length > MAX_QUERY_TERMS) throw searchError('MEMORY_QUERY_TOO_COMPLEX');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw searchError('MEMORY_SEARCH_LIMIT_INVALID');
  return { query: normalizedQuery, terms, limit };
}
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const preparedSnapshots = new WeakMap();
function preparedEntries(entries) {
  if (Object.isFrozen(entries) && preparedSnapshots.has(entries)) return preparedSnapshots.get(entries);
  const prepared = entries.map(entry => ({ entry, title: normalize(entry.title), content: normalize(entry.content), idKey: normalize(entry.id) }));
  if (Object.isFrozen(entries)) preparedSnapshots.set(entries, prepared);
  return prepared;
}
function searchEntries(entries, query, limit = DEFAULT_LIMIT) {
  const validated = validateSearch(query, limit);
  const { query: normalizedQuery, terms } = validated;
  const hits = [];
  for (const { entry, title, content, idKey } of preparedEntries(entries)) {
    const titleTerms = terms.filter(term => title.includes(term));
    const contentTerms = terms.filter(term => content.includes(term));
    if (!titleTerms.length && !contentTerms.length) continue;
    const coverage = new Set([...titleTerms, ...contentTerms]).size / terms.length;
    const longQuery = terms.length >= 10;
    const relevant = longQuery
      ? titleTerms.length >= 2 || (titleTerms.length >= 1 && coverage >= 0.2) || (contentTerms.length >= 3 && coverage >= 0.4)
      : terms.length <= 2 || titleTerms.length >= 1 || (contentTerms.length >= 2 && coverage >= 0.35);
    if (!relevant) continue;
    const score = (title.includes(normalizedQuery) ? 100 : 0) + (content.includes(normalizedQuery) ? 35 : 0)
      + titleTerms.length * 10 + contentTerms.length * 2 + coverage * 10;
    hits.push({ entry, score, titleKey: title, idKey,
      matchedFields: [...(titleTerms.length ? ['title'] : []), ...(contentTerms.length ? ['content'] : [])] });
  }
  hits.sort((a, b) => b.score - a.score || compareText(a.titleKey, b.titleKey) || compareText(a.idKey, b.idKey));
  return { hits: hits.slice(0, validated.limit), matchedCount: hits.length, limit: validated.limit,
    hasMore: hits.length > validated.limit };
}

const utf8Bytes = value => Buffer.byteLength(value, 'utf8');
function fitSearchResponse(base, hits, matchedCount, limit, maxBytes = MAX_RESPONSE_BYTES) {
  const result = { ...base, entries: [], matchedCount, returnedCount: 0, limit,
    hasMore: matchedCount > hits.length, truncatedResults: false };
  let sizeTruncated = false, omitted = false;
  for (const hit of hits) {
    const entry = hit.entry;
    const candidate = { id: entry.id, title: entry.title, content: entry.content, matchedFields: hit.matchedFields };
    const whole = [...result.entries, candidate];
    if (utf8Bytes(JSON.stringify({ ...result, entries: whole, returnedCount: whole.length })) <= maxBytes) {
      // 按最终布尔值计量：JSON 的 false 比 true 多一个字节。
      result.entries.push(candidate);
      result.returnedCount = result.entries.length;
      continue;
    }

    const chars = Array.from(entry.content);
    let low = 0, high = chars.length, best = '', bestChars = 0, foundFit = false;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const content = chars.slice(0, middle).join('');
      const clipped = { ...candidate, content, contentTruncated: middle < chars.length };
      const proposal = [...result.entries, clipped];
      if (utf8Bytes(JSON.stringify({ ...result, entries: proposal, returnedCount: proposal.length,
        truncatedResults: true })) <= maxBytes) {
        best = content;
        bestChars = middle;
        foundFit = true;
        low = middle + 1;
      } else high = middle - 1;
    }
    if (!foundFit) {
      omitted = true;
      result.truncatedResults = true;
      sizeTruncated = true;
      continue;
    }
    result.entries.push({ ...candidate, content: best, contentTruncated: bestChars < chars.length });
    result.returnedCount = result.entries.length;
    sizeTruncated ||= bestChars < chars.length;
    result.truncatedResults = sizeTruncated;
  }
  result.hasMore = result.hasMore || omitted || result.returnedCount < hits.length;
  result.truncatedResults = sizeTruncated;
  return result;
}
module.exports = {
  MAX_QUERY_LENGTH, MAX_QUERY_TERMS, DEFAULT_LIMIT, MAX_LIMIT, MAX_RESPONSE_BYTES,
  normalize, tokenize, validateSearch, searchEntries, fitSearchResponse, utf8Bytes,
};
