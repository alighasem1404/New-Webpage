import { loadAuth, needsPasswordSetup } from '/login/firebase-auth.js?v=20261220';
import { getBookPath, getSavedBooks, setBookSaved } from './reader-storage.js';

let user = null;
let ready = false;
let available = true;
let userData;
let saved = new Set();
const pending = new Set();

function updateButton(button) {
  const marked = saved.has(button.dataset.readerBookmark);
  button.textContent = marked ? 'Saved' : 'Save book';
  button.setAttribute('aria-pressed', String(marked));
  button.disabled = !ready || !available || pending.has(button.dataset.readerBookmark);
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
    refresh();
  });
}).catch(() => {
  ready = true;
  available = false;
  refresh();
});

window.addEventListener('storage', refresh);
window.addEventListener('pageshow', refresh);

export function mountBookmark(container, book, links) {
  const path = Array.from(links, link => getBookPath(link.href)).find(Boolean);
  if (!path) return;
  const entry = { id: String(book.id ?? book.slug ?? path), title: book.title, author: book.author || '', path };
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'reader-bookmark';
  button.dataset.readerBookmark = entry.id;
  button.setAttribute('aria-label', 'Save ' + entry.title);
  const status = document.createElement('span');
  status.className = 'reader-bookmark-status';
  status.setAttribute('role', 'status');
  button.addEventListener('click', async () => {
    if (!user) {
      try {
        sessionStorage.setItem('verseluft.pendingBookmark', JSON.stringify(entry));
      } catch {
        // A signed-in reader can still try saving from the Library.
      }
      location.assign('/login/?book=' + encodeURIComponent(path));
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
      status.textContent = next ? 'Saved on this device. Syncing…' : 'Removed on this device. Syncing…';
    } catch {
      status.textContent = 'This browser could not save the change.';
      pending.delete(entry.id);
      refresh();
      return;
    }
    try {
      if (next) await userData.saveBookForUser(uid, entry.id, entry);
      else await userData.removeBookForUser(uid, entry.id);
      if (user?.uid === uid) status.textContent = next ? 'Added to saved books.' : 'Removed from saved books.';
    } catch (error) {
      console.warn('Saved book sync failed:', error.code || error.message);
      if (user?.uid === uid) status.textContent = 'Changed on this device only. Could not sync to your account.';
    } finally {
      pending.delete(entry.id);
      refresh();
    }
  });
  updateButton(button);
  container.append(button, status);
}
