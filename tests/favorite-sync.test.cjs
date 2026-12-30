const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const source = readFileSync(join(__dirname, '../profile/favorite-sync.js'), 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export /gm, '');
const ctx = { getBookPath: path => path };
vm.runInNewContext(source, ctx);
const catalog = [
  { id: 15, slug: 'golden-dungeons', title: 'Golden Dungeons' },
  { id: 'mystic', slug: 'mystic', title: 'Mystic' }
];
test('reads remote favorites and old summary titles, resolves canonical link and deduplicates aliases', () => {
  const results = ctx.resolveFavorites({ books: [
    { id: '15', title: 'Golden Dungeons' },
    { id: 'fav_golden_dungeons', title: 'Golden Dungeons' },
  ], summary: ['Golden Dungeons', 'Mystic'] }, catalog);
  const golden = results.find(b => b.id === '15');
  assert.equal(results.length, 2);
  assert.equal(golden.path, '/library/book.html?slug=golden-dungeons');
  assert.deepEqual(Array.from(golden.remoteIds), ['15', 'fav_golden_dungeons']);
  assert.equal(results.find(b => b.id === 'mystic').path, '/library/book.html?slug=mystic');
});
test('keeps unmatched legacy favorites visible without guessing a link', () => {
  const rows = ctx.resolveFavorites({ books: [{ id: 'legacy', title: 'Missing Book' }], summary: ['Missing Book'] }, catalog);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].path, null);
  assert.equal(rows[0].remoteIds[0], 'legacy');
});
test('empty cloud result does not resurrect browser-only favorites', () => {
  assert.equal(ctx.resolveFavorites({ books: [], summary: [] }, catalog).length, 0);
});
