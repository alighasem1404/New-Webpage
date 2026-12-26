import { loadAuth, needsPasswordSetup } from '/login/firebase-auth.js?v=20261220';
import { getBookPath, getSavedBooks, setBookSaved } from './reader-storage.js';

let user = null;
let ready = false;
let available = true;
let userData;
let saved = new Set();
const pending = new Set();
let resolveAuthReady;
const authReady = new Promise(resolve => { resolveAuthReady = resolve; });

function updateButton(button) {
  const marked = saved.has(button.dataset.readerBookmark);
  button.textContent = marked
    ? (button.dataset.readerBookmarkSavedLabel || 'Saved')
    : (button.dataset.readerBookmarkSaveLabel || 'Save book');
  button.setAttribute('aria-pressed', String(marked));
  const title = button.dataset.readerBookmarkTitle || 'book';
  const collection = button.dataset.readerBookmarkCollection || 'saved books';
  button.setAttribute('aria-label', marked ? `Remove ${title} from ${collection}` : `Add ${title} to ${collection}`);
  button.disabled = (ready && Boolean(user) && !available) || pending.has(button.dataset.readerBookmark);
}

function refresh() {
  try {
    saved = new Set(user ? getSavedBooks(user.uid).map(book => book.id) : []);
  } catch {
    saved = new Set();
    available = false;
  }
  document.querySelectorAll('[data-reader-bookmark]').forEach(updateButton);
}

loadAuth().then(({ auth, sdk, userData: data }) => {
  userData = data;
  sdk.onAuthStateChanged(auth, account => {
    user = needsPasswordSetup(account) ? null : account;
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

window.addEventListener('storage', refresh);
window.addEventListener('pageshow', refresh);

export function mountBookmark(container, book, links, options = {}) {
  const path = Array.from(links, link => getBookPath(link.href)).find(Boolean);
  if (!path) return;
  const entry = { id: String(book.id ?? book.slug ?? path), title: book.title, author: book.author || '', path };
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'reader-bookmark';
  button.dataset.readerBookmark = entry.id;
  button.dataset.readerBookmarkTitle = entry.title;
  button.dataset.readerBookmarkCollection = options.collectionLabel || 'saved books';
  button.dataset.readerBookmarkSaveLabel = options.saveLabel || 'Save book';
  button.dataset.readerBookmarkSavedLabel = options.savedLabel || 'Saved';
  const status = document.createElement('span');
  status.className = 'reader-bookmark-status';
  status.setAttribute('role', 'status');
  button.addEventListener('click', async () => {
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
    let next;
    try {
      next = !getSavedBooks(uid).some(item => item.id === entry.id);
      setBookSaved(uid, entry, next);
      refresh();
      status.textContent = next
        ? (options.addedMessage || 'Saved on this device. Syncing…')
        : (options.removedMessage || 'Removed from saved books. Syncing…');
    } catch {
      status.textContent = 'This browser could not save the change.';
      pending.delete(entry.id);
      refresh();
      return;
    }
    try {
      if (next) await userData.saveBookForUser(uid, entry.id, entry);
      else await userData.removeBookForUser(uid, entry.id);
      if (user?.uid === uid) status.textContent = next
        ? (options.addedMessage || 'Added to saved books.')
        : (options.removedMessage || 'Removed from saved books.');
    } catch (error) {
      console.warn('Saved book sync failed:', error.code || error.message);
      if (user?.uid === uid) status.textContent = next
        ? 'Added on this device. Could not sync to your account.'
        : 'Removed on this device. Could not sync to your account.';
    } finally {
      pending.delete(entry.id);
      refresh();
    }
  });
  updateButton(button);
  container.append(button, status);
}
