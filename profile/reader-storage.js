const prefix = 'verseluft.reader.';

function read(key, fallback) {
  const value = localStorage.getItem(key);
  if (value === null) return fallback;
  try {
    return JSON.parse(value) ?? fallback;
  } catch {
    return fallback;
  }
}

export function getPreferences(uid) {
  return read(prefix + uid, {});
}

export function savePreferences(uid, preferences) {
  localStorage.setItem(prefix + uid, JSON.stringify(preferences));
}

export function getBookPath(link) {
  try {
    const url = new URL(link, location.origin);
    if (url.origin === location.origin && /^\/library\/book(?:\.html|\/.*)?$/.test(url.pathname)) {
      return url.pathname + url.search;
    }
  } catch {
    return null;
  }
  return null;
}

function bookPrefix(uid) {
  return prefix + uid + '.books.';
}

export function getSavedBooks(uid) {
  const keyPrefix = bookPrefix(uid);
  const books = [];
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key?.startsWith(keyPrefix)) continue;
    const book = read(key, null);
    const path = book && typeof book.path === 'string' && getBookPath(book.path);
    if (path && typeof book.title === 'string') {
      books.push({ ...book, id: key.slice(keyPrefix.length), path });
    }
  }
  return books.sort((a, b) => b.savedAt - a.savedAt);
}

export function setBookSaved(uid, book, saved) {
  const key = bookPrefix(uid) + book.id;
  if (saved) {
    localStorage.setItem(key, JSON.stringify({ ...book, savedAt: Date.now() }));
  } else {
    localStorage.removeItem(key);
  }
}
