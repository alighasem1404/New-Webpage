import { loadAuth, needsPasswordSetup } from '/login/firebase-auth.js?v=20261220';
import { getBookPath, getSavedBooks, setBookSaved } from './reader-storage.js';

let user = null;
let ready = false;
let available = true;
let userData;
let saved = new Set();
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
    : userData.removeBookForUser(uid, entry.id));
  syncQueues.set(entry.id, current);
  return current.finally(() => {
    if (syncQueues.get(entry.id) === current) syncQueues.delete(entry.id);
  });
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
        status.replaceChildren(document.createTextNode('Added to favorites'));
        try {
          setBookSaved(uid, entry, true);
          refresh();
          await syncBook(uid, entry, true);
        } catch (error) {
          console.warn('Favorite restore sync failed:', error.code || error.message);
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
    let next;
    try {
      next = !getSavedBooks(uid).some(item => item.id === entry.id);
      setBookSaved(uid, entry, next);
      refresh();
      status.textContent = next
        ? (options.addedMessage || 'Saved on this device. Syncing…')
        : (options.removedMessage || 'Removed from saved books. Syncing…');
      if (!next && options.undoToast) showToast('Removed from favorites', true, uid);
    } catch {
      status.textContent = 'This browser could not save the change.';
      pending.delete(entry.id);
      refresh();
      return;
    }
    try {
      if (options.undoToast) await syncBook(uid, entry, next);
      else if (next) await userData.saveBookForUser(uid, entry.id, entry);
      else await userData.removeBookForUser(uid, entry.id);
      if (user?.uid === uid && (next || !options.undoToast)) status.textContent = next
        ? (options.addedMessage || 'Added to saved books.')
        : (options.removedMessage || 'Removed from saved books.');
    } catch (error) {
      console.warn('Saved book sync failed:', error.code || error.message);
      if (user?.uid === uid && (next || !options.undoToast)) status.textContent = next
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
