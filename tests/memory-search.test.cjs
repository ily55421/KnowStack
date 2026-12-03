'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_RESPONSE_BYTES, normalize, tokenize, validateSearch, searchEntries, fitSearchResponse, utf8Bytes,
} = require('../memory-search.js');

const entry = (id, title, content) => ({ id, title, content });

test('NFKC search matches full-width identifiers and Han bigrams/trigrams', () => {
  assert.equal(normalize(' ＮＰＭ  缓存结构升级 '), 'npm 缓存结构升级');
  const records = [entry('npm', 'NPM 构建缓存配置', '使用 npm run build。'), entry('other', '其他规则', '无关内容')];
  const result = searchEntries(records, 'ＮＰＭ');
  assert.equal(result.hits[0].entry.id, 'npm');
  const han = searchEntries(records, '缓存结构');
  assert.equal(han.hits[0].entry.id, 'npm');
  assert.ok(tokenize('缓存结构').includes('缓存'));
});

test('title phrase ranks above body-only phrase and tie ordering is stable', () => {
  const records = [
    entry('z', '部署流程', '其他说明'),
    entry('body', '运维笔记', '部署流程'),
    entry('b', '部署流程', '第一条'),
    entry('a', '部署流程', '第二条'),
  ];
  const result = searchEntries(records, '部署流程', 8);
  assert.equal(result.hits[0].entry.id, 'a');
  assert.equal(result.hits[1].entry.id, 'b');
  assert.ok(result.hits.findIndex(hit => hit.entry.id === 'body') > result.hits.findIndex(hit => hit.entry.id === 'z'));
  assert.equal(result.hits[0].matchedFields.includes('title'), true);
});

test('search results obey requested result cap and retain total match count', () => {
  const records = Array.from({ length: 20 }, (_, index) => entry(`id-${index}`, `部署规则 ${index}`, '按部署手册执行'));
  const result = searchEntries(records, '部署', 5);
  assert.equal(result.hits.length, 5);
  assert.equal(result.matchedCount, 20);
  assert.equal(result.hasMore, true);
  const response = fitSearchResponse({ status: 'searched', readToken: 'token' }, result.hits, result.matchedCount, result.limit);
  assert.equal(response.hasMore, true);
  assert.equal(response.truncatedResults, false);
  assert.ok(response.entries.every(item => !item.contentTruncated));
  assert.ok(utf8Bytes(JSON.stringify(response)) <= MAX_RESPONSE_BYTES);
});
test('search input rejects empty, oversized, complex and invalid limits', () => {
  for (const [query, limit, code] of [
    ['', undefined, 'MEMORY_QUERY_EMPTY'],
    ['a'.repeat(513), undefined, 'MEMORY_QUERY_TOO_LONG'],
    [Array.from({ length: 40 }, (_, index) => String.fromCharCode(0x4e00 + index)).join(''), undefined, 'MEMORY_QUERY_TOO_COMPLEX'],
    ['deploy', 0, 'MEMORY_SEARCH_LIMIT_INVALID'],
    ['deploy', 9, 'MEMORY_SEARCH_LIMIT_INVALID'],
    [null, undefined, 'MEMORY_QUERY_INVALID'],
  ]) assert.throws(() => validateSearch(query, limit), error => error.code === code);
  assert.equal(validateSearch('deploy').limit, 5);
  assert.equal(validateSearch('x'.repeat(512)).query.length, 512);
  assert.throws(() => validateSearch('x'.repeat(513)), error => error.code === 'MEMORY_QUERY_TOO_LONG');
});

test('response fitter truncates long content and stays within UTF-8 byte budget', () => {
  const hit = { entry: entry('large', '部署说明', '部署'.repeat(10000)), matchedFields: ['title', 'content'] };
  const base = { status: 'searched', readToken: 'opaque-token', totalEntries: 1 };
  const result = fitSearchResponse(base, [hit], 1, 5);
  assert.equal(result.returnedCount, 1);
  assert.equal(result.entries[0].contentTruncated, true);
  assert.equal(result.truncatedResults, true);
  assert.ok(utf8Bytes(JSON.stringify(result)) <= MAX_RESPONSE_BYTES);
});

test('response fitter caps result count and indicates omitted results', () => {
  const records = Array.from({ length: 8 }, (_, index) => ({
    entry: entry(`id-${index}`, `部署规则 ${index}`, '按部署手册执行'), matchedFields: ['title', 'content'],
  }));
  const result = fitSearchResponse({ status: 'searched', readToken: 'token' }, records, 20, 8, 800);
  assert.ok(result.entries.length < 8);
  assert.equal(result.hasMore, true);
  assert.equal(result.truncatedResults, true);
});

test('query complexity accepts exactly 64 unique terms and rejects 65', () => {
  const query = count => Array.from({ length: count }, (_, index) => `term${index}`).join(' ');
  assert.equal(validateSearch(query(64)).terms.length, 64);
  assert.throws(() => validateSearch(query(65)), error => error.code === 'MEMORY_QUERY_TOO_COMPLEX');
});

test('response fitter accounts for final false flags at the exact byte boundary', () => {
  const base = { status: 'searched', readToken: 'token', totalEntries: 1 };
  const hits = [{ entry: entry('exact', 'deploy', 'x'.repeat(1024)), matchedFields: ['title'] }];
  const whole = fitSearchResponse(base, hits, 1, 5);
  const exactBytes = utf8Bytes(JSON.stringify(whole));
  const exact = fitSearchResponse(base, hits, 1, 5, exactBytes);
  assert.equal(exact.truncatedResults, false);
  assert.equal(utf8Bytes(JSON.stringify(exact)), exactBytes);
  const clipped = fitSearchResponse(base, hits, 1, 5, exactBytes - 1);
  assert.ok(utf8Bytes(JSON.stringify(clipped)) <= exactBytes - 1);
  assert.equal(clipped.truncatedResults, true);
  assert.equal(clipped.entries[0].contentTruncated, true);
});
