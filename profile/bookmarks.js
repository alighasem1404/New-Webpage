import { loadAuth, needsPasswordSetup } from '/login/firebase-auth.js?v=20261220';
import { loadFavorites } from './favorite-sync.js';
import { getBookPath, getSavedBooks, setBookSaved } from './reader-storage.js';

let user = null;
let ready = false;
let available = true;
let userData;
let saved = new Set();
let cloudBooks = null;
let requestId = 0;
async function refreshCloud() {
  const uid = user?.uid;
  if (!uid) { cloudBooks = null; refresh(); return; }
  const request = ++requestId;
  try {
    const books = await loadFavorites(uid, userData);
    if (user?.uid !== uid || request !== requestId) return;
    cloudBooks = books;
    available = true;
  } catch (error) {
    if (user?.uid !== uid || request !== requestId) return;
    cloudBooks = null;
    available = false;
    console.warn('Favorite read failed:', error.code || error.message);
  }
  refresh();
}
const pending = new Set();
const syncQueues = new Map();
let resolveAuthReady;
const authReady = new Promise(resolve => { resolveAuthReady = resolve; });

function updateButton(button) {
  const marked = saved.has(button.dataset.readerBookmark);
  const label = marked
    ? (button.dataset.readerBookmarkSavedLabel || 'Saved')
    : (button.dataset.readerBookmarkSaveLabel || 'Save book');
  const icon = marked ? button.dataset.readerBookmarkSavedIcon : '';
  if (button.dataset.readerBookmarkIconMode) {
    button.replaceChildren();
    if (icon) {
      const iconElement = document.createElement('span');
      iconElement.className = 'reader-bookmark-icon';
      iconElement.setAttribute('aria-hidden', 'true');
      iconElement.textContent = icon;
      button.append(iconElement);
    }
    const labelElement = document.createElement('span');
    labelElement.className = 'reader-bookmark-label';
    labelElement.textContent = label;
    button.append(labelElement);
  } else {
    button.textContent = label;
  }
  button.setAttribute('aria-pressed', String(marked));
  const title = button.dataset.readerBookmarkTitle || 'book';
  const collection = button.dataset.readerBookmarkCollection || 'saved books';
  button.setAttribute('aria-label', marked ? `Remove ${title} from ${collection}` : `Add ${title} to ${collection}`);
  button.disabled = (ready && Boolean(user) && !available) || pending.has(button.dataset.readerBookmark);
}

function syncBook(uid, entry, isSaved) {
  const previous = syncQueues.get(entry.id) || Promise.resolve();
  const current = previous.catch(() => {}).then(() => isSaved
    ? userData.saveBookForUser(uid, entry.id, entry)
    : userData.removeBookForUser(uid, entry.id, entry));
  syncQueues.set(entry.id, current);
  return current.finally(() => {
    if (syncQueues.get(entry.id) === current) syncQueues.delete(entry.id);
  });
}

function refresh() {
  try {
    saved = new Set(user ? (cloudBooks ?? getSavedBooks(user.uid)).map(book => book.id) : []);
  } catch {
    saved = new Set();
    available = false;
  }
  document.querySelectorAll('[data-reader-bookmark]').forEach(updateButton);
}

loadAuth().then(({ auth, sdk, userData: data }) => {
  userData = data;
  sdk.onAuthStateChanged(auth, async account => {
    user = needsPasswordSetup(account) ? null : account;
    cloudBooks = null;
    ++requestId;
    available = !user;
    refresh();
    await refreshCloud();
    ready = true;
    resolveAuthReady();
    refresh();
  });
}).catch(() => {
  ready = true;
  available = false;
  resolveAuthReady();
  refresh();
});

window.addEventListener('storage', () => void refreshCloud());
window.addEventListener('pageshow', () => void refreshCloud());
window.addEventListener('focus', () => void refreshCloud());

export function mountBookmark(container, book, links, options = {}) {
  const path = Array.from(links, link => getBookPath(link.href)).find(Boolean);
  if (!path) return;
  const entry = { id: String(book.id ?? book.slug ?? path), title: book.title, author: book.author || '', path };
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'reader-bookmark';
  if (options.buttonClass) button.classList.add(options.buttonClass);
  button.dataset.readerBookmark = entry.id;
  button.dataset.readerBookmarkTitle = entry.title;
  button.dataset.readerBookmarkCollection = options.collectionLabel || 'saved books';
  button.dataset.readerBookmarkSaveLabel = options.saveLabel || 'Save book';
  button.dataset.readerBookmarkSavedLabel = options.savedLabel || 'Saved';
  if (options.savedIcon) {
    button.dataset.readerBookmarkSavedIcon = options.savedIcon;
    button.dataset.readerBookmarkIconMode = 'true';
  }
  const status = document.createElement('span');
  status.className = 'reader-bookmark-status';
  status.setAttribute('role', 'status');
  let toastTimer = 0;
  function clearToast() {
    window.clearTimeout(toastTimer);
    status.classList.remove('book-favorite-toast');
    status.replaceChildren();
  }
  function showToast(message, undo, uid) {
    window.clearTimeout(toastTimer);
    status.classList.add('book-favorite-toast');
    status.replaceChildren(document.createTextNode(message));
    if (undo) {
      const undoButton = document.createElement('button');
      undoButton.type = 'button';
      undoButton.className = 'book-favorite-undo';
      undoButton.textContent = 'Undo';
      undoButton.addEventListener('click', async () => {
        window.clearTimeout(toastTimer);
        if (user?.uid !== uid) {
          status.replaceChildren(document.createTextNode('Sign in again to restore this favorite'));
          toastTimer = window.setTimeout(clearToast, 3000);
          return;
        }
        status.replaceChildren(document.createTextNode('Restoring favorite…'));
        try {
          await syncBook(uid, entry, true);
          if (user?.uid === uid) {
            try { setBookSaved(uid, entry, true); } catch {}
            await refreshCloud();
            status.textContent = 'Added to favorites';
          }
        } catch (error) {
          console.warn('Favorite restore sync failed:', error.code || error.message);
          status.textContent = 'Could not restore this favorite.';
        } finally {
          toastTimer = window.setTimeout(clearToast, 3000);
        }
      }, { once: true });
      status.append(' ', undoButton);
    }
    toastTimer = window.setTimeout(clearToast, 5000);
  }
  button.addEventListener('click', async () => {
    clearToast();
    if (!ready) {
      status.textContent = 'Checking your account…';
      await authReady;
      status.textContent = '';
    }
    if (!user) {
      try {
        sessionStorage.setItem('verseluft.pendingBookmark', JSON.stringify(entry));
      } catch {
        // A signed-in reader can still try saving from the Library.
      }
      const loginUrl = new URL('/login/', location.origin);
      if (options.signupForGuests) loginUrl.searchParams.set('mode', 'signup');
      loginUrl.searchParams.set('book', path);
      location.assign(loginUrl.href);
      return;
    }
    const uid = user.uid;
    if (pending.has(entry.id)) return;
    pending.add(entry.id);
    if (!available || cloudBooks === null) {
      pending.delete(entry.id);
      status.textContent = 'Could not load favorites. Refresh and try again.';
      refresh();
      return;
    }
    const existing = cloudBooks.find(book => book.id === entry.id);
    const next = !existing;
    refresh();
    status.textContent = next ? 'Adding to favorites…' : 'Removing favorite…';
    try {
      await syncBook(uid, existing || entry, next);
      if (user?.uid !== uid) return;
      try { setBookSaved(uid, entry, next); } catch {}
      await refreshCloud();
      if (!next && options.undoToast) showToast('Removed from favorites', true, uid);
      else status.textContent = next
        ? (options.addedMessage || 'Added to favorites.')
        : (options.removedMessage || 'Removed from favorites.');
    } catch (error) {
      console.warn('Saved book sync failed:', error.code || error.message);
      if (user?.uid === uid) status.textContent = 'Could not sync this favorite. Please try again.';
    } finally {
      pending.delete(entry.id);
      refresh();
    }
  });
  updateButton(button);
  container.append(button, status);
}
