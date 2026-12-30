// Canonical cloud favorites with catalog links. Local cache is a fallback,
// never an automatic upload (which could resurrect favorites deleted elsewhere).
import { getBookPath } from './reader-storage.js';
let catalogPromise;
function loadCatalog() {
  if (!catalogPromise) {
    catalogPromise = fetch('/library/data/books.json', { cache: 'no-store' })
      .then(response => { if (!response.ok) throw Error('Catalog unavailable.'); return response.json(); })
      .then(({ books }) => books.filter(book => book.status === 'published'))
      .catch(error => { catalogPromise = null; throw error; });
  }
  return catalogPromise;
}
const normalize = value => String(value ?? '').trim().toLowerCase();

export function resolveFavorites({ books, summary }, catalog) {
  const resolved = new Map();
  function add(record, remoteId) {
    if (typeof record.title !== 'string' || !record.title.trim()) return;
    const matchesId = remoteId == null ? [] : catalog.filter(book =>
      [String(book.id ?? book.slug), String(book.slug)].includes(remoteId));
    const matchesTitle = catalog.filter(book => normalize(book.title) === normalize(record.title));
    const book = matchesId.length === 1 ? matchesId[0] : matchesTitle.length === 1 ? matchesTitle[0] : null;
    const id = book ? String(book.id ?? book.slug) : 'unmatched:' + normalize(record.title);
    let entry = resolved.get(id);
    if (!entry) {
      entry = {
        id, title: book?.title || record.title, author: book?.author || record.author || '',
        path: book ? getBookPath('/library/book.html?slug=' + encodeURIComponent(book.slug)) : null,
        savedAt: record.createdAt?.toMillis?.() || 0, remoteIds: []
      };
      resolved.set(id, entry);
    }
    if (remoteId != null && !entry.remoteIds.includes(remoteId)) entry.remoteIds.push(remoteId);
  }
  for (const book of books) add(book, book.id);
  for (const title of summary) add({ title }, null);
  return [...resolved.values()].sort((a, b) => b.savedAt - a.savedAt || a.title.localeCompare(b.title));
}
export async function loadFavorites(uid, userData) {
  const [records, catalog] = await Promise.all([userData.listFavoriteRecords(uid), loadCatalog()]);
  return resolveFavorites(records, catalog);
}
